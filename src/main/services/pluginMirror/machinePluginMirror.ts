import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PLUGIN_MIRROR_PROVIDERS, isPluginId, type MachinePluginReport, type PluginMirrorProviderKind, type PluginMirrorSet
} from "../../../shared/pluginMirror";
import type { InstalledPlugin, PluginCli } from "./pluginCli";

/** A plugin that did not install is tried again after this (a network that
 *  was down, a repository that did not answer), and with every new set. */
export const MACHINE_PLUGIN_RETRY_MS = 60 * 60_000;
const REPORT_COALESCE_MS = 250;

export interface MachinePluginMirrorOptions {
  cli: Pick<PluginCli, "installed" | "install" | "remove">;
  /** Where the plugins this machine installed for its computer are kept
   *  across restarts: only those are removed when the computer drops one. */
  statePath: string;
  /** Where every plugin of the set stands now, for the computer. */
  onReports: (reports: MachinePluginReport[]) => void;
  /** Plugins were installed or removed: members' live CLIs load them. */
  onPluginsChanged: () => void;
  log: (event: string, payload: Record<string, unknown>) => void;
  retryMs?: number;
}

interface MirrorState {
  version: 1;
  /** Plugin ids this machine holds because its computer has them, by CLI. */
  owned: Partial<Record<PluginMirrorProviderKind, string[]>>;
}

/**
 * A cloud machine's side of shared/pluginMirror.ts: its CLIs install the
 * plugins its computer has, with their own commands, and remove the ones they
 * installed for it that the computer no longer has. One pass at a time; a set
 * that arrives meanwhile is taken by the next pass.
 */
