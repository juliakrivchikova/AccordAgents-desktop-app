import { chatAgentModeAsRun, chatAgentModeForKind, normalizeChatAgentMode, normalizeChatAgentPermissions } from "./agentPermissions";
import { isChatProviderKind } from "./chatProviders";
import type { ChatAgentMode, ChatAgentPermissions, ChatProviderKind } from "./types";
import { compareVersions } from "./machineInstall";
import { type AppText, appSentence } from "./i18n/appText";

/**
 * A member's permission mode in its CLI's own terms, as the sessions view's
 * composer lists it on the desktop and the phone (the User, 2026-11-21: "the
 * modes themselves, they don't match"). Each table is the set the CLI offers
 * by default, in its own order, named and described in the vendor's own
 * words (verified in the CLIs on 2026-11-22, docs/main-session.md):
 *
 * - Claude Code 2.1.330 (`--permission-mode`; Shift+Tab cycles Manual,
 *   Accept edits, Plan and, where the account has it, Auto; Bypass needs
 *   `--allow-dangerously-skip-permissions` and Don't Ask is not in the
 *   cycle): names and descriptions as the Claude desktop app's Code sessions
 *   list them. Bypass permissions, as there, starts the process anew in it
 *   (`--permission-mode bypassPermissions`, same session): Claude Code 2.1.329
 *   refuses `set_permission_mode` to it in a process not started so
 *   (`bypass_not_launched`), and a process started so lets Plan run
 *   without asking, so leaving it starts the process anew too.
 * - Codex 0.155.1 (its `/permissions` picker): Ask for approval, Approve for
 *   me (auto-review), Full Access, with the picker's descriptions; rechecked
 *   in Codex 0.171.0's own strings (2026-11-22), whose Approve for me line
 *   lost its full stop. Read Only
 *   is still one of its presets but not in the picker: it shows only while a
 *   member is in it. Plan mode is Codex's collaboration mode (`/plan`,
 *   Shift+Tab), on top of any of these, not one of them.
 * - Antigravity 1.5.14 (`agy --mode`, its Default being `agentMode: ""`;
 *   Shift+Tab cycles Default, Accept-edits mode, Auto mode, Plan mode): the
 *   descriptions of its `/config` → Agent Mode. Skip permissions is agy's
 *   launch flag `--dangerously-skip-permissions`, not in its cycle, described
 *   in its `--help` words (agy 1.5.22): the process starts anew with it. Its
 *   Auto mode still asks before every MCP tool without an "Always allow"
 *   rule, and over ACP agy offers no "Always allow" (docs/parity-requirements.md).
 *   The app runs `agy acp` (agy
 *   1.5.21), whose prompts reach the User as approval cards; a member on a
 *   Gemini API key still runs `agy --print`, which cannot ask, so what a mode
 *   would ask about is refused there (docs/parity-requirements.md, known
 *   divergences); the menu says so.
 *
 * Each mode runs the CLI in that mode (`cliApprovals`, the app's mode and the
 * file-edit right): cliAgents.ts (claudePermissionMode, claudeToolConfig,
 * codexAppServerApprovalPolicy, codexAppServerSandbox, codexCollaborationMode)
 * and geminiExec.ts (geminiModeArgs) carry the mapping out.
 */
export interface ChatAccessOption {
  /** The CLI's own name for the mode (what the phone's New chat sends;
   *  members store the mode and rights it amounts to). */
  id: string;
  label: AppText;
  /** The vendor's own description; none where it gives none. */
  detail?: AppText;
  agentMode: ChatAgentMode;
  /** For the ordinary mode: whether it edits files without asking. */
  workspaceWrite?: boolean;
  /** Not offered: shown only while it is the member's mode (Codex's Read
   *  Only). */
  hidden?: boolean;
}

/** A CLI's modes as its own menu shows them. */
export interface ChatAccessModeSet {
  /** The menu's title in the vendor's words. */
  title: AppText;
  options: ChatAccessOption[];
  /** A stated divergence, said under the list (Antigravity cannot ask). */
  note?: AppText;
  /** Codex's Plan mode: a toggle of its own, beside the permissions, named
   *  as Codex names it ("Plan mode (shift+tab to cycle)"). */
  plan?: { label: AppText };
}

