import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { copyFile, link, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DeviceEventBlobReference } from "../shared/deviceEventBlobs";
import { isBundlePath, type MachineAgentSetupPack, type MachineAgentSetupUnit } from "../shared/machineAgentSetup";
import { runCommand } from "../main/services/command";
import { openAgentSetupPiece, withTransferRetries } from "../main/services/machineAgentSetup/pieces";
import { remotePortableSetupActivationScript } from "../main/services/remoteAgentSetup/activationScript";
import { remoteProfileCommand } from "../main/services/remoteWorkerTarget";

const ACTIVATION_TIMEOUT_MS = 60_000;
const DOCUMENT_WAIT_MS = 2 * 60_000;
const UNITS_FILE = "units.json";

export interface MachineAgentSetupApplierOptions {
  /** `<program folder>/agent-setup`: where the SSH path put it too. */
  setupRoot: string;
  /** The HOME members run in, when it is not the account's own. */
  profileHome?: string;
  download(reference: DeviceEventBlobReference): Promise<Buffer>;
  log(event: string, payload: Record<string, unknown>): void;
}

/**
 * The machine's side of the agent setup its settings name
 * (shared/machineAgentSetup.ts): the units it does not have yet fetched from
 * the User's server, opened with their keys and unpacked into a new bundle
 * folder beside the old ones; the units it has already linked from the
 * bundle that holds them. The bundle is then activated by the same script
 * the SSH path ran (remoteAgentSetup/activationScript.ts), so the CLIs see
 * exactly what they saw before. Settings that arrive while a bundle is being
 * made are taken next; a failure is kept until the next settings or the next
 * request for it.
 */
export class MachineAgentSetupApplier {
  private wanted?: MachineAgentSetupPack;
  private applied?: string;
  private failure?: { fingerprint: string; message: string };
  private running?: Promise<void>;
  private readonly events = new EventEmitter();

  constructor(private readonly options: MachineAgentSetupApplierOptions) {
    this.events.setMaxListeners(0);
  }

  /** The pack the latest settings name (none: the computer sends none). */
  want(pack: MachineAgentSetupPack | undefined): void {
    if (!pack) return;
    if (this.wanted?.fingerprint === pack.fingerprint && this.wanted.units.length === pack.units.length &&
        this.wanted.units.every((unit, index) => unit.hash === pack.units[index]?.hash && unit.key === pack.units[index]?.key)) return;
    this.wanted = pack;
    if (pack.fingerprint === this.applied) {
      // The same bundle cut anew (a newer computer): with its new units
      // recorded, the next change fetches only what changed.
      void recordUnits(path.join(this.options.setupRoot, "bundles", pack.fingerprint), pack).catch(() => undefined);
    }
    if (this.failure?.fingerprint === pack.fingerprint) this.failure = undefined;
    this.events.emit("wanted");
    this.kick();
  }

  /** For the operation: the bundle `fingerprint` active, once the settings
   *  that name it have arrived. */
  async waitFor(fingerprint: string, signal: AbortSignal, progress: (message: string) => void): Promise<{ fingerprint: string }> {
    await this.until(() => this.wanted?.fingerprint === fingerprint, signal, DOCUMENT_WAIT_MS,
      "This machine did not get the settings that name this agent setup. Try again in a moment.");
    if (this.applied === fingerprint) return { fingerprint };
    if (this.failure?.fingerprint === fingerprint && !this.running) {
      this.failure = undefined;
      this.kick();
    }
    const listener = (message: string): void => progress(message);
    this.events.on("progress", listener);
    try {
      await this.until(() => this.applied === fingerprint || this.failure?.fingerprint === fingerprint || this.wanted?.fingerprint !== fingerprint, signal);
    } finally {
      this.events.off("progress", listener);
    }
    if (this.applied === fingerprint) return { fingerprint };
    if (this.failure?.fingerprint === fingerprint) throw new Error(this.failure.message);
    throw new Error("Newer settings arrived while this agent setup was being made ready.");
  }

