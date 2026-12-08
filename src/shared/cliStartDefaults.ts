import { compareVersions } from "./machineInstall";
import { normalizeChatReasoningEffort } from "./reasoningEffort";
import type { ChatProviderKind, ChatReasoningEffort } from "./types";

/**
 * What a CLI starts a new session in with the User's own config, read on the
 * device that runs it (this computer, or a machine for the members that run
 * there): the mode, the model and the effort its terminal would start in
 * (the User, 2026-11-22: "a new session must start in the mode, model and
 * effort its CLI would start in with her config"). Read from the CLI itself
 * where it says (Codex's `config/read`, Claude Code's `initialize` and
 * `get_settings` answers), else from its settings file (agy's
 * `agentMode`); docs/main-session.md has the evidence.
 */
export interface CliStartDefaults {
  /** The mode by the CLI's own name (an id of chatAccessOptions); none when
   *  the config names one the CLI's own picker has no entry for, or it could
   *  not be read: the CLI's built-in default then. */
  access?: string;
  /** The model it runs when none is chosen, by the CLI's id. */
  model?: string;
  /** That model's name as the CLI lists it ("GPT-5.6-Luna"). */
  modelLabel?: string;
  /** The effort its config sets. */
  reasoningEffort?: ChatReasoningEffort;
}

export type CliStartDefaultsByKind = Partial<Record<ChatProviderKind, CliStartDefaults>>;

/** A model's name as a chip says it: its label without the id Codex repeats
 *  in brackets ("GPT-5.5 (gpt-5.5)" reads "GPT-5.5"); one rule for this
 *  computer's chips and what a machine says in its hello. */
