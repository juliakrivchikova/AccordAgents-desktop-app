import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { DeviceEventBlobReference } from "../../../shared/deviceEventBlobs";
import {
  AGENT_SETUP_PIECE_BYTES, MACHINE_AGENT_SETUP_VERSION, isMachineAgentSetupPack, isMachineAgentSetupUnit,
  type MachineAgentSetupPack, type MachineAgentSetupUnit
} from "../../../shared/machineAgentSetup";
import { buildPortableAgentSetupBundle, preparePortableAgentSetupInvocation, resolvePortableAgentSetupRoots } from "../remoteAgentSetup/bundle";
import {
  computePortableAgentSetupSourceContentFingerprint, computePortableAgentSetupSourceFingerprint, type PortableSourceFileHashes
} from "../remoteAgentSetup/fingerprint";
import { tarArchive } from "../tarArchive";
import { newUnitKey, sealAgentSetupPiece, withTransferRetries } from "./pieces";
import { agentSetupUnits, type AgentSetupUnitPlan } from "./units";
import { writeAgentSetupVariant } from "./variants";
import type { PortableAgentSetupManifest } from "../remoteAgentSetup/types";

export interface MachineAgentSetupPublisherOptions {
  /** Where the computer keeps what it put on the server (keys included: a
   *  file only this account reads). */
  cachePath: string;
  /** This profile's own folder for the copies a refresh makes: what a refresh
   *  the computer closed during left there is removed by the next one. */
  tempDir?: string;
  /** The environment the CLIs' homes are found from (CODEX_HOME…). */
  sourceEnvironment(): Promise<NodeJS.ProcessEnv>;
  /** Tests: the home the agent setup is read from. */
  homeDir?: string;
  upload(bytes: Buffer): Promise<DeviceEventBlobReference>;
  log?(event: string, payload: Record<string, unknown>): void;
}

interface PublisherCache {
  version: 1;
  current?: MachineAgentSetupPack;
  /** What the current pack was built from: its sources' stat fingerprint
   *  (cheap) and their content fingerprint (for when only the stat moved). */
  source?: { stat: string; content: string };
  /** Units put up by a refresh that has not finished (the computer closed,
   *  a failure): the next one does not send them again while the server
   *  still keeps an upload (a day). */
  sent?: Record<string, { unit: MachineAgentSetupUnit; at: number }>;
  /** The packs of machines whose owner left items out, by variant
   *  (shared/machineSharing.ts), built from the same sources as `current`. */
  variants?: Record<string, MachineAgentSetupPack>;
  /** Bodies the server said it no longer has: units naming them are put up
   *  again by the next refresh. The packs stay as they were until then, so a
   *  document never names a pack with parts left out under its fingerprint
   *  (the server refuses one naming a missing body, and keeps the last). */
  stale?: string[];
}

/** The unit has a piece among these bodies. */
function namesAny(unit: MachineAgentSetupUnit, bodies: ReadonlySet<string>): boolean {
  return unit.pieces.some((piece) => bodies.has(piece.blobHash));
}

/** Under the day the server keeps an upload nothing names yet. */
const SENT_REUSE_MS = 20 * 60 * 60_000;

interface RunningRefresh {
  variants: string[];
  done: Promise<AgentSetupRefresh>;
  controller: AbortController;
  /** Callers waiting for its result. */
  waiters: number;
}

/** The promise's outcome, or the signal's abort, whichever comes first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("This operation was aborted", "AbortError");
}

export interface AgentSetupRefresh {
  pack: MachineAgentSetupPack;
  /** The pack of each variant asked for ("" is `pack`). */
  packs: Record<string, MachineAgentSetupPack>;
  /** The bundle is not the one published before. */
  changed: boolean;
}

/**
 * The computer's side of the agent setup on the User's server: the bundle the
 * SSH path copied (remoteAgentSetup), built when its sources changed, cut into
 * units, each unit not on the server yet sealed and put there. What it put is
 * kept on disk, so a restart does not put it up again; a part the server no
 * longer has (it answered so) is put up again on the next refresh.
 */
