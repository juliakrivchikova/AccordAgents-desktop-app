import { CommandError, commandEnvironment, ensureLoginShellEnvPrimed, resolveCommandPath, runCommand, type CommandResult } from "../command";
import { CLAUDE_CODE_COMMAND_ENV_OPTIONS } from "../cliAgents/claude/commandEnvironment";
import { filterAllowedAgentEnvironment } from "../../../shared/agentEnvironment";
import type { PluginChangeResult } from "../../../shared/types";
import { isPluginId, type MirroredPlugin, type PluginMirrorProviderKind } from "../../../shared/pluginMirror";
import { claudeMarketplaceSparsePaths, codexMarketplaceGitOptions } from "./marketplaceOrigins";

/** The environment members' CLIs get on this device (Settings → Environment
 *  included), so a plugin lands where a member's CLI looks for it. */
export async function memberCommandEnvironment(manual: () => Promise<{ env: NodeJS.ProcessEnv }>): Promise<NodeJS.ProcessEnv> {
  await ensureLoginShellEnvPrimed();
  const extra = filterAllowedAgentEnvironment((await manual().catch(() => undefined))?.env);
  return commandEnvironment(Object.keys(extra).length > 0 ? extra : undefined, CLAUDE_CODE_COMMAND_ENV_OPTIONS);
}

/** One plugin a CLI has installed for the User (its user scope). */
export interface InstalledPlugin {
  pluginId: string;
  enabled: boolean;
  /** Where its marketplace comes from, when the CLI says and another
   *  computer can reach it (a repository, a URL), and how it was added. */
  marketplaceSource?: string;
  marketplaceRef?: string;
  marketplaceSparsePaths?: string[];
  /** Its marketplace is a folder on this computer: no other one has it. */
  localOnly?: boolean;
}

/** One plugin a CLI offers from the marketplaces it knows. */
export interface AvailablePlugin {
  pluginId: string;
  name: string;
  description?: string;
  marketplaceName: string;
}

/** A CLI's answer to an install or a removal, in its own words, as Settings
 *  → Plugins gets it. `review`: Claude Code installs this plugin by running a
 *  command the marketplace declares, which a person must see before it runs
 *  (`--accept-command`). */
export type PluginCliOutcome = PluginChangeResult;

export interface PluginCliOptions {
  /** The environment members' CLIs get on this device (Settings → Environment
   *  included; a machine's member profile). */
  environment: () => Promise<NodeJS.ProcessEnv>;
  run?: (command: string, args: string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }) => Promise<CommandResult>;
  resolve?: (command: string, env: NodeJS.ProcessEnv) => Promise<string>;
}

/** A list read takes a second; an install fetches a repository. */
const LIST_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** Marketplaces a CLI brings or fills itself: nothing to copy to another computer. */
const CLAUDE_OWN_MARKETPLACES = new Set(["builtin", "synced", "skills-dir"]);

const EXECUTABLES: Record<PluginMirrorProviderKind, string> = { "claude-code": "claude", "codex-cli": "codex" };

/**
 * The CLIs' own plugin commands (`claude plugin …`, `codex plugin …`), run
 * with the environment members get: what they install is what a member here
 * loads, as if the User ran them in a terminal.
 */
export class PluginCli {
  private readonly run: NonNullable<PluginCliOptions["run"]>;
  private readonly resolve: NonNullable<PluginCliOptions["resolve"]>;

  constructor(private readonly options: PluginCliOptions) {
    this.run = options.run ?? ((command, args, runOptions) => runCommand(command, args, { ...runOptions, exactEnv: true }));
    this.resolve = options.resolve ?? resolveCommandPath;
  }

