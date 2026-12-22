import { asRecord } from "./stableJson";
import type {
  ChatAgentMode,
  ChatAgentPermissions,
  ChatManageRolesParticipantsResolution,
  ChatParticipantRequestPermission,
  ChatProviderKind,
  ChatShellPermissionRule
} from "./types";

export const DEFAULT_CHAT_AGENT_MODE: ChatAgentMode = "default";
export const CHAT_SHELL_RULE_PATTERN_MAX_LENGTH = 160;
export const CHAT_PROVIDER_NATIVE_ALLOWED_TOOL_MAX_LENGTH = 240;

export const DEFAULT_CHAT_AGENT_PERMISSIONS: ChatAgentPermissions = {
  repoRead: true,
  workspaceWrite: false,
  webAccess: false,
  requestParticipants: "ask",
  requestCompaction: "ask",
  shell: {
    enabled: false,
    rules: []
  }
};

const UNSAFE_CHAT_SHELL_RULE_PATTERN = /[(),\r\n]/;

export function defaultChatAgentPermissions(): ChatAgentPermissions {
  return cloneChatAgentPermissions(DEFAULT_CHAT_AGENT_PERMISSIONS);
}

/** What an ordinary member starts with in a new chat: the generic member the
 *  app seeds for each CLI reads the chat's project when it has one (and is
 *  given nothing else); it asks for anything more. The main session starts
 *  the same way (docs/main-session.md). */
export function newChatMemberPermissions(hasProject: boolean): ChatAgentPermissions {
  return {
    ...defaultChatAgentPermissions(),
    repoRead: hasProject,
    workspaceWrite: false,
    webAccess: false,
    shell: { enabled: false, rules: [] }
  };
}

export function cloneChatAgentPermissions(permissions: ChatAgentPermissions): ChatAgentPermissions {
  const providerNative = cloneProviderNativePermissions(permissions.providerNative);
  const manageRolesParticipants = normalizeOptionalChatParticipantRequestPermission(permissions.manageRolesParticipants);
  return {
    repoRead: permissions.repoRead,
    workspaceWrite: permissions.workspaceWrite,
    webAccess: permissions.webAccess,
    requestParticipants: normalizeChatParticipantRequestPermission(permissions.requestParticipants),
    requestCompaction: normalizeChatParticipantRequestPermission(permissions.requestCompaction),
    ...(manageRolesParticipants ? { manageRolesParticipants } : {}),
    ...(permissions.scheduleWithoutAsking === true ? { scheduleWithoutAsking: true as const } : {}),
    shell: {
      enabled: permissions.shell.enabled,
      rules: normalizeChatShellPermissionRules(permissions.shell.rules)
    },
    ...(providerNative ? { providerNative } : {}),
    ...(permissions.cliApprovals === true ? { cliApprovals: true as const } : {}),
    // Codex's Plan mode lives only in the CLI's own mode.
    ...(permissions.cliApprovals === true && permissions.codexPlanMode === true ? { codexPlanMode: true as const } : {})
  };
}

export function normalizeChatAgentMode(value: unknown): ChatAgentMode {
  return value === "plan" || value === "auto" || value === "default" || value === "full-access" ? value : DEFAULT_CHAT_AGENT_MODE;
}

/** The mode a member really runs in on its CLI. Every chat CLI has the
 *  never-asking mode (Codex's Full Access, Claude Code's Bypass permissions,
 *  Grok's Always-approve, Antigravity's Skip permissions); a kind not known
 *  here runs Auto for it. */
export function chatAgentModeForKind(kind: ChatProviderKind | undefined, mode: ChatAgentMode | undefined): ChatAgentMode {
  const normalized = normalizeChatAgentMode(mode);
  const neverAsks = kind === "codex-cli" || kind === "claude-code" || kind === "grok-cli" || kind === "gemini-cli";
  return normalized === "full-access" && !neverAsks ? "auto" : normalized;
}

/** The mode a member runs in with its rights: Claude Code's Bypass
 *  permissions only in its CLI's own mode (the User's menu, after Claude
 *  Code's warning); with the classic controls it runs Auto, as Codex's Full
 *  Access runs as Approve for me there. */