export class MachineAgentSetupPublisher {
  private running?: RunningRefresh;
  private progressListeners = new Set<(message: string) => void>();
  /** Source files read so far: a later look reads only what moved. */
  private readonly fileHashes: PortableSourceFileHashes = new Map();
  private tempSwept = false;

  constructor(private readonly options: MachineAgentSetupPublisherOptions) {}

  /** The pack published last for a variant ("" the full one), if any. */
  async current(variant = ""): Promise<MachineAgentSetupPack | undefined> {
    const cache = await this.load();
    return variant ? cache.variants?.[variant] : cache.current;
  }

  /** Builds and puts up what changed, for the full bundle and each variant
   *  asked for. One refresh at a time: a second call joins the one running
   *  (and hears its progress), or runs after it when it asks for a variant
   *  that one does not build. */
  async refresh(options: { signal?: AbortSignal; progress?: (message: string) => void; variants?: readonly string[] } = {}): Promise<AgentSetupRefresh> {
    const listener = options.progress;
    if (listener) this.progressListeners.add(listener);
    const wanted = [...new Set((options.variants ?? []).filter(Boolean))].sort();
    try {
      for (;;) {
        const running = this.running;
        if (running && wanted.every((variant) => running.variants.includes(variant))) {
          const result = await this.waitFor(running, options.signal);
          return { ...result, packs: Object.fromEntries(Object.entries(result.packs).filter(([key]) => !key || wanted.includes(key))) };
        }
        if (running) { await untilAborted(running.done.catch(() => undefined), options.signal); continue; }
        // Its own signal: one caller's Stop ends it only once nobody else waits.
        const controller = new AbortController();
        let run!: RunningRefresh;
        const done = this.refreshNow(controller.signal, wanted).finally(() => { if (this.running === run) this.running = undefined; });
        void done.catch(() => undefined);
        run = { variants: wanted, controller, waiters: 0, done };
        this.running = run;
        return await this.waitFor(run, options.signal);
      }
    } finally {
      if (listener) this.progressListeners.delete(listener);
    }
  }

  /** The server said it does not have these bodies: the units they belong to
   *  go up again on the next refresh. */
  async forget(blobHashes: readonly string[]): Promise<void> {
    const missing = new Set(blobHashes);
    const cache = await this.load();
    const names = (pack: MachineAgentSetupPack | undefined): boolean => Boolean(pack?.units.some((unit) => namesAny(unit, missing)));
    if (!names(cache.current) && !Object.values(cache.variants ?? {}).some(names)) return;
    // Without its source: the next refresh builds again and puts them up.
    const { source: _source, ...rest } = cache;
    await this.save({ ...rest,
      sent: Object.fromEntries(Object.entries(cache.sent ?? {}).filter(([, entry]) => !namesAny(entry.unit, missing))),
      stale: [...new Set([...cache.stale ?? [], ...missing])] });
  }

  /** The running refresh's result, or this caller's Stop; the refresh stops
   *  when the last caller waiting for it stopped. */
  private async waitFor(run: RunningRefresh, signal: AbortSignal | undefined): Promise<AgentSetupRefresh> {
    run.waiters += 1;
    try {
      return await untilAborted(run.done, signal);
    } finally {
      run.waiters -= 1;
      if (run.waiters === 0 && this.running === run) run.controller.abort(signal?.reason);
    }
  }

  private say(message: string): void {
    for (const listener of this.progressListeners) listener(message);
  }

