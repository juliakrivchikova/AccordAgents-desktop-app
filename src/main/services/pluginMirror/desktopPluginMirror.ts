import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MachineLinkStatus } from "../../../shared/machineLink";
import {
  PLUGIN_MIRROR_PROVIDERS, isPluginId, pluginMirrorSetFromWire, type MirroredPlugin, type PluginMirrorProviderKind, type PluginMirrorSet, type PluginPlace
} from "../../../shared/pluginMirror";
import type { AvailablePlugin, InstalledPlugin, PluginCli, PluginCliOutcome } from "./pluginCli";

/** How often this computer's plugins are read again, for a change made in a
 *  terminal or by a member (machines follow it). */
export const DESKTOP_PLUGIN_RECHECK_MS = 10 * 60_000;

export interface DesktopPluginMirrorOptions {
  cli: Pick<PluginCli, "installed" | "available" | "install" | "remove">;
  /** The machines this computer set up, as the link last knew them. */
  machines: () => MachineLinkStatus[];
  /** Where the commands the User accepted for a plugin are kept. */
  statePath: string;
  /** This computer's set changed: machines are given it. */
  onSetChanged: () => void;
  /** Plugins were installed or removed here: members' live CLIs load them. */
  onLocalPluginsChanged: () => void;
  log: (event: string, payload: Record<string, unknown>) => void;
  computerName?: string;
}

/** Why a machine gets no plugins of this computer: its owner turned them off
 *  for it, or has not chosen yet what it gets (shared/machineSharing.ts). */
export type WithheldPlugins = "off" | "not-chosen";

interface ProviderRead {
  plugins?: InstalledPlugin[];
  error?: string;
}

/**
 * This computer's side of shared/pluginMirror.ts: what its CLIs have, what
 * they offer, Install and Remove from Settings → Plugins, and where each
 * plugin stands on the machines it set up.
 */