export function chatAgentModeAsRun(kind: ChatProviderKind | undefined, mode: ChatAgentMode | undefined, permissions: ChatAgentPermissions | undefined): ChatAgentMode {
  const normalized = chatAgentModeForKind(kind, mode);
  return normalized === "full-access" && kind === "claude-code" && normalizeChatAgentPermissions(permissions).cliApprovals !== true ? "auto" : normalized;
}

/** A mode a member or a machine names (a tool's input, a member it adds or
 *  changes): never Codex's Full Access, which only the User chooses (her
 *  menus); Auto at most. */
export function chatAgentModeFromAgent(value: unknown): ChatAgentMode {
  const mode = normalizeChatAgentMode(value);
  return mode === "full-access" ? "auto" : mode;
}

/** Rights as a member names them for another member (a tool's input, an
 *  addition it asks for), and a saved member's: never leave to manage
 *  scheduled tasks without a card, which only the User's switch gives
 *  (managesScheduledTasksItself) and no card or editor of hers shows. */
export function chatAgentPermissionsFromAgent(value: unknown): ChatAgentPermissions {
  const { scheduleWithoutAsking: _hers, ...rest } = normalizeChatAgentPermissions(value);
  return rest;
}

export function normalizeChatAgentPermissions(value: unknown): ChatAgentPermissions {
  const record = (asRecord(value) ?? {}) as Partial<ChatAgentPermissions>;
  const shell = (asRecord(record.shell) ?? {}) as Partial<ChatAgentPermissions["shell"]>;
  const providerNative = normalizeProviderNativePermissions(record.providerNative);
  const manageRolesParticipants = normalizeOptionalChatParticipantRequestPermission(record.manageRolesParticipants);
  return {
    repoRead: typeof record.repoRead === "boolean" ? record.repoRead : DEFAULT_CHAT_AGENT_PERMISSIONS.repoRead,
    workspaceWrite: typeof record.workspaceWrite === "boolean" ? record.workspaceWrite : DEFAULT_CHAT_AGENT_PERMISSIONS.workspaceWrite,
    webAccess: typeof record.webAccess === "boolean" ? record.webAccess : DEFAULT_CHAT_AGENT_PERMISSIONS.webAccess,
    requestParticipants: normalizeChatParticipantRequestPermission(record.requestParticipants),
    requestCompaction: normalizeChatParticipantRequestPermission(record.requestCompaction),
    ...(manageRolesParticipants ? { manageRolesParticipants } : {}),
    ...(record.scheduleWithoutAsking === true ? { scheduleWithoutAsking: true as const } : {}),
    shell: {
      enabled: typeof shell.enabled === "boolean" ? shell.enabled : DEFAULT_CHAT_AGENT_PERMISSIONS.shell.enabled,
      rules: normalizeChatShellPermissionRules(shell.rules)
    },
    ...(providerNative ? { providerNative } : {}),
    ...(record.cliApprovals === true ? { cliApprovals: true as const } : {}),
    // Codex's Plan mode lives only in the CLI's own mode.
    ...(record.cliApprovals === true && record.codexPlanMode === true ? { codexPlanMode: true as const } : {})
  };
}

export function effectiveChatAgentPermissions(mode: ChatAgentMode, permissions: ChatAgentPermissions): ChatAgentPermissions {
  const normalized = normalizeChatAgentPermissions(permissions);
  if (mode !== "plan") {
    return normalized;
  }
  // Plan changes nothing: a scheduled task it wants waits for her card.
  const { providerNative: _providerNative, scheduleWithoutAsking: _schedule, ...readOnlyPermissions } = normalized;
  return {
    ...readOnlyPermissions,
    workspaceWrite: false,
    shell: {
      ...readOnlyPermissions.shell,
      enabled: false
    }
  };
}

/**
 * Whether an agent creates, changes, switches on or off and deletes scheduled
 * tasks without a card (the User, 2026-12-01: one rule for every change)
 * while the User's switch (Settings → General → Manage scheduled tasks
 * without asking) is on:
 * in every chat, old and new, the main session and members alike, only in a
 * mode that runs commands without asking her (the User, 2026-11-30: «Только
 * если в auto, approve for me и тп»): Auto, Claude Code's Auto, Codex's
 * Approve for me and Full Access, Grok's Auto-review and Always-approve,
 * Antigravity's Auto mode. A task runs code with her permissions, so every
 * mode that asks before a command (Manual, Accept edits, Ask for approval,
 * Default, Normal), Plan (Codex's too), Read Only, and one with commands it
 * may not run (a deny rule the task would get around) asks on a card.
 */