const CLAUDE_ACCESS: ChatAccessModeSet = {
  title: "Permission mode",
  options: [
    { id: "manual", label: "Manual", detail: "Always ask before making changes", agentMode: "default", workspaceWrite: false },
    { id: "acceptEdits", label: "Accept edits", detail: "Automatically accept all file edits", agentMode: "default", workspaceWrite: true },
    { id: "plan", label: "Plan", detail: "Create a plan before making changes", agentMode: "plan" },
    { id: "auto", label: "Auto", detail: "Claude handles permission decisions", agentMode: "auto" },
    { id: "bypassPermissions", label: "Bypass permissions", detail: "Accepts all permissions", agentMode: "full-access" }
  ]
};

const CODEX_ACCESS: ChatAccessModeSet = {
  title: "Permissions",
  options: [
    {
      id: "workspace-write",
      label: "Ask for approval",
      detail: "Codex can read and edit files in the current workspace, and run commands. Approval is required to access the internet or edit other files.",
      agentMode: "default",
      workspaceWrite: true
    },
    { id: "auto-review", label: "Approve for me", detail: "Only ask for actions detected as potentially unsafe", agentMode: "auto" },
    {
      id: "full-access",
      label: "Full Access",
      detail: "Codex can edit files outside this workspace and access the internet without asking for approval. Exercise caution when using.",
      agentMode: "full-access"
    },
    {
      id: "read-only",
      label: "Read Only",
      detail: "Codex can read files in the current workspace. Approval is required to edit files or access the internet.",
      agentMode: "default",
      workspaceWrite: false,
      hidden: true
    }
  ],
  plan: { label: "Plan mode" }
};

const ANTIGRAVITY_ACCESS: ChatAccessModeSet = {
  title: "Agent Mode",
  options: [
    { id: "default", label: "Default", detail: "Standard behavior.", agentMode: "default", workspaceWrite: false },
    { id: "accept-edits", label: "Accept-edits mode", detail: "Auto-approve file edits, prompt for commands.", agentMode: "default", workspaceWrite: true },
    { id: "auto", label: "Auto mode", detail: "Auto-approve edits and safe commands, prompt on irreversible actions.", agentMode: "auto" },
    { id: "plan", label: "Plan mode", detail: "Research and plan without making changes.", agentMode: "plan" },
    { id: "skip-permissions", label: "Skip permissions", detail: "Auto-approve all tool permission requests without prompting.", agentMode: "full-access" }
  ],
  note: "On a Gemini API key Antigravity cannot ask for approval here, so what a mode would prompt for is refused."
};

/** Grok Build 1.0.92: the modes its Shift+Tab cycles in its terminal, in
 *  that order ("Normal / Plan / Auto-review / Always-approve"), described in
 *  its own guide's words (its `/always-approve` and `/auto-review` commands
 *  and its permission modes table). Grok has `acceptEdits` and `dontAsk`
 *  too, by flag or config only; its cycle does not offer them. A mode is a
 *  launch flag of `grok agent` (grokLaunch.ts), and what it asks about comes
 *  as an approval card. */
const GROK_ACCESS: ChatAccessModeSet = {
  title: "Permission mode",
  options: [
    { id: "default", label: "Normal", detail: "Only read-only tools and read-only shell commands run without asking", agentMode: "default", workspaceWrite: false },
    { id: "plan", label: "Plan", detail: "Designs an implementation approach and writes it to the plan file", agentMode: "plan" },
    { id: "auto-review", label: "Auto-review", detail: "A classifier approves safe tools (dangerous ones may still prompt)", agentMode: "auto" },
    { id: "always-approve", label: "Always-approve", detail: "Skip all permission prompts", agentMode: "full-access" }
  ]
};

/**
 * What Codex asks before it switches to Full Access, in its own words: its
 * `/permissions` picker, Codex 0.155.1 in a terminal (2026-11-22), shows
 * this in place of the list, and only "Yes, continue anyway" switches;
 * "Cancel" (or Esc) goes back without it. Starting in Full Access from her
 * own config asks nothing, as Codex does not.
 */
export const FULL_ACCESS_CONFIRMATION: ChatAccessConfirmation = {
  title: "Enable full access?",
  body: "When Codex runs with full access, it can edit any file on your computer and run commands with network, without your approval. Exercise caution when enabling full access. This significantly increases the risk of data loss, leaks, or unexpected behavior.",
  confirm: { label: "Yes, continue anyway", detail: "Apply full access for this session" },
  cancel: { label: "Cancel", detail: "Go back without enabling full access" }
};

