import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { mkdir, open, readdir, rm, rmdir, stat, statfs, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { MachineMirrorInspection } from "../shared/machineInstall";
import type { MachineCopyAckBody, MachineCopyPieceBody, MachineProjectCopy } from "../shared/machineProjectCopy";
import { abortableWait } from "../main/services/chat/runs/abortableWait";
import { runCommand } from "../main/services/command";
import { machineMirrorProbeScript, machinePublishMirrorScript, parseMachineMirrorProbe } from "../main/services/machineInstallScripts";
import type { MachineOperationContext } from "../main/services/machineOperations/runner";
import { extractProjectTar } from "../main/services/projectCopy/extract";
import { linuxLineEndingsScript, REMOTE_MIRROR_DIRNAME } from "../main/services/projectMirror";

/** What `project.copy` answers: the copy as it is now, and whether this
 *  operation made it. */
export interface MachineProjectCopyResult {
  inspection: MachineMirrorInspection;
  copied: boolean;
}

export interface MachineProjectCopiesOptions {
  /** This environment's program folder: its copies are in `workspace/mirrors`. */
  installRoot: string;
  send(body: MachineCopyAckBody): Promise<void>;
  /** How the copy at `repo` is; by default the probe the copy over SSH ran. */
  inspect?(repo: string, signal: AbortSignal): Promise<MachineMirrorInspection>;
  /** Moves `staging` to `repo` only if nothing is there; by default the
   *  script the copy over SSH ran (`mv -Tn`). */
  publish?(staging: string, repo: string, signal: AbortSignal): Promise<void>;
  freeBytes?(folder: string): Promise<number>;
  now?(): number;
  /** How long a copy waits for its computer's next piece. */
  silenceMs?: number;
}

/** Room the machine keeps beside a copy and its snapshot. */
const SPACE_RESERVE_BYTES = 512 * 1024 * 1024;
/** A snapshot or a folder left by a copy that never finished is swept after a day. */
const STALE_MS = 24 * 60 * 60_000;
const SILENCE_MS = 10 * 60_000;
/** A copy of another snapshot of the same project waits this long for its
 *  computer before a newer one takes its place. */
const ABANDONED_MS = 30_000;
/** Pieces a copy holds in memory before it writes them. */
const QUEUED_PIECES = 8;

interface Receiving {
  copy: MachineProjectCopy;
  file: FileHandle;
  received: number;
  queued: number;
  writes: Promise<void>;
  heardAt: number;
  /** When the request for it was last heard from its computer. */
  askedAt(): number;
  failed?: Error;
  wake?: () => void;
  /** Its request asked again (`keep`), or another snapshot took its place. */
  replaced?: "keep" | "drop";
  /** All of it came: it is being checked, unpacked and published. */
  whole?: boolean;
  /** Settles once its request ended and its file is closed. */
  ended: Promise<void>;
}

/**
 * The machine's side of a project copy (shared/machineProjectCopy.ts): it
 * writes the computer's pieces to a snapshot file, each for good before it
 * says so, and after a break takes them from where that file ends. A whole
 * snapshot whose SHA-256 is right is unpacked into a folder of its own and
 * published by a rename, only where the project has no copy yet.
 */
export class MachineProjectCopies {
  private readonly receiving = new Map<string, Receiving>();
  private readonly mirrors: string;
  private readonly now: () => number;

  constructor(private readonly options: MachineProjectCopiesOptions) {
    this.mirrors = path.join(options.installRoot, "workspace", REMOTE_MIRROR_DIRNAME);
    this.now = options.now ?? Date.now;
  }

  /** Receiving a copy: the machine is busy. */
  busy(): boolean {
    return this.receiving.size > 0;
  }

  /** The machine's copy of a project, as it is (`project.inspect`). */
  inspect(slug: string, signal: AbortSignal): Promise<MachineMirrorInspection> {
    return this.inspectRepo(path.join(this.mirrors, slug, "repo"), signal);
  }

  async receive(copy: MachineProjectCopy, context: MachineOperationContext): Promise<MachineProjectCopyResult> {
    const repo = path.join(this.mirrors, copy.slug, "repo");
    context.progress({ phase: "Checking the machine's copy of the project" });
    // Its computer asks again for the same snapshot after it restarted, or
    // for a newer one: the copy goes on from here (the snapshot's file is
    // kept), or the older snapshot's goes. Another snapshot still being sent
    // is left to finish.
    const earlier = [...this.receiving.values()].find((item) => item.copy.slug === copy.slug);
    if (earlier) {
      const same = earlier.copy.copyId === copy.copyId;
      // One that came in full is unpacked and published first; a request
      // after it finds the copy there (closing review, 2026-12-20: a request that
      // shared its folder could publish a half-unpacked tree).
      if (!earlier.whole) {
        if (!same && this.now() - Math.max(earlier.heardAt, earlier.askedAt()) < ABANDONED_MS) {
          throw new Error("This project is being copied to the machine already.");
        }
        earlier.replaced = same ? "keep" : "drop";
        earlier.wake?.();
      }
      // Its own Stop still ends this request while it waits.
      await abortableWait(earlier.ended, context.signal);
      if (this.receiving.has(copy.copyId) || [...this.receiving.values()].some((item) => item.copy.slug === copy.slug)) {
        throw new Error("This project is being copied to the machine already.");
      }
    }
    const before = await this.inspectRepo(repo, context.signal);
    if (before.state !== "absent") return { inspection: before, copied: false };
    await mkdir(this.mirrors, { recursive: true, mode: 0o700 });
    await this.sweep(copy);
    const spool = this.spool(copy);
    // Not O_APPEND: Linux appends a positioned write there whatever its offset.
    const file = await open(spool, constants.O_RDWR | constants.O_CREAT, 0o600);
    let keepSpool = true;
    let endReceiving: (() => void) | undefined;
    try {
      // Only whole pieces it said it has count; the rest comes again.
      const size = (await file.stat()).size;
      const received = Math.min(copy.bytes, Math.floor(size / copy.pieceBytes) * copy.pieceBytes);
      if (received !== size) await file.truncate(received);
      const free = await (this.options.freeBytes ?? freeBytes)(this.mirrors);
      const needed = copy.bytes - received + copy.bytes + SPACE_RESERVE_BYTES;
      if (free < needed) {
        keepSpool = false;
        throw new Error(`The machine needs about ${gib(needed)} free for this project and has ${gib(free)}. Free some space on it (Settings → Machines) and try again.`);
      }
      let ended!: () => void;
      const receiving: Receiving = {
        copy, file, received, queued: 0, writes: Promise.resolve(), heardAt: this.now(),
        askedAt: () => context.heardAt(), ended: new Promise<void>((resolve) => { ended = resolve; })
      };
      endReceiving = ended;
      this.receiving.set(copy.copyId, receiving);
      try {
        await this.ack(receiving);
        await this.untilWhole(receiving, context);
        receiving.whole = true;
      } catch (error) {
        if (receiving.replaced === "drop") keepSpool = false;
        throw error;
      } finally {
        if (!receiving.whole) this.receiving.delete(copy.copyId);
        await receiving.writes.catch(() => undefined);
      }
      await file.close().catch(() => undefined);
      context.progress({ phase: "Checking the project's snapshot" });
      if (await sha256Of(spool) !== copy.sha256) {
        keepSpool = false;
        throw new Error("The project arrived damaged. Copy it again.");
      }
      const staging = path.join(this.mirrors, copy.slug, `.repo.copy-${copy.copyId}`);
      try {
        await rm(staging, { recursive: true, force: true });
        await mkdir(staging, { recursive: true, mode: 0o700 });
        context.progress({ phase: "Unpacking the project" });
        await extractProjectTar(spool, staging, context.signal);
        if (copy.lineEndsFromGit) await bash(linuxLineEndingsScript(staging), context.signal);
        context.signal.throwIfAborted();
        context.progress({ phase: "Finishing the project's copy" });
        if (this.options.publish) await this.options.publish(staging, repo, context.signal);
        else await bash(machinePublishMirrorScript(staging, repo), context.signal);
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        // The project's folder goes too when nothing was published in it.
        await rmdir(path.dirname(staging)).catch(() => undefined);
      }
      keepSpool = false;
      return { inspection: await this.inspectRepo(repo, context.signal), copied: true };
    } catch (error) {
      // Stopped by its computer: what came is not kept; cut off: kept, to go on.
      if (context.signal.aborted) keepSpool = false;
      throw error;
    } finally {
      await file.close().catch(() => undefined);
      if (!keepSpool) await rm(spool, { force: true }).catch(() => undefined);
      this.receiving.delete(copy.copyId);
      endReceiving?.();
    }
  }

  /** One piece from the computer: written in turn, after the ones before it,
   *  without holding up the other messages the machine reads. */
  piece(body: MachineCopyPieceBody): void {
    const receiving = this.receiving.get(body.copyId);
    if (!receiving) {
      void this.options.send({ type: "machine.copy.ack", copyId: body.copyId, received: 0, offset: body.offset,
        refused: "The machine is not receiving this copy." }).catch(() => undefined);
      return;
    }
    receiving.heardAt = this.now();
    // Sent again after all of it came: it has it.
    if (receiving.whole) { void this.ack(receiving, body.offset); return; }
    if (receiving.queued >= QUEUED_PIECES) return; // the computer sends it again
    receiving.queued += 1;
    receiving.writes = receiving.writes.then(() => this.write(receiving, body)).catch((error: unknown) => {
      receiving.failed = error instanceof Error ? error : new Error(String(error));
    }).finally(() => {
      receiving.queued -= 1;
      receiving.wake?.();
    });
  }

  private async write(receiving: Receiving, body: MachineCopyPieceBody): Promise<void> {
    const { copy } = receiving;
    const data = Buffer.from(body.data, "base64");
    const whole = body.offset === receiving.received && data.length > 0
      && (data.length === copy.pieceBytes || body.offset + data.length === copy.bytes)
      && body.offset + data.length <= copy.bytes
      && createHash("sha256").update(data).digest("hex") === body.sha256;
    if (whole) {
      await receiving.file.write(data, 0, data.length, body.offset);
      await receiving.file.datasync();
      receiving.received += data.length;
    }
    // A piece out of turn or damaged: the computer hears where to go on from.
    await this.ack(receiving, body.offset);
  }

  private ack(receiving: Receiving, offset?: number): Promise<void> {
    return this.options.send({ type: "machine.copy.ack", copyId: receiving.copy.copyId, received: receiving.received,
      ...(offset !== undefined ? { offset } : {}) }).catch(() => undefined);
  }

  private async untilWhole(receiving: Receiving, context: MachineOperationContext): Promise<void> {
    const silenceMs = this.options.silenceMs ?? SILENCE_MS;
    let shown = -1;
    for (;;) {
      if (receiving.failed) throw receiving.failed;
      context.signal.throwIfAborted();
      if (receiving.replaced === "keep") throw new Error("Its computer asked for this copy again; it goes on there.");
      if (receiving.replaced === "drop") throw new Error("A newer snapshot of this project took its place.");
      const percent = Math.floor(receiving.received / receiving.copy.bytes * 100);
      if (percent !== shown) {
        shown = percent;
        context.progress({ phase: "Receiving the project", percent });
      }
      if (receiving.received >= receiving.copy.bytes) return;
      if (this.now() - Math.max(receiving.heardAt, context.heardAt()) > silenceMs) {
        throw new Error("Its computer stopped sending the project. The copy goes on from here when it sends again.");
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.min(5_000, silenceMs));
        function done(): void { clearTimeout(timer); context.signal.removeEventListener("abort", done); resolve(); }
        receiving.wake = done;
        context.signal.addEventListener("abort", done, { once: true });
      });
      receiving.wake = undefined;
    }
  }

  private async inspectRepo(repo: string, signal: AbortSignal): Promise<MachineMirrorInspection> {
    if (this.options.inspect) return this.options.inspect(repo, signal);
    return parseMachineMirrorProbe(await bash(machineMirrorProbeScript(repo), signal));
  }

  /** Where a copy's snapshot is written: named by its project, so a newer
   *  snapshot of it finds what an older one left. */
  private spool(copy: MachineProjectCopy): string {
    return path.join(this.mirrors, `.copy-${copy.slug}~${copy.copyId}.tar.part`);
  }

  /** Snapshots and unpacked folders left by copies that never finished: an
   *  older snapshot of `copy`'s project at once (it is never sent again),
   *  any other after a day. */
  private async sweep(copy: MachineProjectCopy): Promise<void> {
    const old = async (target: string): Promise<boolean> => {
      const stats = await stat(target).catch(() => undefined);
      return Boolean(stats && this.now() - stats.mtimeMs > STALE_MS);
    };
    const live = new Set([copy.copyId, ...this.receiving.keys()]);
    for (const name of await readdir(this.mirrors).catch(() => [] as string[])) {
      const spool = /^\.copy-(.+)~([^~]+)\.tar\.part$/.exec(name);
      if (spool && !live.has(spool[2]!) && (spool[1] === copy.slug || await old(path.join(this.mirrors, name)))) {
        await rm(path.join(this.mirrors, name), { force: true });
      }
      if (name.startsWith(".")) continue;
      for (const inner of await readdir(path.join(this.mirrors, name)).catch(() => [] as string[])) {
        const staging = /^\.repo\.copy-(.+)$/.exec(inner);
        if (staging && !live.has(staging[1]!) && await old(path.join(this.mirrors, name, inner))) {
          await rm(path.join(this.mirrors, name, inner), { recursive: true, force: true });
        }
      }
    }
  }
}

function bash(script: string, signal?: AbortSignal): Promise<string> {
  return runCommand("bash", ["-c", script], { timeoutMs: 10 * 60_000, signal, primeLoginShellEnv: false }).then((result) => result.stdout);
}

async function freeBytes(folder: string): Promise<number> {
  const space = await statfs(folder);
  return space.bavail * space.bsize;
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