export function managesScheduledTasksItself(mode: ChatAgentMode, permissions: ChatAgentPermissions): boolean {
  return runsCommandsWithoutAsking(mode, permissions);
}

/** Whether what a member has the app run (a scheduled task, a dev server of
 *  the project) runs without a card: the modes and rights above. */
export function runsCommandsWithoutAsking(mode: ChatAgentMode, permissions: ChatAgentPermissions): boolean {
  const given = normalizeChatAgentPermissions(permissions);
  if (mode !== "auto" && mode !== "full-access") return false;
  if (given.codexPlanMode) return false;
  return !given.shell.rules.some((rule) => rule.action === "deny");
}

/**
 * Whether a member saves a new variable into Settings → Environment
 * (app_environment_save) without a card while the User's switch (Settings →
 * General → Save environment variables without asking) is on (the User,
 * 2026-12-02): the same modes as scheduled tasks (managesScheduledTasksItself),
 * which run commands without asking her; every other mode asks on a card.
 * Replacing a variable, a deleted one and a name that changes how programs
 * start or which account they use ask whatever the mode.
 */
export function savesEnvironmentVariablesItself(mode: ChatAgentMode, permissions: ChatAgentPermissions): boolean {
  return managesScheduledTasksItself(mode, permissions);
}

export function effectiveChatAgentPermissionsForProvider(
  _providerKind: ChatProviderKind | undefined,
  mode: ChatAgentMode,
  permissions: ChatAgentPermissions
): ChatAgentPermissions {
  const given = normalizeChatAgentPermissions(permissions);
  // Codex's Plan mode changes nothing either (effectiveChatAgentPermissions).
  const { scheduleWithoutAsking: _schedule, ...planned } = given;
  const normalized = given.codexPlanMode ? planned : given;
  if (mode !== "auto" && mode !== "full-access") {
    return effectiveChatAgentPermissions(mode, normalized);
  }
  // Auto-review enables command execution for both providers. Codex runs commands in
  // its workspace-write sandbox; Claude runs under native `--permission-mode auto`,
  // whose classifier decides each command — so Bash must stay available to the
  // session tool surface.
  // Stored app rules remain part of the saved configuration but are not forwarded as
  // hard provider policy in Auto; the provider's native classifier owns each decision.
  // Codex's Full Access gives the same rights without any review: its
  // danger-full-access sandbox, never asking.
  const shell = {
    ...normalized.shell,
    enabled: true
  };
  return {
    ...normalized,
    repoRead: true,
    workspaceWrite: true,
    webAccess: true,
    shell
  };
}

export function chatAgentPermissionsEqual(left: ChatAgentPermissions | undefined, right: ChatAgentPermissions | undefined): boolean {
  return JSON.stringify(normalizeChatAgentPermissions(left)) === JSON.stringify(normalizeChatAgentPermissions(right));
}

export function normalizeChatParticipantRequestPermission(value: unknown): ChatParticipantRequestPermission {
  return normalizeOptionalChatParticipantRequestPermission(value) ?? DEFAULT_CHAT_AGENT_PERMISSIONS.requestParticipants;
}

export function normalizeOptionalChatParticipantRequestPermission(value: unknown): ChatParticipantRequestPermission | undefined {
  return value === "allow" || value === "deny" || value === "ask" ? value : undefined;
}

export function normalizeChatRoleManagementPermission(value: unknown): ChatParticipantRequestPermission {
  return normalizeOptionalChatParticipantRequestPermission(value) ?? "deny";
}

export function chatParticipantRequestPermissionRank(value: ChatParticipantRequestPermission): number {
  if (value === "allow") {
    return 2;
  }
  if (value === "ask") {
    return 1;
  }
  return 0;
}

export function chatParticipantRequestPermissionExceeds(
  left: ChatParticipantRequestPermission,
  right: ChatParticipantRequestPermission
): boolean {
  return chatParticipantRequestPermissionRank(left) > chatParticipantRequestPermissionRank(right);
}