  /** The plugins the CLI has in its user scope. Throws when the CLI is not
   *  here or does not answer: the caller must not take that for "none". */
  async installed(provider: PluginMirrorProviderKind, signal?: AbortSignal): Promise<InstalledPlugin[]> {
    if (provider === "claude-code") {
      const [list, marketplaces, sparse] = await Promise.all([
        this.json(provider, ["plugin", "list", "--json"], LIST_TIMEOUT_MS, signal),
        this.json(provider, ["plugin", "marketplace", "list", "--json"], LIST_TIMEOUT_MS, signal),
        this.options.environment().then(claudeMarketplaceSparsePaths)
      ]);
      const sources = claudeMarketplaceSources(marketplaces, sparse);
      return records(Array.isArray(list) ? list : record(list)?.installed).flatMap((entry) => {
        const pluginId = text(entry.id);
        if (!isPluginId(pluginId) || entry.scope !== "user") return [];
        const marketplace = pluginId.slice(pluginId.indexOf("@") + 1);
        if (CLAUDE_OWN_MARKETPLACES.has(marketplace)) return [];
        const source = sources.get(marketplace);
        return [{ pluginId, enabled: entry.enabled !== false, ...source }];
      });
    }
    const plugins: InstalledPlugin[] = [];
    const gitOptions = await this.options.environment().then(codexMarketplaceGitOptions);
    for (const marketplace of await this.codexMarketplaces(signal)) {
      const list = record(await this.json(provider, ["plugin", "list", "--json", "-m", marketplace.name], LIST_TIMEOUT_MS, signal));
      for (const entry of records(list?.installed)) {
        const pluginId = text(entry.pluginId);
        if (!isPluginId(pluginId) || entry.installed === false) continue;
        const origin = codexSource(record(entry.marketplaceSource) ?? marketplace.source);
        const git = origin.marketplaceSource ? gitOptions.get(marketplace.name) : undefined;
        plugins.push({
          pluginId, enabled: entry.enabled !== false, ...origin,
          ...(git?.ref ? { marketplaceRef: git.ref } : {}),
          ...(git?.sparsePaths ? { marketplaceSparsePaths: git.sparsePaths } : {})
        });
      }
    }
    return plugins;
  }

  /** What the CLI offers to install from the marketplaces it knows. */
  async available(provider: PluginMirrorProviderKind, signal?: AbortSignal): Promise<AvailablePlugin[]> {
    if (provider === "claude-code") {
      const list = record(await this.json(provider, ["plugin", "list", "--available", "--json"], LIST_TIMEOUT_MS, signal));
      return records(list?.available).flatMap((entry) => availablePlugin(entry));
    }
    const plugins: AvailablePlugin[] = [];
    // One marketplace at a time: a list over all of them waits on the
    // remote catalog, which can take minutes.
    for (const marketplace of await this.codexMarketplaces(signal)) {
      const list = record(await this.json(provider, ["plugin", "list", "--available", "--json", "-m", marketplace.name], LIST_TIMEOUT_MS, signal).catch(() => undefined));
      plugins.push(...records(list?.available).filter((entry) => entry.installPolicy === undefined || entry.installPolicy === "AVAILABLE").flatMap((entry) => availablePlugin(entry)));
    }
    return plugins;
  }