  private async refreshNow(signal: AbortSignal | undefined, wanted: readonly string[]): Promise<AgentSetupRefresh> {
    if (!this.tempSwept && this.options.tempDir) {
      // A quit in the middle of a refresh leaves a copy of the whole setup
      // (1.4 GB for the User's) and a unit's archive (QA, 2026-12-18).
      await rm(path.resolve(this.options.tempDir), { recursive: true, force: true });
      this.tempSwept = true;
    }
    const environment = await this.options.sourceEnvironment();
    const roots = resolvePortableAgentSetupRoots({ ...(this.options.homeDir ? { homeDir: this.options.homeDir } : {}) }, environment);
    const preparedInvocation = await preparePortableAgentSetupInvocation(roots, signal);
    const sourceFingerprint = await computePortableAgentSetupSourceFingerprint(roots, signal, preparedInvocation);
    const cache = await this.load();
    const kept = (current: MachineAgentSetupPack): AgentSetupRefresh | undefined => wanted.every((variant) => cache.variants?.[variant])
      ? { pack: current, packs: { "": current, ...Object.fromEntries(wanted.map((variant) => [variant, cache.variants![variant]!])) }, changed: false }
      : undefined;
    if (cache.current && cache.source?.stat === sourceFingerprint) {
      const result = kept(cache.current);
      if (result) return result;
    }
    const contentFingerprint = await computePortableAgentSetupSourceContentFingerprint(roots, signal, preparedInvocation, this.fileHashes);
    if (cache.current && cache.source?.content === contentFingerprint) {
      const result = kept(cache.current);
      // Touched, not changed: nothing to build or put up.
      if (result) {
        await this.save({ ...cache, source: { stat: sourceFingerprint, content: contentFingerprint } });
        return result;
      }
    }
    const startedAt = Date.now();
    const stale = new Set(cache.stale ?? []);
    this.say("Packing the agent setup (rules, MCP servers, skills)…");
    const bundle = await buildPortableAgentSetupBundle({ ...roots, sourceFingerprint, preparedInvocation, signal,
      ...(this.options.tempDir ? { tempDir: this.options.tempDir } : {}) });
    try {
      // Every variant's bundle first, next to the full one, so what is put up
      // is counted once for all of them.
      const builds: { variant: string; root: string; manifest: PortableAgentSetupManifest }[] = [{ variant: "", root: bundle.localPath, manifest: bundle.manifest }];
      for (const variant of wanted) {
        const root = path.join(path.dirname(bundle.localPath), `variant-${builds.length}`);
        builds.push({ variant, root, manifest: await writeAgentSetupVariant(bundle.localPath, bundle.manifest, variant, root, signal) });
      }
      const planned = await Promise.all(builds.map(async (build) => ({ ...build, plans: await agentSetupUnits(build.root, build.manifest, signal) })));
      const known = new Map([
        ...Object.values(cache.sent ?? {}).filter((entry) => Date.now() - entry.at < SENT_REUSE_MS).map((entry) => [entry.unit.hash, entry.unit] as const),
        ...[cache.current, ...Object.values(cache.variants ?? {})].flatMap((pack) => pack?.units ?? []).map((unit) => [unit.hash, unit] as const)
      ].filter(([, unit]) => !namesAny(unit, stale)));
      const sentNow: NonNullable<PublisherCache["sent"]> = { ...cache.sent ?? {} };
      const toSend = [...new Map(planned.flatMap((build) => build.plans).filter((plan) => !known.has(plan.hash)).map((plan) => [plan.hash, plan] as const)).values()];
      const total = toSend.reduce((sum, plan) => sum + plan.contentBytes, 0);
      let sent = 0;
      let said = -1;
      const packs: Record<string, MachineAgentSetupPack> = {};
      for (const build of planned) {
        const units: MachineAgentSetupUnit[] = [];
        for (const plan of build.plans) {
          const kept = known.get(plan.hash);
          if (kept) { units.push({ ...kept, roots: plan.roots }); continue; }
          const unit = await this.sendUnit(build.root, plan, signal, (bytes) => {
            sent += bytes;
            const percent = total > 0 ? Math.min(99, Math.floor((sent / total) * 100)) : 99;
            // Once a percent: a step for every few kilobytes reached the
            // window ~11 times a second (QA, 2026-12-18).
            if (percent !== said) this.say(`Putting the agent setup on the server… ${percent}%`);
            said = percent;
          });
          units.push(unit);
          known.set(unit.hash, unit);
          sentNow[unit.hash] = { unit, at: Date.now() };
          await this.save({ ...cache, sent: sentNow });
        }
        packs[build.variant] = { version: MACHINE_AGENT_SETUP_VERSION, fingerprint: build.manifest.fingerprint, units };
      }
      const pack = packs[""]!;
      const { "": _full, ...variants } = packs;
      await this.save({ version: 1, current: pack, source: { stat: sourceFingerprint, content: contentFingerprint },
        ...(Object.keys(variants).length ? { variants } : {}) });
      this.options.log?.("machine-agent-setup.published", {
        units: pack.units.length, variants: wanted.length, sentUnits: toSend.length, sentBytes: total, fileCount: bundle.manifest.fileCount,
        totalBytes: bundle.manifest.totalBytes, durationMs: Date.now() - startedAt
      });
      return { pack, packs, changed: pack.fingerprint !== cache.current?.fingerprint };
    } finally {
      await bundle.cleanup();
    }
  }