export function resolveChatManageRolesParticipantsPermission(
  roleDefaultValue: unknown,
  participantExplicitValue: unknown
): ChatManageRolesParticipantsResolution {
  const roleDefault = normalizeChatRoleManagementPermission(roleDefaultValue);
  const participantExplicit = normalizeOptionalChatParticipantRequestPermission(participantExplicitValue);
  const effective = participantExplicit ?? roleDefault;
  return {
    roleDefault,
    ...(participantExplicit ? { participantExplicit } : {}),
    effective,
    exceedsRoleDefault: chatParticipantRequestPermissionExceeds(effective, roleDefault)
  };
}

const CHAT_AGENT_MODE_RANK: Record<ChatAgentMode, number> = { plan: 0, default: 1, auto: 2, "full-access": 3 };

/** A member's mode never above its ceiling's: plan < default < auto <
 *  full-access. */
export function clampChatAgentMode(requested: ChatAgentMode | undefined, ceiling: ChatAgentMode | undefined): ChatAgentMode {
  const wanted = normalizeChatAgentMode(requested);
  const limit = normalizeChatAgentMode(ceiling);
  return CHAT_AGENT_MODE_RANK[wanted] <= CHAT_AGENT_MODE_RANK[limit] ? wanted : limit;
}

function lowerChatParticipantRequestPermission(
  left: ChatParticipantRequestPermission,
  right: ChatParticipantRequestPermission
): ChatParticipantRequestPermission {
  return chatParticipantRequestPermissionRank(left) <= chatParticipantRequestPermissionRank(right) ? left : right;
}

function shellRuleKey(rule: ChatShellPermissionRule): string {
  return `${rule.action}\0${rule.match}\0${rule.pattern}`;
}

/**
 * The rights a member gets when another member makes it (the main session
 * delegating, docs/main-session.md): what was asked for, never more than the
 * ceiling has. Pass as the ceiling what the parent really has: its effective
 * permissions for its mode (effectiveChatAgentPermissionsForProvider), with
 * `manageRolesParticipants` set to its resolved right to manage members.
 *
 * - repo, edits and web: only when both have them;
 * - shell: on only when the ceiling's is; a rule that lets a command run
 *   (allow or ask) only when the ceiling has the same rule; every deny rule
 *   of either is kept;
 * - Claude Code native tools: only those the ceiling has;
 * - member requests and compaction requests: deny < ask < allow, never above
 *   the ceiling's;
 * - scheduled tasks without a card: only when both have it;
 * - managing members: "deny" unless asked for explicitly, and never above
 *   the ceiling's (a member does not create members unless its task says so).
 *
 * The User's server holds a machine's additions to the same rule
 * (chatAgentPermissionsWithin, hub/hubMachineScope.ts).
 */
export function clampChatAgentPermissions(
  requested: ChatAgentPermissions,
  ceiling: ChatAgentPermissions
): ChatAgentPermissions {
  const wanted = normalizeChatAgentPermissions(requested);
  const limit = normalizeChatAgentPermissions(ceiling);
  const limitRules = new Set(limit.shell.rules.map(shellRuleKey));
  const rules = normalizeChatShellPermissionRules([
    ...wanted.shell.rules.filter((rule) => rule.action === "deny" || limitRules.has(shellRuleKey(rule))),
    ...limit.shell.rules.filter((rule) => rule.action === "deny")
  ]);
  const limitTools = new Set(limit.providerNative?.["claude-code"]?.allowedTools ?? []);
  const allowedTools = (wanted.providerNative?.["claude-code"]?.allowedTools ?? []).filter((tool) => limitTools.has(tool));
  const explicitManage = normalizeOptionalChatParticipantRequestPermission(requested?.manageRolesParticipants);
  const manageRolesParticipants = explicitManage
    ? lowerChatParticipantRequestPermission(explicitManage, normalizeChatRoleManagementPermission(limit.manageRolesParticipants))
    : "deny";
  return {
    repoRead: wanted.repoRead && limit.repoRead,
    workspaceWrite: wanted.workspaceWrite && limit.workspaceWrite,
    webAccess: wanted.webAccess && limit.webAccess,
    requestParticipants: lowerChatParticipantRequestPermission(wanted.requestParticipants, limit.requestParticipants),
    requestCompaction: lowerChatParticipantRequestPermission(
      normalizeChatParticipantRequestPermission(wanted.requestCompaction),
      normalizeChatParticipantRequestPermission(limit.requestCompaction)
    ),
    manageRolesParticipants,
    ...(wanted.scheduleWithoutAsking && limit.scheduleWithoutAsking ? { scheduleWithoutAsking: true as const } : {}),
    shell: {
      enabled: wanted.shell.enabled && limit.shell.enabled,
      rules
    },
    ...(allowedTools.length > 0 ? { providerNative: { "claude-code": { allowedTools } } } : {}),
    // Asking the User before what is not granted is a right of its own: only
    // when the ceiling may ask too.
    ...(wanted.cliApprovals && limit.cliApprovals ? { cliApprovals: true as const } : {}),
    // Codex's Plan mode only holds it back: kept with its own mode.
    ...(wanted.codexPlanMode && wanted.cliApprovals && limit.cliApprovals ? { codexPlanMode: true as const } : {})
  };
}