export class MachinePluginMirror {
  private wanted?: PluginMirrorSet;
  private readonly reports = new Map<string, MachinePluginReport>();
  private running?: Promise<void>;
  private again = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private reportTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly options: MachinePluginMirrorOptions) {}

  /** The computer's set as its settings brought it; absent (a computer from
   *  before) leaves everything as it is. */
  setWanted(set: PluginMirrorSet | undefined): Promise<void> {
    if (!set || this.closed) return this.running ?? Promise.resolve();
    this.wanted = set;
    return this.kick();
  }

  /** Where every plugin of the set stands, as last found. */
  currentReports(): MachinePluginReport[] {
    return [...this.reports.values()];
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.reportTimer) clearTimeout(this.reportTimer);
    this.retryTimer = undefined;
    this.reportTimer = undefined;
  }

  private kick(): Promise<void> {
    this.again = true;
    if (this.running) return this.running;
    const run = (async () => {
      while (this.again && !this.closed) {
        this.again = false;
        await this.pass().catch((error: unknown) => {
          this.options.log("machine.plugins.pass-failed", { message: errorText(error) });
        });
      }
    })().finally(() => { this.running = undefined; });
    this.running = run;
    return run;
  }

  private async pass(): Promise<void> {
    const wanted = this.wanted;
    if (!wanted) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const state = await this.readState();
    let changed = false;
    let failed = false;
    for (const provider of PLUGIN_MIRROR_PROVIDERS) {
      const plugins = wanted[provider];
      if (!plugins || this.closed) continue;
      const wantedIds = new Set(plugins.map((plugin) => plugin.pluginId));
      for (const key of [...this.reports.keys()]) {
        const report = this.reports.get(key)!;
        if (report.providerKind === provider && !wantedIds.has(report.pluginId)) this.reports.delete(key);
      }
      let installed: InstalledPlugin[];
      try {
        installed = await this.options.cli.installed(provider);
      } catch (error) {
        // This CLI cannot say what it has (not installed here, not answering):
        // nothing is installed or removed for it.
        failed = true;
        for (const plugin of plugins) this.report({ providerKind: provider, pluginId: plugin.pluginId, state: "failed", message: errorText(error) });
        continue;
      }
      const owned = new Set(state.owned[provider] ?? []);
      const enabled = new Set(installed.filter((plugin) => plugin.enabled).map((plugin) => plugin.pluginId));
      const present = new Set(installed.map((plugin) => plugin.pluginId));
      for (const plugin of plugins) {
        // Closing mid-pass still records what this pass installed (below).
        if (this.closed) break;
        if (enabled.has(plugin.pluginId)) {
          // Already here (a member installed it, or an earlier pass did):
          // it stays this computer's only if an earlier pass installed it.
          this.report({ providerKind: provider, pluginId: plugin.pluginId, state: "installed" });
          continue;
        }
        this.report({ providerKind: provider, pluginId: plugin.pluginId, state: "installing" });
        const outcome = await this.options.cli.install(provider, plugin);
        if (outcome.ok) {
          // What was on this machine before, enabled again, is not removed
          // when the computer drops it.
          if (!present.has(plugin.pluginId)) owned.add(plugin.pluginId);
          changed = true;
          this.report({ providerKind: provider, pluginId: plugin.pluginId, state: "installed" });
        } else {
          failed = true;
          this.report({ providerKind: provider, pluginId: plugin.pluginId, state: "failed", message: outcome.message });
        }
        this.options.log("machine.plugins.install", { provider, pluginId: plugin.pluginId, ok: outcome.ok, ...(outcome.ok ? {} : { message: outcome.message }) });
      }
      for (const pluginId of [...owned]) {
        if (wantedIds.has(pluginId) || this.closed) continue;
        if (!present.has(pluginId)) {
          owned.delete(pluginId);
          continue;
        }
        const outcome = await this.options.cli.remove(provider, pluginId);
        this.options.log("machine.plugins.remove", { provider, pluginId, ok: outcome.ok, ...(outcome.ok ? {} : { message: outcome.message }) });
        if (outcome.ok) {
          owned.delete(pluginId);
          changed = true;
        } else {
          failed = true;
        }
      }
      state.owned[provider] = [...owned].sort();
    }
    await this.writeState(state).catch((error: unknown) => {
      this.options.log("machine.plugins.state-write-failed", { message: errorText(error) });
    });
    this.flushReports();
    if (changed) this.options.onPluginsChanged();
    if (failed && !this.closed) {
      this.retryTimer = setTimeout(() => { this.retryTimer = undefined; void this.kick(); }, this.options.retryMs ?? MACHINE_PLUGIN_RETRY_MS);
      this.retryTimer.unref?.();
    }
  }

  /** Several plugins found as they are at once go to the computer together. */
  private report(report: MachinePluginReport): void {
    this.reports.set(`${report.providerKind}\0${report.pluginId}`, report);
    if (this.reportTimer || this.closed) return;
    this.reportTimer = setTimeout(() => this.flushReports(), REPORT_COALESCE_MS);
    this.reportTimer.unref?.();
  }

  private flushReports(): void {
    if (this.reportTimer) clearTimeout(this.reportTimer);
    this.reportTimer = undefined;
    if (!this.closed) this.options.onReports(this.currentReports());
  }

  private async readState(): Promise<MirrorState> {
    const text = await readFile(this.options.statePath, "utf8").catch(() => undefined);
    if (!text) return { version: 1, owned: {} };
    try {
      const parsed = JSON.parse(text) as Partial<MirrorState>;
      const owned: MirrorState["owned"] = {};
      for (const provider of PLUGIN_MIRROR_PROVIDERS) {
        const ids = parsed.owned?.[provider];
        if (Array.isArray(ids)) owned[provider] = ids.filter(isPluginId);
      }
      return { version: 1, owned };
    } catch {
      return { version: 1, owned: {} };
    }
  }

  private async writeState(state: MirrorState): Promise<void> {
    await mkdir(path.dirname(this.options.statePath), { recursive: true });
    const temp = `${this.options.statePath}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temp, this.options.statePath);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