export class DesktopPluginMirror {
  private reads: Partial<Record<PluginMirrorProviderKind, ProviderRead>> = {};
  private available?: Partial<Record<PluginMirrorProviderKind, AvailablePlugin[]>>;
  private reading?: Promise<void>;
  private accepted?: Map<string, string>;
  private publishedKey = "";
  private timer?: ReturnType<typeof setInterval>;
  /** A change of this computer's own plugins runs alone. */
  private changing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: DesktopPluginMirrorOptions) {}

  /** Reads this computer's plugins again every few minutes while it has
   *  machines to give them to (Settings → Plugins reads them when opened). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.options.machines().length > 0) void this.refresh().catch(() => undefined);
    }, DESKTOP_PLUGIN_RECHECK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** What machines are given: each CLI read without error, its installed and
   *  enabled plugins whose marketplace another computer can reach. Undefined
   *  until this computer's plugins have been read once. */
  current(): PluginMirrorSet | undefined {
    const set: PluginMirrorSet = {};
    for (const provider of PLUGIN_MIRROR_PROVIDERS) {
      const plugins = this.reads[provider]?.plugins;
      if (!plugins) continue;
      set[provider] = plugins.filter((plugin) => plugin.enabled && !plugin.localOnly).map((plugin): MirroredPlugin => {
        const accepted = this.accepted?.get(acceptedKey(provider, plugin.pluginId));
        return {
          pluginId: plugin.pluginId,
          ...(plugin.marketplaceSource ? { marketplaceSource: plugin.marketplaceSource } : {}),
          ...(plugin.marketplaceRef ? { marketplaceRef: plugin.marketplaceRef } : {}),
          ...(plugin.marketplaceSparsePaths ? { marketplaceSparsePaths: plugin.marketplaceSparsePaths } : {}),
          ...(accepted ? { acceptedCommandSha256: accepted } : {})
        };
      });
    }
    // Exactly what a machine takes (pluginMirrorSetFromWire): no more than
    // it reads, so the places shown match what it is given.
    return Object.keys(set).length > 0 ? pluginMirrorSetFromWire(set) : undefined;
  }

  /** Reads this computer's plugins again (and, with `available`, what its
   *  CLIs offer); machines are given a set that changed. */
  refresh(options: { available?: boolean } = {}): Promise<void> {
    const run = (this.reading ?? Promise.resolve()).then(() => this.read(options));
    const tracked: Promise<void> = run.catch(() => undefined).finally(() => { if (this.reading === tracked) this.reading = undefined; });
    this.reading = tracked;
    return run;
  }

  /** The plugins as read, reading them first when they never were. */
  ensureRead(options: { available?: boolean } = {}): Promise<void> {
    const needed = (): boolean => Object.keys(this.reads).length === 0 || Boolean(options.available && !this.available);
    if (!needed()) return Promise.resolve();
    // A read already running is waited for, not asked again.
    if (this.reading) return this.reading.then(() => (needed() ? this.refresh(options) : undefined));
    return this.refresh(options);
  }

  installedOn(provider: PluginMirrorProviderKind): InstalledPlugin[] | undefined {
    return this.reads[provider]?.plugins;
  }

  availableOn(provider: PluginMirrorProviderKind): AvailablePlugin[] {
    return this.available?.[provider] ?? [];
  }

  /** Installs a plugin here with the CLI's own command; every machine follows. */
  install(provider: PluginMirrorProviderKind, pluginId: string, acceptCommandSha256?: string): Promise<PluginCliOutcome> {
    return this.change(async () => {
      const outcome = await this.options.cli.install(provider, { pluginId, ...(acceptCommandSha256 ? { acceptedCommandSha256: acceptCommandSha256 } : {}) });
      this.options.log("plugins.install", { provider, pluginId, ok: outcome.ok, ...(outcome.ok ? {} : { message: outcome.message }) });
      if (outcome.ok && acceptCommandSha256) await this.rememberAccepted(provider, pluginId, acceptCommandSha256);
      return outcome;
    });
  }

  /** Removes a plugin here; every machine that installed it for this computer follows. */
  remove(provider: PluginMirrorProviderKind, pluginId: string): Promise<PluginCliOutcome> {
    return this.change(async () => {
      const outcome = await this.options.cli.remove(provider, pluginId);
      this.options.log("plugins.remove", { provider, pluginId, ok: outcome.ok, ...(outcome.ok ? {} : { message: outcome.message }) });
      if (outcome.ok) await this.rememberAccepted(provider, pluginId, undefined);
      return outcome;
    });
  }

  /** Where an installed plugin stands on each of the User's computers;
   *  undefined when this computer set up no machine. */
  places(provider: PluginMirrorProviderKind, pluginId: string, withheld?: ReadonlyMap<string, WithheldPlugins>): PluginPlace[] | undefined {
    const machines = this.options.machines();
    if (machines.length === 0) return undefined;
    const local = this.reads[provider]?.plugins?.find((plugin) => plugin.pluginId === pluginId);
    if (!local) return undefined;
    const places: PluginPlace[] = [{ name: this.options.computerName ?? (process.platform === "darwin" ? "This Mac" : "This computer"), state: "installed" }];
    if (!local.enabled) return places;
    for (const machine of machines) {
      places.push({ machineId: machine.machineId, name: machine.name, ...machinePlace(machine, provider, local, withheld?.get(machine.machineId)) });
    }
    return places;
  }

  private change(work: () => Promise<PluginCliOutcome>): Promise<PluginCliOutcome> {
    const run = this.changing.then(async () => {
      const outcome = await work();
      if (outcome.ok) this.options.onLocalPluginsChanged();
      await this.refresh().catch(() => undefined);
      return outcome;
    });
    this.changing = run.catch(() => undefined);
    return run;
  }

  private async read(options: { available?: boolean }): Promise<void> {
    await this.loadAccepted();
    const reads: Partial<Record<PluginMirrorProviderKind, ProviderRead>> = {};
    await Promise.all(PLUGIN_MIRROR_PROVIDERS.map(async (provider) => {
      try {
        reads[provider] = { plugins: await this.options.cli.installed(provider) };
      } catch (error) {
        reads[provider] = { error: error instanceof Error ? error.message : String(error) };
      }
    }));
    this.reads = reads;
    if (options.available) {
      const available: Partial<Record<PluginMirrorProviderKind, AvailablePlugin[]>> = {};
      await Promise.all(PLUGIN_MIRROR_PROVIDERS.map(async (provider) => {
        available[provider] = reads[provider]?.plugins ? await this.options.cli.available(provider).catch(() => []) : [];
      }));
      this.available = available;
    }
    const key = JSON.stringify(this.current() ?? null);
    if (key !== this.publishedKey) {
      this.publishedKey = key;
      this.options.onSetChanged();
    }
  }

  private async loadAccepted(): Promise<void> {
    if (this.accepted) return;
    const accepted = new Map<string, string>();
    const text = await readFile(this.options.statePath, "utf8").catch(() => undefined);
    try {
      const parsed = text ? JSON.parse(text) as { accepted?: Record<string, unknown> } : {};
      for (const [key, sha] of Object.entries(parsed.accepted ?? {})) {
        if (typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha) && isPluginId(key.split("\0")[1])) accepted.set(key, sha);
      }
    } catch {
      // A file that cannot be read keeps nothing: the CLI asks again.
    }
    this.accepted = accepted;
  }

  private async rememberAccepted(provider: PluginMirrorProviderKind, pluginId: string, sha: string | undefined): Promise<void> {
    await this.loadAccepted();
    const key = acceptedKey(provider, pluginId);
    if (sha) this.accepted!.set(key, sha);
    else if (!this.accepted!.delete(key)) return;
    await mkdir(path.dirname(this.options.statePath), { recursive: true });
    const temp = `${this.options.statePath}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify({ accepted: Object.fromEntries(this.accepted!) }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temp, this.options.statePath);
  }
}

function acceptedKey(provider: PluginMirrorProviderKind, pluginId: string): string {
  return `${provider}\0${pluginId}`;
}

function machinePlace(machine: MachineLinkStatus, provider: PluginMirrorProviderKind, local: InstalledPlugin, withheld?: WithheldPlugins): Omit<PluginPlace, "name" | "machineId"> {
  if (withheld === "off") return { state: "unavailable", message: `Plugins are turned off for ${machine.name} on its page in Settings → Machines.` };
  if (withheld) return { state: "waiting", message: `Waits for the choice of what ${machine.name} gets, in Settings → Machines.` };
  if (local.localOnly) {
    return { state: "unavailable", message: "Its marketplace is a folder on this computer, which the machine does not have." };
  }
  const report = machine.plugins?.find((entry) => entry.providerKind === provider && entry.pluginId === local.pluginId);
  if (report) return { state: report.state, ...(report.message ? { message: report.message } : {}) };
  if (machine.lastHello && machine.lastHello.pluginMirrorSupported !== true) {
    return { state: "waiting", message: `Installs once ${machine.name}'s program is updated.` };
  }
  return machine.connected
    ? { state: "installing" }
    : { state: "waiting", message: `Installs when ${machine.name} is on.` };
}