/** A CLI's question before its never-asking mode, in its own words. */
export interface ChatAccessConfirmation {
  title: AppText;
  body: AppText;
  confirm: { label: AppText; detail?: AppText };
  cancel: { label: AppText; detail?: AppText };
  /** The CLI lists going back first and its cursor starts there. */
  cancelFirst?: boolean;
}

/** Claude Code's warning before Bypass Permissions mode (2.1.329's
 *  BypassPermissionsModeDialog): its title and text, "Yes, I accept", and
 *  going back listed first with the cursor on it. Its "No, exit" quits the
 *  CLI; here it goes back to the list, so it reads "No". */
export const CLAUDE_BYPASS_CONFIRMATION: ChatAccessConfirmation = {
  title: "WARNING: Claude Code running in Bypass Permissions mode",
  body: "In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially dangerous commands. This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged. By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.",
  confirm: { label: "Yes, I accept" },
  cancel: { label: "No" },
  cancelFirst: true
};

/** Whether choosing this mode asks first, in place of the list: Codex's Full
 *  Access and Claude Code's Bypass permissions, each in its CLI's words
 *  (accessConfirmation), and Grok's Always-approve with Codex's. Antigravity's
 *  Skip permissions asks nothing: agy takes `--dangerously-skip-permissions`
 *  without a question. */
export function confirmsBeforeChoosing(kind: ChatProviderKind, option: Pick<ChatAccessOption, "agentMode">): boolean {
  return option.agentMode === "full-access" && kind !== "gemini-cli";
}

/** The question asked before a CLI's never-asking mode (confirmsBeforeChoosing). */
export function accessConfirmation(kind: ChatProviderKind): ChatAccessConfirmation {
  return kind === "claude-code" ? CLAUDE_BYPASS_CONFIRMATION : FULL_ACCESS_CONFIRMATION;
}

/** The CLIs whose never-asking mode came after the CLIs' own modes
 *  (`cliModesSupported`): Claude Code's Bypass permissions and Antigravity's
 *  Skip permissions. A machine's program runs it as the menus set it only
 *  when its hello lists the CLI (`neverAskingModes`); one from before runs
 *  it as Auto. Codex's Full Access came with `cliModesSupported`; Grok's
 *  Always-approve is left as it was. */
const LATER_NEVER_ASKING_KINDS: ReadonlySet<ChatProviderKind> = new Set(["claude-code", "gemini-cli"]);

/** The first release whose program ran agy's Skip permissions
 *  (`--dangerously-skip-permissions`) before hellos listed `neverAskingModes`. */
const AGY_SKIP_PERMISSIONS_SINCE = "1.11.18-beta.2";

/** The CLIs whose never-asking mode a machine's program runs, by its hello:
 *  those it lists; a program from before the list (1.11.18-beta.2) already
 *  ran agy's Skip permissions; none for an older one; undefined while it has
 *  never greeted (not known: nothing is refused for it). */
export function neverAskingModesFromHello(hello: { neverAskingModes?: readonly unknown[]; appVersion?: string } | undefined): ChatProviderKind[] | undefined {
  if (!hello) return undefined;
  if (Array.isArray(hello.neverAskingModes)) return hello.neverAskingModes.filter(isChatProviderKind);
  return typeof hello.appVersion === "string" && compareVersions(hello.appVersion, AGY_SKIP_PERMISSIONS_SINCE) >= 0 ? ["gemini-cli"] : [];
}

/** Why a member cannot be given its CLI's never-asking mode (Codex's Full
 *  Access, Claude Code's Bypass permissions, Antigravity's Skip permissions)
 *  or Codex's Plan mode where it runs: a machine whose program is from before
 *  they existed (its last hello says nothing of them) would run Full Access
 *  as Ask for approval, drop Plan mode, and run the later ones as Auto. None
 *  on this computer or where they run. A member waiting for its Cloud run
 *  machine is judged by the machine on the AWS instance it names
 *  (`homeMachineId` here); with none yet, this computer sets one up with its
 *  own program. */
