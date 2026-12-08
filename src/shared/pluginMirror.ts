/**
 * The plugins of the User's agents on every computer she has.
 *
 * A member on a cloud machine has the same plugins as a member on her Mac
 * (docs/parity-requirements.md, requirement 2): the computer that set up a
 * machine publishes the plugins its own CLIs have installed and enabled, with
 * its settings on the User's server, sealed for that machine
 * (MachineSettingsDocument.plugins). The machine installs them with the same
 * CLIs' own commands and removes the ones it installed that the computer no
 * longer has; it reports where each stands (machine.plugins.state). Install
 * and Remove in Settings → Plugins change the computer's CLIs, so every
 * machine follows (the User's decision, 2026-12-08: a plugin installed in
 * AccordAgents goes on all her computers).
 */

export type PluginMirrorProviderKind = "claude-code" | "codex-cli";

export const PLUGIN_MIRROR_PROVIDERS: readonly PluginMirrorProviderKind[] = ["claude-code", "codex-cli"];

export function isPluginMirrorProviderKind(value: unknown): value is PluginMirrorProviderKind {
  return value === "claude-code" || value === "codex-cli";
}

/** One plugin a computer's CLI has installed and enabled for the User. */
export interface MirroredPlugin {
  /** The CLI's own id: `name@marketplace`. */
  pluginId: string;
  /** Where its marketplace comes from (`owner/repo`, a git URL), for a CLI
   *  that does not have it yet; absent for a marketplace the CLI brings itself. */
  marketplaceSource?: string;
  /** The marketplace-declared command the User accepted for it in
   *  AccordAgents (Claude Code's `--accept-command`); valid only for that
   *  command of that plugin and catalog, as the CLI checks itself. */
  acceptedCommandSha256?: string;
}

/** The computer's plugins by CLI. A CLI that is absent was not read (not
 *  installed, or its list failed): a machine keeps what it has for it. */
export type PluginMirrorSet = Partial<Record<PluginMirrorProviderKind, MirroredPlugin[]>>;

const PLUGIN_ID = /^[A-Za-z0-9._-]{1,128}@[A-Za-z0-9._-]{1,128}$/;
const MAX_PLUGINS_PER_PROVIDER = 500;

export function isPluginId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_ID.test(value);
}

export function isPluginMirrorSet(value: unknown): value is PluginMirrorSet {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value as Record<string, unknown>).every(([provider, plugins]) =>
    isPluginMirrorProviderKind(provider) && Array.isArray(plugins) && plugins.length <= MAX_PLUGINS_PER_PROVIDER &&
    plugins.every((plugin) => {
      if (!plugin || typeof plugin !== "object") return false;
      const entry = plugin as Partial<MirroredPlugin>;
      return isPluginId(entry.pluginId) &&
        (entry.marketplaceSource === undefined || (typeof entry.marketplaceSource === "string" && entry.marketplaceSource.length <= 2048)) &&
        (entry.acceptedCommandSha256 === undefined || (typeof entry.acceptedCommandSha256 === "string" && /^[a-f0-9]{64}$/.test(entry.acceptedCommandSha256)));
    }));
}

/** Where one plugin of the set stands on a machine. */
export interface MachinePluginReport {
  providerKind: PluginMirrorProviderKind;
  pluginId: string;
  state: "installed" | "installing" | "failed";
  /** What the CLI said when it could not install it. */
  message?: string;
}

/** Machine -> desktop: where every plugin of the set it was given stands, as
 *  one list that replaces what it reported before. Sent when it changes and
 *  when a desktop greets the machine. */
export interface MachinePluginsStateBody {
  type: "machine.plugins.state";
  plugins: MachinePluginReport[];
}

export function machinePluginReportsFromWire(value: unknown): MachinePluginReport[] {
  if (!Array.isArray(value)) return [];
  const reports: MachinePluginReport[] = [];
  for (const item of value.slice(0, MAX_PLUGINS_PER_PROVIDER * PLUGIN_MIRROR_PROVIDERS.length)) {
    if (!item || typeof item !== "object") continue;
    const report = item as Partial<MachinePluginReport>;
    if (!isPluginMirrorProviderKind(report.providerKind) || !isPluginId(report.pluginId)) continue;
    if (report.state !== "installed" && report.state !== "installing" && report.state !== "failed") continue;
    reports.push({
      providerKind: report.providerKind,
      pluginId: report.pluginId,
      state: report.state,
      ...(typeof report.message === "string" && report.message ? { message: report.message.slice(0, 600) } : {})
    });
  }
  return reports;
}

/** Where a plugin stands on one of the User's computers, for Settings → Plugins. */
export interface PluginPlace {
  /** Absent for this computer. */
  machineId?: string;
  name: string;
  state: "installed" | "installing" | "waiting" | "failed" | "unavailable";
  message?: string;
}