/**
 * A member's mode and rights held to a ceiling's (clampChatAgentMode and
 * clampChatAgentPermissions), for the CLI it runs on. The ceiling never
 * turns a restricting mode into a broader one: Antigravity in its own mode
 * (`cliApprovals`, agy's `--mode`) is held back by that mode, while without
 * it the app's mapping skips every agy confirmation once edits are granted
 * or in Auto (geminiExec.ts geminiPermissionArgs). So when the ceiling takes
 * its own mode away, or it would skip every confirmation (edits, commands,
 * web) under a ceiling without all three, it runs the most restrictive way
 * instead: Default with no edits (agy's `--sandbox`, read-only).
 * Claude Code and Codex without their own mode refuse what is not granted
 * instead of asking, which is already narrower.
 */
export function clampChatAgentAccess(
  kind: ChatProviderKind | undefined,
  requested: { agentMode?: ChatAgentMode; permissions: ChatAgentPermissions },
  ceiling: { agentMode?: ChatAgentMode; permissions: ChatAgentPermissions }
): { agentMode: ChatAgentMode; permissions: ChatAgentPermissions } {
  // Full Access (Claude's Bypass permissions, Grok's Always-approve, agy's
  // Skip permissions) only under a Full Access ceiling.
  const agentMode = chatAgentModeForKind(kind, clampChatAgentMode(requested.agentMode, ceiling.agentMode));
  const permissions = clampChatAgentPermissions(requested.permissions, ceiling.permissions);
  if (kind !== "gemini-cli") {
    return { agentMode, permissions };
  }
  const ownModeTaken = normalizeChatAgentPermissions(requested.permissions).cliApprovals === true && !permissions.cliApprovals;
  // Without its own mode, agy with edits or in Auto skips every
  // confirmation: edits, commands and web alike. That is within a ceiling
  // only when the ceiling has all three.
  const limit = normalizeChatAgentPermissions(ceiling.permissions);
  const skipsAll = !permissions.cliApprovals && (agentMode === "auto" || permissions.workspaceWrite);
  const ceilingSkipsAll = limit.workspaceWrite && limit.shell.enabled && limit.webAccess;
  if (!ownModeTaken && !(skipsAll && !ceilingSkipsAll)) {
    return { agentMode, permissions };
  }
  return {
    agentMode: agentMode === "plan" ? "plan" : "default",
    permissions: { ...permissions, workspaceWrite: false }
  };
}

/**
 * Whether a member's permissions give it nothing beyond `ceiling` (managing
 * members aside: it depends on the member's role, so callers check it with
 * resolveChatManageRolesParticipantsPermission). What clampChatAgentPermissions
 * returns is always within its ceiling.
 */