export function machineModesUnavailableReason(
  member: { kind: ChatProviderKind; homeMachineId?: string },
  machine: { name?: string; lastHello?: { cliModesSupported?: boolean; neverAskingModes?: readonly unknown[]; appVersion?: string } } | undefined
): AppText | undefined {
  if (!member.homeMachineId) return undefined;
  const runs = member.kind === "codex-cli"
    ? machine?.lastHello?.cliModesSupported === true
    : !LATER_NEVER_ASKING_KINDS.has(member.kind) || (neverAskingModesFromHello(machine?.lastHello) ?? []).includes(member.kind);
  return runs ? undefined : appSentence(`${machine?.name ?? "Its machine"} runs an older program: Settings → Machines → Upgrade runtime.`);
}

/** Whether a member's new permission mode reaches it while its turn runs
 *  where it runs: on this computer, or on a machine whose program sets it in
 *  the member's live process (its last hello's `liveModeChangeSupported`).
 *  A member on a machine whose program is from before (or one not heard
 *  from, or a Cloud run member whose machine is not known here) would take
 *  it only at its next turn, in a new process: its menu waits for the turn. */
export function liveModeChangeReaches(
  member: { homeMachineId?: string; cloudRun?: unknown },
  machine: { lastHello?: { liveModeChangeSupported?: boolean } } | undefined
): boolean {
  if (!member.homeMachineId && !member.cloudRun) return true;
  return machine?.lastHello?.liveModeChangeSupported === true;
}

/** Whether a machine's program runs the CLIs' own modes as the menus set
 *  them (its last hello's `cliModesSupported`): "unknown" before it ever
 *  greeted this computer (a machine's program comes only from this
 *  computer, which set it up with its own). A turn is refused only on an
 *  "outdated" one (cliModesTurnRefusal); the menus offer Full Access and
 *  Plan mode only on a "supported" one (codexModesUnavailableReason), so a
 *  machine still to greet is offered neither but runs a member already in
 *  one. */
export type CliModesMachineSupport = "supported" | "outdated" | "unknown";

export function cliModesSupportFromHello(hello: { cliModesSupported?: boolean } | undefined): CliModesMachineSupport {
  if (!hello) return "unknown";
  return hello.cliModesSupported === true ? "supported" : "outdated";
}

/** The mode, as its controls name it, that a machine program from before
 *  the CLIs' own modes would run otherwise than they say: Codex's Full
 *  Access (its `agentMode` reads as Default there: Ask for approval or Read
 *  Only) and Codex's Plan mode (dropped: it would run Default, editing).
 *  None when such a program runs the member as its controls say. Pass the
 *  member as it runs now (memberAsItRunsNow): one held to its main session's
 *  mode is judged by that. Claude Code's Bypass permissions and agy's Skip
 *  permissions came later: laterNeverAskingMode. */
export function modeNeedingCliModes(member: { kind: ChatProviderKind; agentMode?: ChatAgentMode; permissions?: ChatAgentPermissions }): string | undefined {
  if (member.kind !== "codex-cli") return undefined;
  if (normalizeChatAgentMode(member.agentMode) === "full-access") {
    return selectedChatAccessOption(member.kind, member.agentMode, member.permissions)?.label ?? "Full Access";
  }
  return codexPlanModeOn(member.kind, member.agentMode, member.permissions) ? chatAccessModeSet("codex-cli").plan?.label ?? "Plan mode" : undefined;
}

/**
 * Why a member's turn is not asked of its machine: its stored mode is one
 * that machine's program would run wider or narrower than the member's
 * controls say (modeNeedingCliModes). Refused, as Fork to new chat, Restart
 * and compaction refuse an older program, never run as something else; the
 * line says what to do. None when the machine runs it, or has never greeted
 * this computer (it was set up with this computer's program).
 */
export function cliModesTurnRefusal(
  member: { kind: ChatProviderKind; agentMode?: ChatAgentMode; permissions?: ChatAgentPermissions },
  machine: {
    name?: string;
    support: CliModesMachineSupport;
    /** The CLIs whose never-asking mode its program runs
     *  (neverAskingModesFromHello); undefined when not known. */
    neverAsking?: readonly ChatProviderKind[];
  }
): string | undefined {
  const later = laterNeverAskingMode(member);
  const mode = later && machine.neverAsking && !machine.neverAsking.includes(member.kind)
    ? later
    : machine.support === "outdated" ? modeNeedingCliModes(member) : undefined;
  return mode
    ? `${machine.name ?? "Its machine"} runs an older program that cannot run ${mode}: Settings → Machines → Upgrade runtime, or choose another mode.`
    : undefined;
}