  private until(done: () => boolean, signal: AbortSignal, timeoutMs?: number, timeoutMessage?: string): Promise<void> {
    if (done()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const check = (): void => { if (done()) finish(); };
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(new Error(timeoutMessage ?? "Timed out.")), timeoutMs);
      const aborted = (): void => finish(signal.reason instanceof Error ? signal.reason : new Error("Cancelled."));
      const finish = (error?: Error): void => {
        if (timer) clearTimeout(timer);
        this.events.off("wanted", check);
        this.events.off("settled", check);
        signal.removeEventListener("abort", aborted);
        if (error) reject(error); else resolve();
      };
      this.events.on("wanted", check);
      this.events.on("settled", check);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }

  private kick(): void {
    this.running ??= this.loop().finally(() => { this.running = undefined; });
  }

  private async loop(): Promise<void> {
    while (this.wanted && this.wanted.fingerprint !== this.applied && this.failure?.fingerprint !== this.wanted.fingerprint) {
      const pack = this.wanted;
      const startedAt = Date.now();
      try {
        await this.apply(pack);
        this.applied = pack.fingerprint;
        this.options.log("machine.agent-setup.applied", { fingerprint: pack.fingerprint, units: pack.units.length, durationMs: Date.now() - startedAt });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.failure = { fingerprint: pack.fingerprint, message };
        this.options.log("machine.agent-setup.error", { fingerprint: pack.fingerprint, message });
      }
      this.events.emit("settled");
    }
  }

  private say(message: string): void {
    this.events.emit("progress", message);
  }

  private async apply(pack: MachineAgentSetupPack): Promise<void> {
    const { setupRoot } = this.options;
    const bundles = path.join(setupRoot, "bundles");
    const bundle = path.join(bundles, pack.fingerprint);
    const statePath = path.join(setupRoot, "state.json");
    const state = await readJson(statePath);
    if (state?.fingerprint === pack.fingerprint && await manifestFingerprint(bundle) === pack.fingerprint) {
      await recordUnits(bundle, pack);
      return;
    }
    await mkdir(bundles, { recursive: true, mode: 0o700 });
    if (await manifestFingerprint(bundle) !== pack.fingerprint) await this.assemble(pack, bundles, bundle, typeof state?.fingerprint === "string" ? state.fingerprint : undefined);
    else await recordUnits(bundle, pack);
    this.say("Switching the members to the new agent setup…");
    await this.activate(bundle, statePath);
  }

  /** The bundle folder made from units: linked from a bundle that has them,
   *  or fetched. Made aside and moved in whole. */
  private async assemble(pack: MachineAgentSetupPack, bundles: string, bundle: string, active: string | undefined): Promise<void> {
    const partial = path.join(bundles, `.${pack.fingerprint}.${process.pid}.partial`);
    await rm(partial, { recursive: true, force: true });
    await mkdir(partial, { recursive: true, mode: 0o700 });
    try {
      const held = await unitsHeld(bundles, active);
      const fetch: MachineAgentSetupUnit[] = [];
      for (const unit of pack.units) {
        if (!unit.roots.every(isBundlePath)) throw new Error("The agent setup names a place outside its folder.");
        const from = held.get(unit.hash);
        if (!from || !await linkUnit(from, partial, unit.roots)) fetch.push(unit);
      }
      const total = fetch.reduce((sum, unit) => sum + unit.bytes, 0);
      let done = 0;
      let said = -1;
      for (const unit of fetch) {
        await this.fetchUnit(unit, partial, (bytes) => {
          done += bytes;
          const percent = Math.min(99, Math.floor((done / Math.max(1, total)) * 100));
          if (percent !== said) this.say(`Getting your agent setup from your server… ${percent}%`);
          said = percent;
        });
      }
      await recordUnits(partial, pack);
      if (await manifestFingerprint(partial) !== pack.fingerprint) throw new Error("The agent setup did not unpack as its computer built it.");
      try {
        await rename(partial, bundle);
      } catch (error) {
        // Made meanwhile (the SSH path still copies to machines it set up).
        if (await manifestFingerprint(bundle) !== pack.fingerprint) throw error;
      }
    } finally {
      await rm(partial, { recursive: true, force: true });
    }
  }

