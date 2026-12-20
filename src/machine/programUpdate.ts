import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { BLOB_FRAGMENT_MAX_BYTES, type DeviceEventBlobReference } from "../shared/deviceEventBlobs";
import { compareVersions } from "../shared/machineInstall";
import type { MachineRuntimeOffer } from "../shared/machineJoin";
import {
  isMachineRuntimeOffer, MACHINE_PROGRAM_ARCHIVES_DIR, MACHINE_PROGRAM_CONFIRM_AFTER_MS, MACHINE_PROGRAM_DIR, MACHINE_PROGRAM_ROLLED_BACK_FILE,
  MACHINE_PROGRAM_TRIAL_MS,
  MACHINE_PROGRAM_SERVER_FILE, MACHINE_PROGRAM_STARTS_FILE, MACHINE_PROGRAM_SUMS_DIR, MACHINE_PROGRAM_SWITCH_FAILED_FILE,
  MACHINE_PROGRAM_TRIAL_FILE, MACHINE_PROGRAM_UPDATE_FILE, MACHINE_PROGRAM_WATCHED_FILE,
  type MachineProgramInstallState, type MachineProgramRelease, type MachineProgramReport
} from "../shared/machineProgram";
import { runCommand } from "../main/services/command";
import { readMachineBundle, releaseName } from "../main/services/machineInstaller/machineBundle";
import { MACHINE_WATCHDOG_PATH } from "../main/services/machineWatchdog";

/** Room a staging leaves free: the watchdog copies the state into it, and the
 *  machine goes on working (agreement «единый механизм…», 2.6). */
const STAGING_RESERVE_BYTES = 1024 ** 3;
/** A staging that failed (a download cut short) is tried again after this. */
const STAGING_RETRY_MS = 10 * 60_000;
/** How long the program runs before it counts as up for the watchdog. */
const UP_AFTER_MS = 60_000;

export interface MachineProgramUpdaterOptions {
  /** The environment's program folder (the service's working directory). */
  installRoot: string;
  /** The folder of the release this process runs. */
  appDir: string;
  download(reference: DeviceEventBlobReference): Promise<Buffer>;
  /** The program its server runs, undefined when it cannot be asked now. */
  serverVersion(): Promise<string | undefined>;
  log(event: string, payload: Record<string, unknown>): void;
  /** What the report says changed. */
  onChanged(): void;
  /** Installs a release's packages (npm ci); tests replace it. */
  installPackages?(dir: string): Promise<void>;
  freeBytes?(dir: string): Promise<number>;
  /** Whether this environment's service has the watchdog (tests). */
  watchdogInstalled?(): boolean;
  now?(): number;
}

interface TrialFile { release?: unknown; digest?: unknown; version?: unknown; startedAt?: unknown; previousRelease?: unknown }
interface MarkFile { release?: unknown; version?: unknown; digest?: unknown; reason?: unknown; log?: unknown; at?: unknown; startedAt?: unknown }

/**
 * The program's own side of its updates (agreement «единый механизм…», 2.6):
 * the release its owner's document names is downloaded from the server,
 * checked against the digest its owner named, unpacked and installed beside
 * the one that runs; when the machine is idle the watchdog is asked to switch
 * to it. A release on trial takes no turns and runs no scheduled tasks; it
 * confirms once it is in on its server, recognised in the roster, running
 * the code it was meant to, for two minutes. A release that was swapped back
 * is never installed again by itself.
 */