export function modelNameWithoutId(label: string, id: string): string {
  const name = label.trim() || id;
  const repeated = ` (${id})`;
  return name.endsWith(repeated) && name.length > repeated.length ? name.slice(0, -repeated.length) : name;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** A config value as Codex says it in `config/read`: its text; `fallback`
 *  when it is not set (absent or null); none for anything else (an object,
 *  such as a granular approval policy). */
function codexSetting(value: unknown, fallback: string): string | undefined {
  if (value === undefined || value === null) return fallback;
  return text(value);
}

/**
 * The preset Codex 0.155.1's `/permissions` picker marks current for the
 * User's effective config (`config/read`), in a folder it trusts: its sandbox
 * (workspace-write when unset), approval policy (on-request when unset) and
 * reviewer (the User when unset; `guardian_subagent` is the old name of
 * `auto_review`). Any other combination is Codex's "Custom permissions",
 * which no preset is: it starts in the closest preset that runs nothing
 * without the User's yes that her config would not run without it, so a
 * session never starts wider than her config runs Codex (asking her is
 * never wider; a wider sandbox or Codex's own reviewer is):
 * - a read-only sandbox, whoever reviews its asks: Read Only;
 * - workspace-write, or Full Access's sandbox that asks, with `never`: Ask
 *   for approval (in the workspace sandbox, asking her for what `never`
 *   refuses); with `on-request` or `on-failure`: Approve for me under Codex's
 *   reviewer, else Ask for approval;
 * - `untrusted` (it asks before any command it does not trust, which Ask
 *   for approval would run), or a policy, sandbox or reviewer the app does
 *   not know: Read Only, Codex's narrowest preset.
 * None only when the config could not be read (the CLI's built-in default
 * then, docs/main-session.md).
 */
export function codexStartAccess(config: { sandbox_mode?: unknown; approval_policy?: unknown; approvals_reviewer?: unknown } | undefined): string | undefined {
  if (!config) return undefined;
  const sandbox = codexSetting(config.sandbox_mode, "workspace-write");
  const approval = codexSetting(config.approval_policy, "on-request");
  const reviewer = codexSetting(config.approvals_reviewer, "user");
  const autoReview = reviewer === "auto_review" || reviewer === "guardian_subagent";
  if (sandbox !== "workspace-write" && sandbox !== "danger-full-access") return "read-only";
  if (sandbox === "danger-full-access" && approval === "never") return "full-access";
  if (approval === "never") return "workspace-write";
  if (approval === "on-request" || approval === "on-failure") {
    if (autoReview) return "auto-review";
    // The User, or a reviewer Codex added later: Ask for approval names her,
    // the narrowest reviewer. One that is not text says nothing.
    return reviewer !== undefined ? "workspace-write" : "read-only";
  }
  return "read-only";
}

/** What Claude Code says of itself that decides the mode its terminal
 *  starts in: its `initialize` answer (`current_permission_mode`,
 *  `claude_code_version`, `account.subscriptionType`) and its `get_settings`
 *  answer's `effective` settings, read on the device that runs it. */
export interface ClaudeStartFacts {
  /** initialize's `current_permission_mode`: the mode this SDK session
   *  starts in (`permissions.defaultMode` in her settings; `default` when
   *  none names one, as `claude -p` and the Agent SDK start there). */
  permissionMode: unknown;
  /** get_settings's `effective` settings; undefined when it did not answer. */
  effectiveSettings?: unknown;
  /** initialize's `claude_code_version` ("2.1.337"). */
  version?: unknown;
  /** initialize's `account.subscriptionType` ("Claude Ultra"). */
  plan?: unknown;
  /** The platform it runs on: native Windows got the Auto default later. */
  platform?: string;
}

/** The version from which Claude Code's terminal starts in Auto by default
 *  on every plan, and the versions from which it does on Pro, Max, Ultra and
 *  Team plans (docs: code.claude.com/docs/en/permission-modes, "Which mode a
 *  session starts in"; on earlier versions the built-in default is Manual). */
const CLAUDE_AUTO_DEFAULT_SINCE = "2.1.283";
const CLAUDE_AUTO_DEFAULT_ON_PLANS_SINCE = "2.1.228";
const CLAUDE_AUTO_DEFAULT_ON_PLANS_SINCE_WINDOWS = "2.1.233";

/** Whether Claude Code's built-in default, in its terminal, is Auto: from
 *  2.1.283 on every plan; from 2.1.228 (2.1.233 on native Windows) on Pro,
 *  Max, Ultra and Team plans; Manual on earlier versions. */
function claudeBuiltInDefaultIsAuto(version: unknown, plan: unknown, platform: string | undefined): boolean {
  const installed = text(version);
  if (!installed || !/^\d+\.\d+\.\d+/.test(installed)) return false;
  if (compareVersions(installed, CLAUDE_AUTO_DEFAULT_SINCE) >= 0) return true;
  const since = platform === "win32" ? CLAUDE_AUTO_DEFAULT_ON_PLANS_SINCE_WINDOWS : CLAUDE_AUTO_DEFAULT_ON_PLANS_SINCE;
  // The plan by its first word, as Claude Code names it ("Claude Max 20x"
  // is Max; "Enterprise Team" is not Team).
  const tier = (text(plan) ?? "").toLowerCase().replace(/^claude\s+/, "").split(/[\s_-]+/)[0];
  return compareVersions(installed, since) >= 0 && (tier === "pro" || tier === "max" || tier === "ultra" || tier === "team");
}

/**
 * The mode Claude Code's terminal starts a new session in with the User's
 * settings, as its docs order it ("Which mode a session starts in"):
 * `permissions.defaultMode` in her settings, as Claude Code resolves it
 * (`current_permission_mode`); with none, its built-in default, which is
 * Auto in the terminal (claudeBuiltInDefaultIsAuto) and Manual where a
 * settings file sets `disableAutoMode` to "disable" (under `permissions` or
 * at the top level). `claude -p` and the
 * Agent SDK, which the app reads it through, start in Manual instead, so
 * their `default` alone does not say which. When Auto turns out not to be
 * available to the session (its model, the account, Anthropic turning it
 * off), Claude Code starts it in Manual: the member's mode follows the CLI
 * (ClaudeModes.followClaudeCliMode).
 *
 * Manual for its internal `default`. Bypass Permissions, Don't Ask and any
 * mode the composer has no entry for start in Manual, which asks the User
 * before anything her settings do not allow outright: nothing runs without
 * her yes that would not have run in that mode (Don't Ask refuses what
 * Manual asks about; Bypass Permissions asks nothing). Its settings not read
 * (an older Claude Code, no answer in time): what the SDK session starts in.
 * None when it said nothing.
 */
export function claudeStartAccess(facts: ClaudeStartFacts): string | undefined {
  const mode = text(facts.permissionMode);
  if (!mode) return undefined;
  const named = mode === "acceptEdits" || mode === "plan" || mode === "auto" ? mode : "manual";
  const settings = record(facts.effectiveSettings);
  if (!settings || mode !== "default") return named;
  const permissions = record(settings.permissions);
  if (text(permissions?.defaultMode)) return named;
  // Claude Code 2.1.337 takes the setting at the top level too.
  if (permissions?.disableAutoMode === "disable" || settings.disableAutoMode === "disable") return "manual";
  return claudeBuiltInDefaultIsAuto(facts.version, facts.plan, facts.platform) ? "auto" : "manual";
}

/** Added-provider vendors whose models Claude Code runs are not Claude
 *  models (GLM, Kimi, MiniMax, DeepSeek): its Auto runs only on Claude
 *  models, so it starts a session there in Manual whatever selected Auto
 *  (docs: "When the flag, a settings file, or the built-in default selects
 *  `auto` but auto mode isn't available to the session, Claude Code starts
 *  the session in Manual instead"). The Anthropic API and a custom endpoint
 *  may run Claude models: left as read. */
const NON_CLAUDE_MODEL_VENDORS: ReadonlySet<string> = new Set(["zai", "moonshot", "minimax", "deepseek"]);

/** The start mode read from a CLI's own list, for a main session on the
 *  provider it runs through: Claude Code on a vendor whose models have no
 *  Auto starts in Manual. */
export function startAccessOnProvider(provider: { kind: ChatProviderKind; hostVendor?: string } | undefined, access: string | undefined): string | undefined {
  return provider?.kind === "claude-code" && access === "auto" && provider.hostVendor && NON_CLAUDE_MODEL_VENDORS.has(provider.hostVendor)
    ? "manual"
    : access;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** The mode agy 1.5.14 starts in (`-p` runs too) as its settings.json
 *  `agentMode` saves it ("" is Default). With none saved agy starts in Auto
 *  "wherever Auto mode is available and in Default elsewhere" (its
 *  changelog), and Auto depends on the account as well as the platform
 *  (`--mode auto` "is not available for this account" on hers, 2026-11-21),
 *  which the app cannot read: none then, so the CLI's built-in Default,
 *  which every account runs. */
export function antigravityStartAccess(settings: { agentMode?: unknown } | undefined): string | undefined {
  const saved = settings?.agentMode;
  if (saved === undefined || saved === null) return undefined;
  if (saved === "") return "default";
  const mode = text(saved);
  return mode === "accept-edits" || mode === "auto" || mode === "plan" || mode === "default" ? mode : undefined;
}

/** antigravityStartAccess from agy's settings.json text (none: no file); a
 *  file that is not a plain JSON object says nothing. */
export function antigravityStartAccessFromText(settingsText: string | undefined): string | undefined {
  if (settingsText === undefined) return undefined;
  try {
    const parsed = JSON.parse(settingsText.replace(/^\uFEFF/, "")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? antigravityStartAccess(parsed as { agentMode?: unknown }) : undefined;
  } catch {
    return undefined;
  }
}

/** Start defaults as they travel (a machine's hello, the phone's offer):
 *  known fields only, of the right shape. */
export function normalizeCliStartDefaults(value: unknown, kind: ChatProviderKind): CliStartDefaults | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const access = text(record.access);
  const model = text(record.model);
  const modelLabel = text(record.modelLabel);
  const reasoningEffort = normalizeChatReasoningEffort(text(record.reasoningEffort) as ChatReasoningEffort | undefined, kind);
  const result: CliStartDefaults = {
    ...(access ? { access } : {}),
    ...(model ? { model } : {}),
    ...(modelLabel ? { modelLabel } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {})
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

const START_DEFAULT_KINDS: readonly ChatProviderKind[] = ["claude-code", "codex-cli", "gemini-cli", "grok-cli"];

/** normalizeCliStartDefaults for every CLI of a hello or an offer. */
export function normalizeCliStartDefaultsByKind(value: unknown): CliStartDefaultsByKind | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const result: CliStartDefaultsByKind = {};
  for (const kind of START_DEFAULT_KINDS) {
    const defaults = normalizeCliStartDefaults(record[kind], kind);
    if (defaults) result[kind] = defaults;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