  /** Installs (or enables) one plugin with the CLI's own command. */
  async install(provider: PluginMirrorProviderKind, plugin: MirroredPlugin, signal?: AbortSignal): Promise<PluginCliOutcome> {
    const name = plugin.pluginId.slice(0, plugin.pluginId.indexOf("@"));
    const marketplace = plugin.pluginId.slice(plugin.pluginId.indexOf("@") + 1);
    const sparse = plugin.marketplaceSparsePaths ?? [];
    if (provider === "claude-code") {
      // Claude Code's own source syntax carries the ref (`owner/repo#ref`).
      const source = plugin.marketplaceSource && plugin.marketplaceRef ? `${plugin.marketplaceSource}#${plugin.marketplaceRef}` : plugin.marketplaceSource;
      let args: string[];
      if (source && sparse.length > 0) {
        // `--marketplace` takes no folders: the marketplace is added first,
        // the way it was on the computer.
        const known = records(await this.json(provider, ["plugin", "marketplace", "list", "--json"], LIST_TIMEOUT_MS, signal).catch(() => []));
        if (!known.some((entry) => entry.name === marketplace)) {
          const added = await this.outcome(provider, ["plugin", "marketplace", "add", source, "--json", "--sparse", ...sparse], INSTALL_TIMEOUT_MS, signal);
          if (!added.ok) return added;
        }
        args = ["plugin", "install", plugin.pluginId];
      } else {
        args = source ? ["plugin", "install", name, "--marketplace", source] : ["plugin", "install", plugin.pluginId];
      }
      args.push("--scope", "user", "--json");
      if (plugin.acceptedCommandSha256) args.push("--accept-command", plugin.acceptedCommandSha256);
      // Claude Code switches on one it finds installed but off.
      return this.outcome(provider, args, INSTALL_TIMEOUT_MS, signal);
    }
    if (plugin.marketplaceSource && !(await this.codexMarketplaces(signal)).some((known) => known.name === marketplace)) {
      const added = await this.outcome(provider, [
        "plugin", "marketplace", "add", plugin.marketplaceSource,
        ...(plugin.marketplaceRef ? ["--ref", plugin.marketplaceRef] : []),
        ...sparse.flatMap((folder) => ["--sparse", folder])
      ], INSTALL_TIMEOUT_MS, signal);
      if (!added.ok) return added;
    }
    return this.outcome(provider, ["plugin", "add", plugin.pluginId, "--json"], INSTALL_TIMEOUT_MS, signal);
  }

  /** Removes one plugin with the CLI's own command; one that is not there is removed. */
  remove(provider: PluginMirrorProviderKind, pluginId: string, signal?: AbortSignal): Promise<PluginCliOutcome> {
    return provider === "claude-code"
      ? this.outcome(provider, ["plugin", "uninstall", pluginId, "--scope", "user", "--json"], INSTALL_TIMEOUT_MS, signal, ["not_installed"])
      : this.outcome(provider, ["plugin", "remove", pluginId, "--json"], INSTALL_TIMEOUT_MS, signal);
  }

  private async codexMarketplaces(signal?: AbortSignal): Promise<Array<{ name: string; source?: Record<string, unknown> }>> {
    const list = record(await this.json("codex-cli", ["plugin", "marketplace", "list", "--json"], LIST_TIMEOUT_MS, signal));
    return records(list?.marketplaces).flatMap((entry) => {
      const name = text(entry.name);
      return name && /^[A-Za-z0-9._-]{1,128}$/.test(name) ? [{ name, source: record(entry.marketplaceSource) }] : [];
    });
  }