export function chatAgentPermissionsWithin(actual: ChatAgentPermissions, ceiling: ChatAgentPermissions): boolean {
  const member = normalizeChatAgentPermissions(actual);
  const limit = normalizeChatAgentPermissions(ceiling);
  if ((member.repoRead && !limit.repoRead) || (member.workspaceWrite && !limit.workspaceWrite) || (member.webAccess && !limit.webAccess)) {
    return false;
  }
  if (member.shell.enabled && !limit.shell.enabled) {
    return false;
  }
  if (member.cliApprovals && !limit.cliApprovals) {
    return false;
  }
  if (member.scheduleWithoutAsking && !limit.scheduleWithoutAsking) {
    return false;
  }
  const limitRules = new Set(limit.shell.rules.map(shellRuleKey));
  if (member.shell.rules.some((rule) => rule.action !== "deny" && !limitRules.has(shellRuleKey(rule)))) {
    return false;
  }
  // A command the ceiling may not run stays forbidden: a member with a shell
  // keeps every deny rule of the ceiling (clampChatAgentPermissions carries
  // them), dropping one is a broader right.
  const memberRules = new Set(member.shell.rules.map(shellRuleKey));
  if (member.shell.enabled && limit.shell.rules.some((rule) => rule.action === "deny" && !memberRules.has(shellRuleKey(rule)))) {
    return false;
  }
  const limitTools = new Set(limit.providerNative?.["claude-code"]?.allowedTools ?? []);
  if ((member.providerNative?.["claude-code"]?.allowedTools ?? []).some((tool) => !limitTools.has(tool))) {
    return false;
  }
  return chatParticipantRequestPermissionRank(member.requestParticipants) <= chatParticipantRequestPermissionRank(limit.requestParticipants) &&
    chatParticipantRequestPermissionRank(normalizeChatParticipantRequestPermission(member.requestCompaction)) <=
      chatParticipantRequestPermissionRank(normalizeChatParticipantRequestPermission(limit.requestCompaction));
}

/** Whether a member's mode is not above `ceiling`'s. */
export function chatAgentModeWithin(actual: ChatAgentMode | undefined, ceiling: ChatAgentMode | undefined): boolean {
  return CHAT_AGENT_MODE_RANK[normalizeChatAgentMode(actual)] <= CHAT_AGENT_MODE_RANK[normalizeChatAgentMode(ceiling)];
}

export function isChatShellPermissionPatternSafe(pattern: string): boolean {
  return pattern.trim().length > 0 && !UNSAFE_CHAT_SHELL_RULE_PATTERN.test(pattern);
}

export function normalizeChatShellPermissionRules(value: unknown): ChatShellPermissionRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: ChatShellPermissionRule[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const candidate = item as Partial<ChatShellPermissionRule>;
    const action = candidate.action === "ask" || candidate.action === "deny" || candidate.action === "allow"
      ? candidate.action
      : undefined;
    const match = candidate.match === "prefix" || candidate.match === "exact" ? candidate.match : undefined;
    const pattern = typeof candidate.pattern === "string"
      ? candidate.pattern.trim().slice(0, CHAT_SHELL_RULE_PATTERN_MAX_LENGTH)
      : "";
    if (!action || !match || !isChatShellPermissionPatternSafe(pattern)) {
      continue;
    }
    const key = `${action}\0${match}\0${pattern}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rules.push({
      action,
      match,
      pattern
    });
  }
  return rules;
}

function cloneProviderNativePermissions(
  providerNative: ChatAgentPermissions["providerNative"] | undefined
): ChatAgentPermissions["providerNative"] | undefined {
  const allowedTools = normalizeProviderNativeAllowedTools(providerNative?.["claude-code"]?.allowedTools);
  return allowedTools.length > 0
    ? { "claude-code": { allowedTools } }
    : undefined;
}

function normalizeProviderNativePermissions(value: unknown): ChatAgentPermissions["providerNative"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Partial<NonNullable<ChatAgentPermissions["providerNative"]>>;
  const claudeCode = record["claude-code"];
  if (!claudeCode || typeof claudeCode !== "object" || Array.isArray(claudeCode)) {
    return undefined;
  }
  const allowedTools = normalizeProviderNativeAllowedTools((claudeCode as { allowedTools?: unknown }).allowedTools);
  return allowedTools.length > 0
    ? { "claude-code": { allowedTools } }
    : undefined;
}

export function normalizeProviderNativeAllowedTools(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const allowedTools: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const token = item.trim();
    if (!token || token.length > CHAT_PROVIDER_NATIVE_ALLOWED_TOOL_MAX_LENGTH || seen.has(token)) {
      continue;
    }
    seen.add(token);
    allowedTools.push(token);
  }
  return allowedTools;
}