  /** One unit: its archive written aside, then sealed and put up piece by
   *  piece; `onBytes` counts what is up, not what is packed. */
  private async sendUnit(bundleRoot: string, plan: AgentSetupUnitPlan, signal: AbortSignal | undefined, onBytes: (bytes: number) => void): Promise<MachineAgentSetupUnit> {
    const parent = this.options.tempDir ? path.resolve(this.options.tempDir) : tmpdir();
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(path.join(parent, "accordagents-agent-setup-unit-"));
    try {
      const archive = path.join(dir, "unit.tar");
      const source = tarArchive(bundleRoot, plan.entries);
      const target = createWriteStream(archive, { mode: 0o600 });
      await (signal ? pipeline(source, target, { signal }) : pipeline(source, target));
      const bytes = (await stat(archive)).size;
      const count = Math.ceil(bytes / AGENT_SETUP_PIECE_BYTES);
      const key = newUnitKey();
      const pieces: DeviceEventBlobReference[] = [];
      const handle = await open(archive, "r");
      try {
        for (let index = 0; index < count; index += 1) {
          signal?.throwIfAborted();
          const length = Math.min(AGENT_SETUP_PIECE_BYTES, bytes - index * AGENT_SETUP_PIECE_BYTES);
          const plain = Buffer.alloc(length);
          const { bytesRead } = await handle.read(plain, 0, length, index * AGENT_SETUP_PIECE_BYTES);
          if (bytesRead !== length) throw new Error("The agent setup changed while it was being packed. Try again.");
          const sealed = sealAgentSetupPiece(plain, key, plan.hash, index, count);
          pieces.push(await withTransferRetries(() => this.options.upload(sealed), signal));
          onBytes(length);
        }
      } finally {
        await handle.close();
      }
      return { hash: plan.hash, roots: plan.roots, key, bytes, pieces };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async load(): Promise<PublisherCache> {
    try {
      const parsed = JSON.parse(await readFile(this.options.cachePath, "utf8")) as Partial<PublisherCache>;
      const sent = Object.fromEntries(Object.entries(parsed.sent && typeof parsed.sent === "object" ? parsed.sent : {})
        .filter(([, entry]) => isMachineAgentSetupUnit(entry?.unit) && typeof entry.at === "number"));
      const source = parsed.source && typeof parsed.source.stat === "string" && typeof parsed.source.content === "string"
        ? { stat: parsed.source.stat, content: parsed.source.content } : undefined;
      const variants = Object.fromEntries(Object.entries(parsed.variants && typeof parsed.variants === "object" ? parsed.variants : {})
        .filter(([key, pack]) => key.length > 0 && key.length <= 200 && isMachineAgentSetupPack(pack)));
      const stale = Array.isArray(parsed.stale) ? parsed.stale.filter((hash): hash is string => typeof hash === "string") : [];
      return {
        version: 1,
        ...(stale.length ? { stale } : {}),
        ...(isMachineAgentSetupPack(parsed.current) ? { current: { version: parsed.current.version, fingerprint: parsed.current.fingerprint, units: parsed.current.units } } : {}),
        ...(source ? { source } : {}),
        ...(Object.keys(sent).length ? { sent } : {}),
        ...(Object.keys(variants).length ? { variants } : {})
      };
    } catch {
      return { version: 1 };
    }
  }

  private async save(cache: PublisherCache): Promise<void> {
    await mkdir(path.dirname(this.options.cachePath), { recursive: true, mode: 0o700 });
    const partial = `${this.options.cachePath}.${process.pid}.partial`;
    await writeFile(partial, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
    await rename(partial, this.options.cachePath);
  }
}