export class MachineProgramUpdater {
  private readonly dir: string;
  private readonly releasesDir: string;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly running: { version: string; digest: string; release: string };
  private wanted?: MachineRuntimeOffer;
  private staged?: MachineProgramRelease;
  private pending?: MachineProgramReport["pending"];
  private staging?: Promise<void>;
  private trial?: { release: string; digest: string; startedAt: number; previous?: string };
  private rolledBack?: MarkFile;
  private switchFailed?: MarkFile;
  private confirmed?: MachineProgramInstallState;
  private confirmedListeners: Array<() => void> = [];
  private latestOnConfirm = new Map<string, () => void>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private upTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(private readonly options: MachineProgramUpdaterOptions) {
    this.dir = path.join(options.installRoot, MACHINE_PROGRAM_DIR);
    this.releasesDir = path.join(options.installRoot, "releases");
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    const appDir = realpathOr(options.appDir);
    let bundle: { version: string; digest: string } | undefined;
    try { bundle = readMachineBundle(appDir); } catch { bundle = undefined; }
    this.running = { version: bundle?.version ?? "", digest: bundle?.digest ?? "", release: path.basename(appDir) };
  }

  /** Whether this environment's service has the watchdog that switches and
   *  swaps back: only then does the program update itself. */
  get updatesItself(): boolean {
    return this.options.watchdogInstalled?.() ?? (existsSync(MACHINE_WATCHDOG_PATH) && existsSync(path.join(this.dir, MACHINE_PROGRAM_WATCHED_FILE)));
  }

  /** Reads what the watchdog left. A release on trial waits for confirm(). */
  async start(): Promise<void> {
    this.confirmed = await readJson<MachineProgramInstallState>(path.join(this.options.installRoot, "install-state.json"));
    // A program its service does not watch (run by hand, a test) leaves the folder it runs in alone.
    if (!this.updatesItself) return;
    const trial = await readJson<TrialFile>(path.join(this.dir, MACHINE_PROGRAM_TRIAL_FILE));
    if (trial && trial.release === this.running.release && typeof trial.digest === "string") {
      this.trial = {
        release: trial.release, digest: trial.digest, startedAt: Number(trial.startedAt) * 1000 || this.startedAt,
        ...(typeof trial.previousRelease === "string" ? { previous: trial.previousRelease } : {})
      };
    }
    this.rolledBack = await readJson<MarkFile>(path.join(this.dir, MACHINE_PROGRAM_ROLLED_BACK_FILE));
    this.switchFailed = await readJson<MarkFile>(path.join(this.dir, MACHINE_PROGRAM_SWITCH_FAILED_FILE));
    if (!this.trial) await this.keepSums(this.running.release).catch(() => undefined);
    // Up for the watchdog once it ran a while: its count of failed starts ends.
    this.upTimer = setTimeout(() => void rm(path.join(this.dir, MACHINE_PROGRAM_STARTS_FILE), { force: true }).catch(() => undefined), UP_AFTER_MS);
    this.upTimer.unref?.();
  }

  inTrial(): boolean {
    return Boolean(this.trial);
  }

  /** On trial and within the time it has to confirm. */
  trialHoldsMachine(): boolean {
    return Boolean(this.trial) && this.now() - this.trial!.startedAt < MACHINE_PROGRAM_TRIAL_MS;
  }

  /** Runs once the release that runs is confirmed (at once when it is not on trial). */
  whenConfirmed(listener: () => void): void {
    if (!this.trial) listener();
    else this.confirmedListeners.push(listener);
  }

  /** Like whenConfirmed, but of the listeners given under one name only the
   *  latest runs: a release on trial applies its newest document then. */
  whenConfirmedLatest(name: string, listener: () => void): void {
    if (!this.trial) { this.latestOnConfirm.delete(name); return listener(); }
    if (!this.latestOnConfirm.has(name)) {
      this.confirmedListeners.push(() => { const latest = this.latestOnConfirm.get(name); this.latestOnConfirm.delete(name); latest?.(); });
    }
    this.latestOnConfirm.set(name, listener);
  }