  private async exec(provider: PluginMirrorProviderKind, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<CommandResult> {
    const env = await this.options.environment();
    const executable = await this.resolve(EXECUTABLES[provider], env);
    return this.run(executable, args, { env, timeoutMs, ...(signal ? { signal } : {}) });
  }

  private async json(provider: PluginMirrorProviderKind, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    let result: CommandResult;
    try {
      result = await this.exec(provider, args, timeoutMs, signal);
    } catch (error) {
      throw new Error(`${cliName(provider)} could not list its plugins: ${failureText(error)}`);
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new Error(`${cliName(provider)} answered \`${args.join(" ")}\` with something that is not JSON.`);
    }
  }

  /** Runs a change and reads the CLI's verdict: Claude Code's `--json` line
   *  (`outcome`, `failureCode`, `shownCommand`), Codex's exit code and its
   *  `Error:` line. `fine`: failure codes that mean it is already so. */
  private async outcome(provider: PluginMirrorProviderKind, args: string[], timeoutMs: number, signal?: AbortSignal, fine: string[] = []): Promise<PluginCliOutcome> {
    let result: CommandResult;
    try {
      result = await this.exec(provider, args, timeoutMs, signal);
    } catch (error) {
      if (!(error instanceof CommandError)) return { ok: false, message: failureText(error) };
      result = error.result;
    }
    const verdict = claudeVerdict(result.stdout);
    if (verdict) {
      if (verdict.outcome === "ok" || verdict.alreadyInGoalState === true || (typeof verdict.failureCode === "string" && fine.includes(verdict.failureCode))) return { ok: true };
      const shown = record(verdict.shownCommand);
      const command = text(shown?.command);
      const sha256 = text(shown?.sha256);
      return {
        ok: false,
        message: text(verdict.message) ?? `${cliName(provider)} did not ${args[1]} it.`,
        ...(command && sha256 && /^[a-f0-9]{64}$/.test(sha256) ? { review: { command, sha256 } } : {})
      };
    }
    if (result.exitCode === 0 && !result.timedOut) return { ok: true };
    return { ok: false, message: failureText(new CommandError("failed", result)) };
  }
}

function cliName(provider: PluginMirrorProviderKind): string {
  return provider === "claude-code" ? "Claude Code" : "Codex";
}

type MarketplaceOrigin = Pick<InstalledPlugin, "marketplaceSource" | "marketplaceRef" | "marketplaceSparsePaths" | "localOnly">;

function claudeMarketplaceSources(value: unknown, sparse: Map<string, string[]>): Map<string, MarketplaceOrigin> {
  const sources = new Map<string, MarketplaceOrigin>();
  for (const entry of records(value)) {
    const name = text(entry.name);
    if (!name) continue;
    const repo = text(entry.repo);
    const url = text(entry.url);
    const where = entry.source === "github" && repo ? repo : url && /^(https?|ssh|git):\/\/|^git@/.test(url) ? url : undefined;
    if (!where) {
      sources.set(name, { localOnly: true });
      continue;
    }
    const ref = text(entry.ref);
    const folders = sparse.get(name);
    sources.set(name, { marketplaceSource: where, ...(ref ? { marketplaceRef: ref } : {}), ...(folders ? { marketplaceSparsePaths: folders } : {}) });
  }
  return sources;
}

/** Marketplaces Codex fills itself in every install (its bundled ones and its
 *  runtime's): another computer's Codex has them under its own folders. */
const CODEX_OWN_MARKETPLACE_FOLDER = /[\\/](?:\.tmp[\\/]bundled-marketplaces|codex-runtimes)[\\/]/;

function codexSource(source: Record<string, unknown> | undefined): MarketplaceOrigin {
  if (!source) return {};
  const where = text(source.source);
  if (source.sourceType === "git" && where) return { marketplaceSource: where };
  if (where && CODEX_OWN_MARKETPLACE_FOLDER.test(where)) return {};
  return { localOnly: true };
}

function availablePlugin(entry: Record<string, unknown>): AvailablePlugin[] {
  const pluginId = text(entry.pluginId);
  const name = text(entry.name);
  const marketplaceName = text(entry.marketplaceName);
  if (!isPluginId(pluginId) || !name || !marketplaceName) return [];
  const description = text(entry.description);
  return [{ pluginId, name, marketplaceName, ...(description ? { description: description.slice(0, 300) } : {}) }];
}

function claudeVerdict(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split("\n").reverse()) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const parsed = record(JSON.parse(line));
      if (parsed && typeof parsed.outcome === "string") return parsed;
    } catch {
      // not the verdict line
    }
  }
  return undefined;
}

function failureText(error: unknown): string {
  if (error instanceof CommandError) {
    if (error.result.timedOut) return "it did not finish in time";
    const said = `${error.result.stderr}\n${error.result.stdout}`.split("\n").map((line) => line.trim())
      .filter((line) => line && !line.startsWith("{")).pop();
    return (said ?? error.message).replace(/^(Error|✘)\s*:?\s*/, "").slice(0, 400);
  }
  return error instanceof Error ? error.message : String(error);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap((item) => record(item) ? [item as Record<string, unknown>] : []) : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