  private async fetchUnit(unit: MachineAgentSetupUnit, into: string, onBytes: (bytes: number) => void): Promise<void> {
    const tar = spawn("tar", ["-xf", "-", "-C", into, "--no-same-owner"], { stdio: ["pipe", "ignore", "pipe"] });
    let errors = "";
    tar.stderr.on("data", (chunk: Buffer) => { errors = `${errors}${chunk.toString("utf8")}`.slice(-2000); });
    tar.stdin.on("error", () => undefined);
    const exited = new Promise<number | null>((resolve, reject) => {
      tar.on("error", reject);
      tar.on("close", resolve);
    });
    try {
      for (let index = 0; index < unit.pieces.length; index += 1) {
        const piece = unit.pieces[index]!;
        const sealed = await withTransferRetries(() => this.options.download(piece)).catch((error: unknown) => {
          if ((error as { status?: unknown }).status === 404) {
            throw new Error("Your server no longer has part of the agent setup. The computer that set up this machine puts it up again when it next runs.");
          }
          throw error;
        });
        const plain = openAgentSetupPiece(sealed, unit.key, unit.hash, index, unit.pieces.length);
        if (!tar.stdin.write(plain)) await new Promise<void>((resolve) => tar.stdin.once("drain", () => resolve()));
        onBytes(plain.length);
      }
      tar.stdin.end();
    } catch (error) {
      tar.kill("SIGKILL");
      await exited.catch(() => undefined);
      throw error;
    }
    const code = await exited;
    if (code !== 0) throw new Error(`The agent setup could not be unpacked: ${errors.trim().slice(-400) || `tar exited with ${code}`}`);
  }

  private async activate(bundle: string, statePath: string): Promise<void> {
    const node = `'${process.execPath.replace(/'/g, `'\\''`)}'`;
    const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
    const result = await runCommand("bash", ["-c", remoteProfileCommand(this.options.profileHome, `umask 077; ${node} - -- ${quote(bundle)} ${quote(statePath)}`)], {
      input: remotePortableSetupActivationScript(), timeoutMs: ACTIVATION_TIMEOUT_MS
    });
    const answer = parseLastJson(result.stdout);
    if (answer?.ok !== true) throw new Error("The agent setup could not be switched on.");
  }
}

/** Which units a bundle holds, where: a bundle made here from another cut of
 *  the same files (or by the SSH path) holds the new cut's units too. */
async function recordUnits(bundle: string, pack: MachineAgentSetupPack): Promise<void> {
  const target = path.join(bundle, UNITS_FILE);
  const partial = `${target}.${process.pid}.partial`;
  await writeFile(partial, `${JSON.stringify(Object.fromEntries(pack.units.map((unit) => [unit.hash, unit.roots])))}\n`, { mode: 0o600 });
  await rename(partial, target);
}

/** Units the bundles here hold, by hash: the active bundle's first. */
async function unitsHeld(bundles: string, active: string | undefined): Promise<Map<string, string>> {
  const held = new Map<string, string>();
  const names = await readdir(bundles).catch(() => [] as string[]);
  const ordered = [...(active && names.includes(active) ? [active] : []), ...names.filter((name) => name !== active && !name.startsWith("."))];
  for (const name of ordered) {
    const units = await readJson(path.join(bundles, name, UNITS_FILE));
    for (const hash of Object.keys(units ?? {})) if (!held.has(hash)) held.set(hash, path.join(bundles, name));
  }
  return held;
}

/** The unit's files linked (or, across devices, copied) from a bundle that
 *  has them; false when that bundle lacks any of them. */
async function linkUnit(from: string, into: string, roots: string[]): Promise<boolean> {
  try {
    for (const root of roots) await linkTree(path.join(from, ...root.split("/")), path.join(into, ...root.split("/")));
    return true;
  } catch {
    for (const root of roots) await rm(path.join(into, ...root.split("/")), { recursive: true, force: true });
    return false;
  }
}

async function linkTree(source: string, target: string): Promise<void> {
  const stats = await lstat(source);
  if (stats.isDirectory()) {
    await mkdir(target, { recursive: true, mode: 0o700 });
    for (const name of await readdir(source)) await linkTree(path.join(source, name), path.join(target, name));
    return;
  }
  if (!stats.isFile()) return;
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await link(source, target).catch(() => copyFile(source, target));
}

async function manifestFingerprint(bundle: string): Promise<string | undefined> {
  const manifest = await readJson(path.join(bundle, "manifest.json"));
  return typeof manifest?.fingerprint === "string" ? manifest.fingerprint : undefined;
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function parseLastJson(text: string): Record<string, unknown> | undefined {
  for (const line of text.trim().split("\n").reverse()) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch { /* not this line */ }
  }
  return undefined;
}