  /**
   * Confirms a release on trial once it is in on its server and recognised
   * there (`identified`), runs the code its trial names, and has run for
   * MACHINE_PROGRAM_CONFIRM_AFTER_MS. Until then the watchdog may swap it back.
   */
  async confirmWhenReady(identified: Promise<void>): Promise<void> {
    const trial = this.trial;
    if (!trial) return;
    await identified;
    const wait = this.startedAt + MACHINE_PROGRAM_CONFIRM_AFTER_MS - this.now();
    if (wait > 0) await new Promise((resolve) => { const timer = setTimeout(resolve, wait); timer.unref?.(); });
    if (this.stopped) return;
    let digest = "";
    try { digest = readMachineBundle(realpathOr(this.options.appDir)).digest; } catch { digest = ""; }
    if (digest !== trial.digest) {
      this.options.log("machine.program.trial-mismatch", { release: trial.release, expected: trial.digest, running: digest });
      return;
    }
    const trialFile = await readJson<TrialFile & { blobHash?: unknown }>(path.join(this.dir, MACHINE_PROGRAM_TRIAL_FILE));
    const archive = this.staged?.digest === trial.digest ? this.staged.archive : await this.archiveOf(String(trialFile?.blobHash ?? ""));
    const state: MachineProgramInstallState = {
      version: this.running.version, digest: trial.digest, release: trial.release,
      installedAt: new Date(trial.startedAt).toISOString(), confirmedAt: new Date(this.now()).toISOString(), ...(archive ? { archive } : {})
    };
    // In this order: a watchdog that reads the trial after this finds it confirmed.
    await writeJson(path.join(this.options.installRoot, "install-state.json"), state);
    await rm(path.join(this.dir, MACHINE_PROGRAM_TRIAL_FILE), { force: true });
    this.confirmed = state;
    this.trial = undefined;
    // Its listeners run as the trial ends, before anything is awaited: a
    // document arriving meanwhile is applied after the one they hold, never
    // under it (closing review, 2026-12-20).
    for (const listener of this.confirmedListeners.splice(0)) {
      try { listener(); } catch (error) { this.options.log("machine.program.confirmed-listener-error", { message: String(error) }); }
    }
    this.options.log("machine.program.confirmed", { release: trial.release, version: this.running.version });
    await this.keepSums(trial.release).catch(() => undefined);
    await this.prune(trial.previous).catch((error: unknown) => this.options.log("machine.program.prune-error", { message: String(error) }));
    this.options.onChanged();
    if (this.wanted) this.want(this.wanted);
  }