/** A member's never-asking mode, as its controls name it, when it is one a
 *  machine's program runs only once its hello lists the CLI
 *  (LATER_NEVER_ASKING_KINDS): Claude Code's Bypass permissions, agy's Skip
 *  permissions. */
function laterNeverAskingMode(member: { kind: ChatProviderKind; agentMode?: ChatAgentMode; permissions?: ChatAgentPermissions }): string | undefined {
  if (!LATER_NEVER_ASKING_KINDS.has(member.kind) || chatAgentModeAsRun(member.kind, member.agentMode, member.permissions) !== "full-access") return undefined;
  return selectedChatAccessOption(member.kind, member.agentMode, member.permissions)?.label
    ?? chatAccessModeSet(member.kind).options.find((option) => option.agentMode === "full-access")?.label;
}

/** Ids the app stored before a mode was renamed, and the mode they are now
 *  (Claude Code 2.1.330 calls its Default mode Manual). Codex's Plan mode,
 *  once listed among its permissions, is its own toggle now: its old id is
 *  Read Only with Plan mode on (applyChatAccessOptionById). */
const RENAMED_ACCESS_IDS: Partial<Record<ChatProviderKind, Record<string, string>>> = {
  "claude-code": { default: "manual" }
};

export function chatAccessModeSet(kind: ChatProviderKind): ChatAccessModeSet {
  return kind === "claude-code" ? CLAUDE_ACCESS : kind === "codex-cli" ? CODEX_ACCESS : kind === "grok-cli" ? GROK_ACCESS : ANTIGRAVITY_ACCESS;
}

/** The modes a CLI offers (its hidden ones left out). */
export function chatAccessOptions(kind: ChatProviderKind): ChatAccessOption[] {
  return chatAccessModeSet(kind).options.filter((option) => !option.hidden);
}

/** The modes its menu lists for a member: the offered ones, and a hidden one
 *  while it is the member's own. */
export function chatAccessMenuOptions(kind: ChatProviderKind, selected: ChatAccessOption | undefined): ChatAccessOption[] {
  return chatAccessModeSet(kind).options.filter((option) => !option.hidden || option.id === selected?.id);
}

/** A stored or sent mode id as the CLI names it now. */
export function currentChatAccessId(kind: ChatProviderKind, id: string | undefined): string | undefined {
  return id ? RENAMED_ACCESS_IDS[kind]?.[id] ?? id : undefined;
}

/** The mode a new main session starts in when what its CLI starts in with
 *  the User's config could not be read: Claude Code's Manual (its built-in
 *  Auto is known only from reading her settings, claudeStartAccess: one
 *  that names Manual or turns Auto off must not start wider unread), Codex's
 *  Ask for approval (the preset its picker marks current for a folder it
 *  trusts) and agy's Default. A new main session starts in the one her own
 *  config starts the CLI in (startChatAccessOption); this one only when that
 *  cannot be read. */
export function defaultChatAccessOption(kind: ChatProviderKind): ChatAccessOption {
  const options = chatAccessOptions(kind);
  // Grok's terminal starts in Auto-review (its guide: "A new TUI session
  // starts in auto-review mode"); `grok agent` itself starts in ask.
  const id = kind === "codex-cli" ? "workspace-write" : kind === "claude-code" ? "manual" : kind === "grok-cli" ? "auto-review" : "default";
  return options.find((option) => option.id === id) ?? options[0]!;
}

/** The mode a new main session starts in: the one the User's own config
 *  starts its CLI in on the device that runs it (`access`, CliStartDefaults,
 *  src/shared/cliStartDefaults.ts) when the composer offers it, else the
 *  CLI's built-in default. */
export function startChatAccessOption(kind: ChatProviderKind, access: string | undefined): ChatAccessOption {
  const id = currentChatAccessId(kind, access);
  // A mode the menu lists only while it is the mode (Codex's Read Only) is
  // one her config can start the CLI in too: the menu then lists it.
  return chatAccessModeSet(kind).options.find((option) => option.id === id) ?? defaultChatAccessOption(kind);
}

/** Whether Codex's Plan mode is on for a member in its own mode (a member
 *  stored with Codex's Plan as its mode, from before Plan was a toggle,
 *  counts). */