  /** The server it is on, for the watchdog's check that it answers. */
  async noteServer(url: string): Promise<void> {
    if (!this.updatesItself) return;
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, `${MACHINE_PROGRAM_SERVER_FILE}.new`), `${url}\n`);
    await rename(path.join(this.dir, `${MACHINE_PROGRAM_SERVER_FILE}.new`), path.join(this.dir, MACHINE_PROGRAM_SERVER_FILE));
  }

  /** The release its owner's document names (undefined: none). */
  want(offer: unknown): void {
    this.wanted = isMachineRuntimeOffer(offer) ? offer : undefined;
    if (!this.wanted || !this.updatesItself || this.stopped) {
      this.setPending(undefined);
      return;
    }
    if (this.staging) return;
    const staging = this.wanted;
    this.staging = this.stage(staging).finally(() => {
      this.staging = undefined;
      // Another release named while this one was staging: that one now.
      if (this.wanted && this.wanted.digest !== staging.digest) this.want(this.wanted);
    });
  }

  /** "Try again": a release that was swapped back, or whose switch failed,
   *  is installed once more. */
  async retry(): Promise<void> {
    await rm(path.join(this.dir, MACHINE_PROGRAM_ROLLED_BACK_FILE), { force: true });
    await rm(path.join(this.dir, MACHINE_PROGRAM_SWITCH_FAILED_FILE), { force: true });
    this.rolledBack = undefined;
    this.switchFailed = undefined;
    this.options.onChanged();
    if (this.wanted) this.want(this.wanted);
  }

  /** A release staged and allowed to run now: the program asks the watchdog
   *  for it once the machine is idle (requestSwitch, then a restart). */
  readyToSwitch(): MachineProgramRelease | undefined {
    if (this.trial || !this.staged || this.staged.digest !== this.wanted?.digest) return undefined;
    return this.pending?.state === "ready" ? this.staged : undefined;
  }

  async requestSwitch(): Promise<void> {
    const staged = this.readyToSwitch();
    if (!staged) throw new Error("No release is ready to run.");
    // Flat, for the watchdog to read without a JSON parser.
    const request = {
      release: staged.release, version: staged.version, digest: staged.digest,
      ...(staged.archive ? { blobHash: staged.archive.blobHash } : {}), requestedAt: new Date(this.now()).toISOString()
    };
    await writeJson(path.join(this.dir, MACHINE_PROGRAM_UPDATE_FILE), request);
    this.options.log("machine.program.switch-requested", { release: staged.release });
  }

  report(): MachineProgramReport {
    const rolledBack = markOf(this.rolledBack);
    const failed = markOf(this.switchFailed);
    return {
      running: { version: this.running.version, digest: this.running.digest },
      ...(this.trial ? { trialSince: new Date(this.trial.startedAt).toISOString() } : {}),
      ...(this.confirmed ? { confirmed: {
        release: this.confirmed.release, version: this.confirmed.version, digest: this.confirmed.digest,
        ...(this.confirmed.archive ? { archive: this.confirmed.archive } : {})
      } } : {}),
      ...(this.pending ? { pending: this.pending } : {}),
      ...(rolledBack ? { rolledBack: { ...rolledBack, ...(typeof this.rolledBack?.log === "string" ? { log: this.rolledBack.log } : {}) } } : {}),
      ...(failed ? { failed } : {})
    };
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.upTimer) clearTimeout(this.upTimer);
  }

  // --- staging ---------------------------------------------------------------

  private async stage(offer: MachineRuntimeOffer): Promise<void> {
    if (offer.digest === this.running.digest) {
      this.setPending(undefined);
      return this.keepArchiveOfRunning(offer).catch((error: unknown) => {
        this.options.log("machine.program.archive-failed", { message: error instanceof Error ? error.message : String(error) });
      });
    }
    // Never an older program than the one that runs.
    if (this.running.version && compareVersions(offer.version, this.running.version) < 0) return this.setPending(undefined);
    const waiting = (reason: string): void => this.setPending({ version: offer.version, digest: offer.digest, state: "waiting", reason });
    if (this.rolledBack?.digest === offer.digest) return waiting("This release was swapped back. Try again to install it once more.");
    if (this.switchFailed?.digest === offer.digest) return waiting("Switching to this release failed. Try again to install it once more.");
    if (this.trial) return waiting("The release that runs is still on trial.");
    const server = await this.options.serverVersion().catch(() => undefined);
    if (!server) return this.later(offer, "Its server cannot be asked which program it runs.", "server");
    // Never newer than its server (an older server would undo what it writes).
    if (compareVersions(offer.version, server) > 0) return this.later(offer, `Its server runs ${server}; it is updated first.`, "server");
    const release = releaseName(offer);
    const target = path.join(this.releasesDir, release);
    try {
      if (!this.whole(target, offer)) {
        const free = await (this.options.freeBytes ?? freeBytes)(this.options.installRoot);
        if (free < STAGING_RESERVE_BYTES + offer.archive.byteLength * 20) return this.later(offer, "There is not enough free disk space to install it.", "space");
        this.setPending({ version: offer.version, digest: offer.digest, state: "downloading" });
        const archive = await this.keepArchive(offer);
        this.setPending({ version: offer.version, digest: offer.digest, state: "installing" });
        await this.unpack(archive, offer, target);
      }
      await this.keepSums(release);
      this.staged = { release, version: offer.version, digest: offer.digest, archive: offer.archive };
      // Named no more meanwhile: what is named now says what is pending.
      if (this.wanted?.digest !== offer.digest) return this.namedNoMore();
      this.setPending({ version: offer.version, digest: offer.digest, state: "ready" });
      this.options.log("machine.program.staged", { release });
    } catch (error) {
      this.options.log("machine.program.stage-failed", { release, message: error instanceof Error ? error.message : String(error) });
      this.later(offer, error instanceof Error ? error.message : String(error));
    }
  }

  /** A release its owner's document stopped naming while it was staged: no
   *  release is pending, or the one named now is staged next (want). */
  private namedNoMore(): void {
    if (!this.wanted) this.setPending(undefined);
  }

  /** Waits, says why, and looks again later. */
  private later(offer: MachineRuntimeOffer, reason: string, waitsFor?: "server" | "space"): void {
    if (this.wanted?.digest !== offer.digest) return this.namedNoMore();
    this.setPending({ version: offer.version, digest: offer.digest, state: "waiting", reason, ...(waitsFor ? { waitsFor } : {}) });
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => { if (this.wanted?.digest === offer.digest) this.want(this.wanted); }, STAGING_RETRY_MS);
    this.retryTimer.unref?.();
  }

  private whole(dir: string, offer: MachineRuntimeOffer): boolean {
    try {
      return readMachineBundle(dir).digest === offer.digest && existsSync(path.join(dir, "node_modules"));
    } catch {
      return false;
    }
  }

  /** The release that runs, installed another way (the one-time move over
   *  SSH, agreement «единый механизм…», 2.9), has no archive of its own: the
   *  watchdog needs one to install it again (its step 3). Once its owner
   *  names that very release, its archive is fetched and named as confirmed. */
  private async keepArchiveOfRunning(offer: MachineRuntimeOffer): Promise<void> {
    const confirmed = this.confirmed;
    if (this.trial || !confirmed || confirmed.digest !== offer.digest || confirmed.release !== this.running.release) return;
    if (confirmed.archive?.blobHash === offer.archive.blobHash && await this.archiveOf(offer.archive.blobHash)) return;
    await this.keepArchive(offer);
    const state: MachineProgramInstallState = { ...confirmed, archive: offer.archive };
    await writeJson(path.join(this.options.installRoot, "install-state.json"), state);
    this.confirmed = state;
    this.options.log("machine.program.archive-kept", { release: confirmed.release });
  }

  /** The archive from the server, checked against what its owner named, kept
   *  for the watchdog to install it again without the server. */
  private async keepArchive(offer: MachineRuntimeOffer): Promise<string> {
    const archives = path.join(this.dir, MACHINE_PROGRAM_ARCHIVES_DIR);
    const file = path.join(archives, `${offer.archive.blobHash.slice("sha256:".length)}.tar.gz`);
    const kept = await readFile(file).catch(() => undefined);
    if (kept && sha256(kept) === offer.archive.blobHash) return file;
    const bytes = await this.options.download(offer.archive);
    if (bytes.length !== offer.archive.byteLength || sha256(bytes) !== offer.archive.blobHash) {
      throw new Error("The machine program from the server does not match what its owner named.");
    }
    await mkdir(archives, { recursive: true });
    await writeFile(`${file}.partial`, bytes);
    await rename(`${file}.partial`, file);
    return file;
  }

  private async unpack(archive: string, offer: MachineRuntimeOffer, target: string): Promise<void> {
    const partial = path.join(this.releasesDir, `.${path.basename(target)}.partial`);
    await rm(partial, { recursive: true, force: true });
    await mkdir(partial, { recursive: true });
    await untar(archive, partial);
    if (readMachineBundle(partial).digest !== offer.digest) throw new Error("The machine program did not unpack as its owner built it.");
    await (this.options.installPackages ?? installPackages)(partial);
    await rm(target, { recursive: true, force: true });
    await rename(partial, target);
  }

  /** The files of a release with their sha256, as `sha256sum -c` reads them:
   *  the watchdog checks a release with it, without Node. */
  private async keepSums(release: string): Promise<void> {
    const file = path.join(this.dir, MACHINE_PROGRAM_SUMS_DIR, `${release}.sha256`);
    if (existsSync(file)) return;
    const manifest = JSON.parse(await readFile(path.join(this.releasesDir, release, "payload.json"), "utf8")) as { files?: Array<{ path?: unknown; sha256?: unknown }> };
    const lines = (manifest.files ?? []).filter((entry) => typeof entry.path === "string" && /^[0-9a-f]{64}$/.test(String(entry.sha256))
      && !/[\n\\]/.test(entry.path as string)).map((entry) => `${String(entry.sha256)}  ${String(entry.path)}`);
    if (!lines.length) return;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.new`, `${lines.join("\n")}\n`);
    await rename(`${file}.new`, file);
  }

  /** After a confirmation: the release that runs and the one before it stay
   *  (the watchdog swaps back to it), with the archive of the confirmed one. */
  private async prune(previous: string | undefined): Promise<void> {
    await rm(path.join(this.dir, "snapshot"), { recursive: true, force: true });
    const keep = new Set([this.confirmed?.release, previous, path.basename(realpathOr(path.join(this.options.installRoot, "current")))]);
    for (const name of await readdir(this.releasesDir).catch(() => [] as string[])) {
      if (!name.startsWith(".") && !keep.has(name)) await rm(path.join(this.releasesDir, name), { recursive: true, force: true });
    }
    const archiveName = this.confirmed?.archive ? `${this.confirmed.archive.blobHash.slice("sha256:".length)}.tar.gz` : undefined;
    const archives = path.join(this.dir, MACHINE_PROGRAM_ARCHIVES_DIR);
    for (const name of await readdir(archives).catch(() => [] as string[])) {
      if (name !== archiveName) await rm(path.join(archives, name), { force: true });
    }
  }

  private async archiveOf(blobHash: string): Promise<DeviceEventBlobReference | undefined> {
    if (!/^sha256:[0-9a-f]{64}$/.test(blobHash)) return undefined;
    const bytes = await readFile(path.join(this.dir, MACHINE_PROGRAM_ARCHIVES_DIR, `${blobHash.slice("sha256:".length)}.tar.gz`)).catch(() => undefined);
    if (!bytes || sha256(bytes) !== blobHash) return undefined;
    return { type: "device.event.blob", blobHash, byteLength: bytes.length, fragments: Math.ceil(bytes.length / BLOB_FRAGMENT_MAX_BYTES) };
  }

  private setPending(pending: MachineProgramReport["pending"]): void {
    if (JSON.stringify(pending) === JSON.stringify(this.pending)) return;
    this.pending = pending;
    this.options.onChanged();
  }
}

function markOf(mark: MarkFile | undefined): { version: string; digest: string; reason: string; at: string } | undefined {
  if (!mark || typeof mark.digest !== "string" || typeof mark.reason !== "string") return undefined;
  return { version: String(mark.version ?? ""), digest: mark.digest, reason: mark.reason, at: new Date(Number(mark.at) * 1000 || 0).toISOString() };
}

function realpathOr(dir: string): string {
  try { return realpathSync(dir); } catch { return dir; }
}

function sha256(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return undefined; }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.new`, `${JSON.stringify(value)}\n`);
  await rename(`${file}.new`, file);
}

async function freeBytes(dir: string): Promise<number> {
  const stats = await statfs(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}

async function installPackages(dir: string): Promise<void> {
  const result = await runCommand("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, timeoutMs: 15 * 60_000 });
  if (result.exitCode !== 0) throw new Error(`Its packages did not install: ${(result.stderr || result.stdout).trim().slice(-400)}`);
}

async function untar(archive: string, dir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("tar", ["-xzf", archive, "-C", dir, "--no-same-owner"], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => { errors += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`The machine program could not be unpacked: ${errors.trim().slice(-400)}`)));
  });
}