export function codexPlanModeOn(kind: ChatProviderKind, agentMode: ChatAgentMode | undefined, permissions: ChatAgentPermissions | undefined): boolean {
  if (kind !== "codex-cli") return false;
  const normalized = normalizeChatAgentPermissions(permissions);
  return normalized.cliApprovals === true && (normalized.codexPlanMode === true || normalizeChatAgentMode(agentMode) === "plan");
}

/** The mode a member's settings amount to; none when they are not one of
 *  its CLI's modes (rights set in the classic view's controls). A Codex
 *  member stored in Plan from before is Read Only (its Plan mode on). */
export function selectedChatAccessOption(
  kind: ChatProviderKind,
  agentMode: ChatAgentMode | undefined,
  permissions: ChatAgentPermissions | undefined
): ChatAccessOption | undefined {
  const normalized = normalizeChatAgentPermissions(permissions);
  if (!normalized.cliApprovals) {
    return undefined;
  }
  const options = chatAccessModeSet(kind).options;
  const mode = chatAgentModeForKind(kind, agentMode);
  if (kind === "codex-cli" && mode === "plan") {
    return options.find((option) => option.id === "read-only");
  }
  if (mode !== "default") {
    return options.find((option) => option.agentMode === mode);
  }
  return options.find((option) => option.agentMode === "default" && option.workspaceWrite === normalized.workspaceWrite);
}

/** Short display label for a member's effective access mode in its CLI's own
 *  vocabulary (via `inCliOwnMode`, with "(Plan)" when Codex Plan mode is on). */
export function memberAccessModeLabel(
  kind: ChatProviderKind,
  agentMode: ChatAgentMode | undefined,
  permissions: ChatAgentPermissions | undefined
): AppText | undefined {
  const own = inCliOwnMode(kind, agentMode, permissions);
  const option =
    selectedChatAccessOption(kind, own.agentMode, own.permissions) ??
    (own.agentMode === "default" ? chatAccessModeSet(kind).options.find((candidate) => candidate.agentMode === "default") : undefined);
  if (!option) return undefined;
  return codexPlanModeOn(kind, own.agentMode, own.permissions) ? appSentence(`${option.label} (Plan)`) : option.label;
}

/** Rights set from the classic controls (Read Files, Edit Files, Run Shell,
 *  Access Web): the classic meaning wins, so the member leaves its CLI's own
 *  mode (`cliApprovals`, and Codex's Plan mode with it) and what is off is
 *  refused, never asked about; the picker then shows "Custom". Antigravity's
 *  own mode is what holds it back (geminiExec.ts: without it, granted edits
 *  skip every agy confirmation), so leaving it never keeps its edits unless
 *  this very toggle turns them on: it runs read-only (`--sandbox`) instead. */
export function withClassicChatPermissions(
  permissions: ChatAgentPermissions | undefined,
  patch: Partial<ChatAgentPermissions>,
  kind?: ChatProviderKind
): ChatAgentPermissions {
  const current = normalizeChatAgentPermissions(permissions);
  const { cliApprovals: _ownMode, codexPlanMode: _plan, ...classic } = { ...current, ...patch };
  if (kind === "gemini-cli" && current.cliApprovals && patch.workspaceWrite !== true) {
    return { ...classic, workspaceWrite: false };
  }
  return classic;
}

/** The mode and rights a member gets with this option: its CLI's own mode
 *  (`cliApprovals`) and, for the ordinary mode, the file-edit right; every
 *  other right (reading, shell and its rules, web, asking and managing
 *  members) stays as it was, Codex's Plan mode too (it is its own toggle). */
export function applyChatAccessOption(
  option: ChatAccessOption,
  permissions: ChatAgentPermissions | undefined
): { agentMode: ChatAgentMode; permissions: ChatAgentPermissions } {
  const current: ChatAgentPermissions = { ...normalizeChatAgentPermissions(permissions), cliApprovals: true };
  if (option.agentMode !== "default" || option.workspaceWrite === undefined) {
    return { agentMode: option.agentMode, permissions: current };
  }
  return {
    agentMode: "default",
    permissions: { ...current, workspaceWrite: option.workspaceWrite }
  };
}

/** A Codex member's settings with its Plan mode on or off, in its own mode:
 *  a member stored in Plan from before keeps Read Only, now with the toggle. */
export function withCodexPlanMode(
  agentMode: ChatAgentMode | undefined,
  permissions: ChatAgentPermissions | undefined,
  on: boolean
): { agentMode: ChatAgentMode; permissions: ChatAgentPermissions } {
  const mode = normalizeChatAgentMode(agentMode);
  const { codexPlanMode: _plan, ...rest } = { ...normalizeChatAgentPermissions(permissions), cliApprovals: true as const };
  const base = mode === "plan" ? { ...rest, workspaceWrite: false } : rest;
  return {
    agentMode: mode === "plan" ? "default" : mode,
    permissions: on ? { ...base, codexPlanMode: true } : base
  };
}

/** A member's settings with its CLI's mode set by its id (an id from before
 *  a rename taken as the mode it is now); the mode the CLI starts in for an
 *  id it does not have. `plan`: Codex's Plan mode on (the phone's toggle); Codex's
 *  old "plan" id is Read Only with it on. */
export function applyChatAccessOptionById(
  kind: ChatProviderKind,
  id: string | undefined,
  permissions: ChatAgentPermissions | undefined,
  plan?: boolean,
  /** The mode the User's own config starts the CLI in where it runs (the
   *  fallback for an id it does not have): startChatAccessOption. */
  startAccess?: string
): { agentMode: ChatAgentMode; permissions: ChatAgentPermissions } {
  const legacyCodexPlan = kind === "codex-cli" && id === "plan";
  const wanted = legacyCodexPlan ? "read-only" : currentChatAccessId(kind, id);
  const option = chatAccessModeSet(kind).options.find((candidate) => candidate.id === wanted) ?? startChatAccessOption(kind, startAccess);
  const applied = applyChatAccessOption(option, permissions);
  if (kind !== "codex-cli") {
    const { codexPlanMode: _plan, ...rest } = applied.permissions;
    return { agentMode: applied.agentMode, permissions: rest };
  }
  return withCodexPlanMode(applied.agentMode, applied.permissions, plan === true || legacyCodexPlan);
}

/**
 * A member's settings in its CLI's own mode (the User, 2026-11-22: "нахера
 * там вообще этот кастом?" — the sessions view has only the CLIs' own modes):
 * unchanged when it is in one; else the mode it runs in now (its mode, and
 * for the ordinary mode its file-edit right: Claude Code's Manual or Accept
 * edits, Codex's Ask for approval or Read Only, Antigravity's Default or
 * Accept-edits mode), every other right kept as it was. Without its own mode
 * Codex runs a stored Full Access as Approve for me and a stored Plan as Read
 * Only with Plan mode off (codexRunAccess): those are the
 * modes it gets, never Full Access or Plan mode. Never wider: what it was not
 * granted its CLI now asks about instead of refusing it silently.
 */
export function inCliOwnMode(
  kind: ChatProviderKind,
  agentMode: ChatAgentMode | undefined,
  permissions: ChatAgentPermissions | undefined
): { agentMode: ChatAgentMode; permissions: ChatAgentPermissions } {
  const normalized = normalizeChatAgentPermissions(permissions);
  const mode = chatAgentModeForKind(kind, agentMode);
  if (normalized.cliApprovals) return { agentMode: mode, permissions: normalized };
  if (kind === "codex-cli" && mode === "plan") return applyChatAccessOptionById(kind, "read-only", normalized, false);
  // Codex's Full Access and Claude Code's Bypass permissions run only in
  // the CLI's own mode: without it they ran as Auto (codexRunAccess,
  // claudeCodePermissionMode).
  const ran = (kind === "codex-cli" || kind === "claude-code") && mode === "full-access" ? "auto" : mode;
  const option = selectedChatAccessOption(kind, ran, { ...normalized, cliApprovals: true });
  return applyChatAccessOptionById(kind, option?.id, normalized);
}

/** A chat's members in their CLI's own mode (inCliOwnMode), for a chat shown
 *  in the sessions view: undefined when every member already is in one. */
export function membersInCliOwnMode<T extends { kind: ChatProviderKind; agentMode?: ChatAgentMode; permissions?: ChatAgentPermissions }>(members: readonly T[]): T[] | undefined {
  let changed = false;
  const next = members.map((member) => {
    if (normalizeChatAgentPermissions(member.permissions).cliApprovals) return member;
    changed = true;
    return { ...member, ...inCliOwnMode(member.kind, member.agentMode, member.permissions) };
  });
  return changed ? next : undefined;
}
