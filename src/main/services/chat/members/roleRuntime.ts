import { createHash, randomUUID } from "node:crypto";
import { crossChatOfMessage } from "../../../../shared/crossChat";
import { paperNoticeOf } from "../../../../shared/paperNotices";
import { taskNoticeOfMessage } from "../../../../shared/tasks";
import type {
  ChatAgentMode, ChatAgentPermissions, ChatBehaviorRuleSnapshot, ChatMessage, ChatParticipant, ChatParticipantRequestPermission,
  ChatParticipantSession, ChatProviderKind, ChatRoleConfig, ChatRoleRuntime, Conversation, ParticipantConfig
} from "../../../../shared/types";
import { normalizeChatReasoningEffort } from "../../../../shared/reasoningEffort";
import {
  effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions,
  resolveChatManageRolesParticipantsPermission
} from "../../../../shared/agentPermissions";
import { chatAppToolCapabilitiesEqual, normalizeChatAppToolCapabilities } from "../../../../shared/appTools";
import { normalizeBehaviorRuleIds, normalizedModel, participantHostDefaultModel } from "./identity";
import type { ResolvedChatParticipantRole } from "../types";

/** 23: the session's instructions carry everything said once (how messages
 *  arrive, handle rules, Claude's execution model, access) and Claude Code
 *  gets them as its appended system prompt on every launch; a session made
 *  before is given them once in its next message. 24: a message's app notes
 *  and whatever someone other than User wrote stand in blocks carrying the
 *  message's nonce, and the instructions say only text outside them is
 *  User's (buildPromptParts). 25: User's preferences go into the shared
 *  memory as well as the CLI's own (MEMBER_MEMORY_INSTRUCTIONS). 26: a
 *  member starts an Accord with app_chat_start_accord when it has the tool
 *  (Settings → General → "Any agent can start an Accord"), else asks the main
 *  session (mainSessionMemberRules). 27: a note about one project is
 *  never global; another project's is filed under it with `project`, and
 *  a global note of the member's project is moved there; who
 *  merges or releases work updates the status notes of all it ships;
 *  knowledge goes to the repository, then this memory first (a CLI's own
 *  memory stays as the CLI keeps it);
 *  a session starts with every note its member sees
 *  (MEMBER_MEMORY_INSTRUCTIONS, memoryIndex). 28: the main session makes a
 *  busy member take a request now with `deliver: "now"` before writing into
 *  a Claude Code member's live session (claudeMemberSessionsInstructions). 29:
 *  the main session answers members' approval cards and stops members
 *  (app_chat_answer_approval, app_chat_stop_participant), and deliver now
 *  answers a waiting card No. 30: Antigravity over ACP (and Grok) is told
 *  that pictures come as images; only Antigravity in print mode gets them
 *  by attachment ID (messageDeliveryInstructions). 31: a request still
 *  waiting is withdrawn or delivered now with app_chat_change_request, never
 *  sent again. 32: Grok takes a request delivered now into its running turn
 *  too; a turn is cut for it only when its CLI cannot take it there, and a
 *  request answered in a turn that went on gets the reply the turn ends
 *  with. 33: where work stands goes on its task on the board, no status
 *  notes; how to ask User is said once; the legacy, roles and permission
 *  example lines and what Claude Code's CLI says itself are gone
 *  (staticChatInstructions, MEMBER_MEMORY_INSTRUCTIONS). Instructions given
 *  again no longer bring the list of notes again (the session has it). 34:
 *  the main session does User's work itself and brings in members only when
 *  she asks or agrees in that chat; how a chat works is agreed in that chat
 *  and kept with scope chat, her general preferences hold everywhere
 *  (DEFAULT_MAIN_SESSION_INSTRUCTIONS, MEMBER_MEMORY_INSTRUCTIONS). 35: the
 *  main session starts members the way Claude Desktop starts sessions (a
 *  task of its own; User asked, a card asks her, or it proposes; a fork for
 *  a task handed off mid-turn), and an agreement about how a chat works is a
 *  runbook with scope chat that takes priority there
 *  (DEFAULT_MAIN_SESSION_INSTRUCTIONS, MEMBER_MEMORY_INSTRUCTIONS). 36: what
 *  a member can use is what its CLI reported (activity `tools`) or what it
 *  says; the main session never states or briefs a limit it has not checked
 *  (DEFAULT_MAIN_SESSION_INSTRUCTIONS). 37: distinguish connected/ready MCP
 *  servers from failed/needs-auth entries in activity `tools`. 38: of what
 *  User says only a rule for the future is kept, never an instruction for
 *  the moment; a note is checked against the notes on its subject first,
 *  and in doubt is not written or stays in its chat
 *  (MEMBER_MEMORY_INSTRUCTIONS, DEFAULT_MAIN_SESSION_INSTRUCTIONS). 39: the
 *  list of notes goes with every launch's instructions, notes marked
 *  loadFullContent whole at its start; Antigravity and Grok take them at
 *  session/new (acp-session-instructions); "a review" is no longer among
 *  the board's examples of a task (MEMBER_MEMORY_INSTRUCTIONS,
 *  DEFAULT_MAIN_SESSION_INSTRUCTIONS). 40: a chat with a main session has
 *  no roles: its members are told what they do, not a role, and no role
 *  scope of memory; rules said twice in the main session's text and the
 *  chat's instructions are said once (sessionInstructions,
 *  memberMemoryInstructions, claudeMemberSessionsInstructions,
 *  DEFAULT_MAIN_SESSION_INSTRUCTIONS). 41: compressed
 *  MEMBER_MEMORY_INSTRUCTIONS (search as needed, no duplicating loaded
 *  CLAUDE.md/AGENTS.md, update/archive superseded notes) and separated
 *  board task rules into MEMBER_TASK_BOARD_INSTRUCTIONS. 42: an Accord's
 *  subject is User's question verbatim, with at most one line saying where
 *  the context is (DEFAULT_MAIN_SESSION_INSTRUCTIONS). 43: Codex members reach
 *  Chrome through node_repl, else offer Playwright (codexBrowserInstructions).
 *  44: a new member runs where the main session runs; another place, or its
 *  Manage members ask, goes through User's card (DEFAULT_MAIN_SESSION_INSTRUCTIONS).
 *  45: page elements User picked come in a PAGE block (messageDeliveryInstructions).
 *  46: an Accord's subject is its matter, never User's instruction; an agreed
 *  document is updated by revising it or by a new Accord whose document holds
 *  the whole text (DEFAULT_MAIN_SESSION_INSTRUCTIONS). 47: every message says
 *  when it was sent (messageDeliveryInstructions); a task that waits for an
 *  answer is blocked with its cards (app_tasks_block), the main session may
 *  answer members' cards, and a next step is offered on a proposal card
 *  (MEMBER_TASK_BOARD_INSTRUCTIONS, mainSessionMemberRules,
 *  DEFAULT_MAIN_SESSION_INSTRUCTIONS). 48: artifacts are called papers
 *  (DEFAULT_MAIN_SESSION_INSTRUCTIONS, a machine member's instructions). 49:
 *  what has to be agreed with User goes into a paper attached to its task
 *  (MEMBER_PAPER_INSTRUCTIONS). 50: how papers work is the papers skill, and
 *  User agrees to one by signing it (MEMBER_PAPER_INSTRUCTIONS). */
const CHAT_ROLE_RUNTIME_CONFIG_VERSION = 50;

export function memoryIndexKey(conversationId: string, participantId: string): string {
  return `${conversationId}\u0000${participantId}`;
}

export function manageRolesParticipantsPermissionForSession(session: ChatParticipantSession): ChatParticipantRequestPermission {
  return resolveChatManageRolesParticipantsPermission(
    session.roleParticipantDefaults?.manageRolesParticipants,
    session.participantPermissions?.manageRolesParticipants
  ).effective;
}

export function appMcpClientGenerationIdFor(
  conversation: Conversation,
  participant: ChatParticipant,
  session: ChatParticipantSession,
  appMcpToolInventoryKey: string
): string {
  return [
    conversation.id,
    participant.id,
    appMcpToolInventoryKey,
    session.appMcpClientGeneration ?? 0
  ].join(":");
}

export function roleRuntimeName(participant: ChatParticipant, session: ChatParticipantSession): string {
  const base = `accordagents-${participant.handle}-${session.roleConfigId}-${participant.id.slice(0, 8)}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return base || `accordagents-${participant.id.slice(0, 8)}`;
}

export function refreshExistingSessionForParticipant(
  existing: ChatParticipantSession,
  participant: ChatParticipant,
  role: ResolvedChatParticipantRole | undefined,
  runtimeConfigVersion: number
): ChatParticipantSession {
  const participantKind = existing.participantKind ?? participant.kind;
  return {
    ...existing,
    executionSessionId: existing.executionSessionId?.trim() || randomUUID(),
    roleConfigVersion: role?.version ?? existing.roleConfigVersion,
    roleAppToolCapabilities: role
      ? normalizeChatAppToolCapabilities(role.appToolCapabilities)
      : normalizeChatAppToolCapabilities(existing.roleAppToolCapabilities),
    roleParticipantDefaults: role?.participantDefaults ?? existing.roleParticipantDefaults,
    // A Claude Code or Codex session that fell back to instructions in its
    // messages tries its CLI's own mechanism again when the instructions
    // change shape (its messages no longer repeat them; the fallback marks
    // it again if the CLI still refuses).
    // An Antigravity or Grok session keeps the way it was told them; one not
    // made yet takes the way of now.
    roleRuntime: isKnownRoleRuntime(existing.roleRuntime) &&
      !(existing.roleRuntime === "prompt-fallback" && participantKind !== "gemini-cli" && participantKind !== "grok-cli" && existing.runtimeConfigVersion !== runtimeConfigVersion) &&
      !(existing.roleRuntime === "prompt-fallback" && (participantKind === "gemini-cli" || participantKind === "grok-cli") && !existing.sessionId?.trim())
      ? existing.roleRuntime
      : preferredRoleRuntimeForKind(participantKind),
    participantKind,
    participantModel: normalizedModel(participant.model) || undefined,
    participantReasoningEffort: normalizeChatReasoningEffort(participant.reasoningEffort, participantKind),
    participantBehaviorRules: role?.behaviorRules ?? existing.participantBehaviorRules ?? [],
    // Adopt the participant's current launch settings so a mode/permission change
    // takes effect on the next turn. We keep resuming the session (no reset): the
    // provider re-asserts the profile on resume — the Codex app-server resume params
    // and the one-shot `exec resume` both send sandbox/approval/web from these.
    participantAgentMode: normalizeChatAgentMode(participant.agentMode),
    participantPermissions: normalizeChatAgentPermissions(participant.permissions),
    runtimeConfigVersion,
    roleLabel: role?.label ?? existing.roleLabel,
    roleInstructions: role?.instructions ?? existing.roleInstructions,
    updatedAt: new Date().toISOString()
  };
}

export function roleSnapshotChanged(session: ChatParticipantSession, role: ResolvedChatParticipantRole): boolean {
  return (
    session.roleConfigVersion !== role.version ||
    session.roleLabel !== role.label ||
    session.roleInstructions !== role.instructions ||
    !chatAppToolCapabilitiesEqual(session.roleAppToolCapabilities, role.appToolCapabilities) ||
    JSON.stringify(session.roleParticipantDefaults ?? {}) !== JSON.stringify(role.participantDefaults ?? {}) ||
    !behaviorRuleSnapshotsEqual(session.participantBehaviorRules, role.behaviorRules)
  );
}

export function runtimeConfigVersionFor(_participant: ChatParticipant): number {
  return CHAT_ROLE_RUNTIME_CONFIG_VERSION;
}

export function preferredRoleRuntimeFor(participant: ChatParticipant): ChatRoleRuntime {
  return preferredRoleRuntimeForKind(participant.kind);
}

function preferredRoleRuntimeForKind(kind: ChatProviderKind): ChatRoleRuntime {
  if (kind === "claude-code") {
    return "claude-agent";
  }
  // Antigravity and Grok Build over ACP take them when their session is
  // made (acpSystemPrompt); one that takes none, and Antigravity in print
  // mode, gets them with its first message and is marked prompt-fallback.
  if (kind === "gemini-cli" || kind === "grok-cli") {
    return "acp-session-instructions";
  }
  return "codex-developer-instructions";
}

export function isKnownRoleRuntime(value: ChatRoleRuntime | undefined): value is ChatRoleRuntime {
  return value === "claude-agent" || value === "codex-developer-instructions" || value === "acp-session-instructions" || value === "prompt-fallback";
}

export function agentModeForSession(session: ChatParticipantSession, participant: ChatParticipant): ChatAgentMode {
  return normalizeChatAgentMode(session.participantAgentMode ?? participant.agentMode);
}

export function cliParticipantForSession(participant: ChatParticipant, session: ChatParticipantSession): ParticipantConfig {
  return {
    id: participant.id,
    kind: session.participantKind ?? participant.kind,
    label: `@${participant.handle}`,
    // A member on an added provider never inherits the CLI's default model:
    // that alias (e.g. "opus[1m]") only exists on the first-party side.
    model: normalizedModel(session.participantModel) || participantHostDefaultModel(participant),
    reasoningEffort: normalizeChatReasoningEffort(session.participantReasoningEffort, session.participantKind ?? participant.kind)
  };
}

export function runPathForParticipant(
  conversation: Conversation,
  participant: ChatParticipant,
  workspacePath: string,
  agentMode: ChatAgentMode,
  runPermissions: ChatAgentPermissions
): string {
  const permissions = effectiveChatAgentPermissionsForProvider(participant.kind, agentMode, runPermissions);
  return permissions.repoRead && conversation.repoPath ? conversation.repoPath : workspacePath;
}

export function warmAgentContextKey(
  conversation: Conversation,
  participant: ChatParticipant,
  session: ChatParticipantSession,
  runPath: string,
  workspacePath: string,
  runPermissions: ChatAgentPermissions,
  appMcpToolInventoryKey: string
): string {
  const participantKind = session.participantKind ?? participant.kind;
  // Scheduled tasks without a card is the app's own right: no process
  // starts anew for it.
  const { scheduleWithoutAsking: _appRight, ...permissions } = normalizeChatAgentPermissions(runPermissions);
  // In Claude Code's and Antigravity ACP's own modes, the process launches the
  // same across modes (Manual/Default vs Accept edits differ only in the
  // file-edit right) and switches modes live in the running process
  // (set_permission_mode / session/set_mode) instead of restarting it.
  const modeInProcess = (participantKind === "claude-code" || participantKind === "gemini-cli") && permissions.cliApprovals === true;
  const { workspaceWrite: _modeRight, ...permissionsBesideMode } = permissions;
  return JSON.stringify({
    conversationId: conversation.id,
    participantId: participant.id,
    participantKind,
    participantModel: normalizedModel(session.participantModel),
    participantReasoningEffort: normalizeChatReasoningEffort(session.participantReasoningEffort, participantKind),
    ...(modeInProcess ? {} : { participantAgentMode: agentModeForSession(session, participant) }),
    participantPermissions: modeInProcess ? permissionsBesideMode : permissions,
    roleConfigId: session.roleConfigId,
    roleConfigVersion: session.roleConfigVersion,
    roleInstructionsHash: shortHash(session.roleInstructions),
    roleAppToolCapabilities: normalizeChatAppToolCapabilities(session.roleAppToolCapabilities),
    roleParticipantDefaults: session.roleParticipantDefaults ?? {},
    // agy and Grok take the instructions at session/new, not at launch: a session whose first message carried them
    // (saved as the CLI takes it, mid-turn) is the same process's, so Send now still goes into its running turn.
    roleRuntime: participantKind === "gemini-cli" || participantKind === "grok-cli" ? "" : session.roleRuntime ?? "",
    participantBehaviorRules: (session.participantBehaviorRules ?? []).map((rule) => ({
      id: rule.id,
      version: rule.version
    })),
    runtimeConfigVersion: session.runtimeConfigVersion ?? 0,
    appMcpClientGeneration: session.appMcpClientGeneration ?? 0,
    appMcpToolInventoryKey,
    runPath,
    workspacePath
  });
}

export function behaviorRuleSnapshotsForParticipant(
  participant: ChatParticipant,
  rules: Array<{ id: string; label: string; instructions: string; version: number }>
): ChatBehaviorRuleSnapshot[] {
  const selectedIds = normalizeBehaviorRuleIds(participant.behaviorRuleIds);
  return selectedIds
    .map((id) => rules.find((rule) => rule.id === id))
    .filter((rule): rule is ChatBehaviorRuleSnapshot => Boolean(rule))
    .map((rule) => ({
      id: rule.id,
      label: rule.label,
      instructions: rule.instructions,
      version: rule.version
    }));
}

/** A member's instructions without the name and description they are kept
 *  under (their YAML front matter): in a chat with a main session they are
 *  not given as a role. */
export function instructionsWithoutFrontmatter(instructions: string): string {
  const match = /^---\n[\s\S]*?\n---\n+/.exec(instructions);
  return match ? instructions.slice(match[0].length) : instructions;
}

export function roleInstructionsWithBehaviorRules(roleInstructions: string, behaviorRules: ChatBehaviorRuleSnapshot[]): string {
  if (behaviorRules.length === 0) {
    return roleInstructions;
  }
  return [
    roleInstructions,
    "",
    "## Participant Behavior Rules",
    "",
    "Apply these reusable behavior rules in addition to the instructions above. If a behavior rule conflicts with the user's current explicit request or higher-priority system/developer instructions, follow the higher-priority instruction.",
    "",
    ...behaviorRules.flatMap((rule) => [
      `### ${rule.label}`,
      rule.instructions,
      ""
    ])
  ].join("\n").trimEnd();
}

function behaviorRuleSnapshotsEqual(left: ChatBehaviorRuleSnapshot[] | undefined, right: ChatBehaviorRuleSnapshot[] | undefined): boolean {
  return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
}

export function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function manageRolesParticipantsResolutionForRole(
  role: ChatRoleConfig | undefined,
  permissions: unknown
) {
  return resolveChatManageRolesParticipantsPermission(
    role?.participantDefaults?.manageRolesParticipants,
    normalizeChatAgentPermissions(permissions).manageRolesParticipants
  );
}

/** A Claude Code member takes the User's new messages while it works (see
 *  reserveParticipantTurn), wherever it runs. A native goal runs in a process
 *  of its own on the member's session, so it stays exclusive. */
export function participantTurnMode(participant: ChatParticipant, triggerMessage: ChatMessage, mainSessionId?: string): "exclusive" | "shared" {
  // A request asked with `deliver: "now"` goes into a Claude Code member's
  // live CLI as a message typed there mid-turn does (TurnQueue `live`).
  if (participant.kind === "claude-code" && deliversNow(triggerMessage, participant.id, mainSessionId)) {
    return "shared";
  }
  // A comment under its task goes into a Claude Code member's live CLI as a
  // message typed there mid-turn (TurnQueue `live`, never its send-now).
  if (participant.kind === "claude-code" && takesTaskNoticeMidTurn(participant, triggerMessage)) {
    return "shared";
  }
  // A scheduled task's post, and a message from another chat, go into a Claude
  // Code member's live CLI as her own message does (postJoinsRunningTurn).
  if (participant.kind === "claude-code" && isPostFromOutside(triggerMessage)) {
    return "shared";
  }
  // Only the User's own messages: a request from another member, a resume
  // after an approval or a continuation is not something the User types
  // into the CLI, and it still waits for the member's running turn.
  if (participant.kind !== "claude-code" || triggerMessage.role !== "user") {
    return "exclusive";
  }
  return triggerMessage.metadata?.nativeCommand?.name === "goal" ? "exclusive" : "shared";
}

/** A member request asked with `deliver: "now"` (app_chat_request_participants):
 *  the member takes it at once, even in the middle of a turn. */
export function deliversNow(triggerMessage: ChatMessage, participantId: string, mainSessionId?: string): boolean {
  const batch = triggerMessage.metadata?.participantRequest;
  // Only the chat's main session delivers now, checked again where the turn
  // runs (a copy from another device included): by who wrote the request,
  // which the User's server vouches for, not only by what it says.
  if (mainSessionId !== undefined && (batch?.requesterParticipantId !== mainSessionId ||
    triggerMessage.role !== "participant" || triggerMessage.participantId !== mainSessionId)) return false;
  // Only its first turn: a turn the same request starts later (an approval's
  // resume) comes after the reply it already has.
  return batch?.items.some((item) => item.targetParticipantId === participantId && item.deliver === "now" && !item.replyMessageId) === true;
}

/** How a busy member takes a message delivered now, or one the User sent
 *  now: it joins the running work and nothing is cut (the User, 2026-12-02:
 *  the same for every CLI). Claude Code takes it into its running turn (its
 *  queue hands it to the running step at the next tool result); Codex steers
 *  its running turn with it (`turn/steer`, the Codex app's Steer);
 *  Antigravity over ACP takes it into its running turn (a second
 *  `session/prompt`, as its alt+m / Send Now joins the current turn); Grok
 *  too (`_x.ai/interject`, as Send now in its agents window: "delivered at
 *  the next tool call"). When the CLI cannot take it there (it refuses, or
 *  the turn runs on a process with other settings), and always for a CLI
 *  that runs a process per turn (Antigravity on a Gemini API key, print
 *  mode), the turn is cut as Stop cuts it (what it wrote stays) and the
 *  member goes on with the message at once in the same session: Send now
 *  always takes effect (the User, 2026-12-02). */
export type DeliveryWay = "into-running-turn" | "interrupt-and-restart";

export function memberDeliveryWay(participant: Pick<ChatParticipant, "kind" | "hostId">): DeliveryWay {
  if (participant.kind === "claude-code" || participant.kind === "codex-cli" || participant.kind === "grok-cli") return "into-running-turn";
  // A member on an added provider (a Gemini API key) runs agy in print mode.
  if (participant.kind === "gemini-cli" && !participant.hostId) return "into-running-turn";
  return "interrupt-and-restart";
}

/** A scheduled task's post to a member at work goes into its running turn at
 *  once, as her Send now takes a message there (the User, 2026-12-14), and
 *  nothing is ever cut for it. Claude Code takes it into its live CLI as her
 *  own message (participantTurnMode `shared`), though its own scheduled
 *  prompts wait until it is free (an approved exception,
 *  `docs/parity-requirements.md`). Codex, Antigravity over ACP and Grok join
 *  their running turn with it (TurnQueue `joinNow`); one that does not take it
 *  there runs it after that turn, unless she presses Send now on it. A CLI
 *  that never can (Antigravity on a Gemini API key) keeps it waiting for the
 *  end of the turn, with Send now under it. A message from a member of
 *  another chat (app_chat_message_member) goes the same way (the User,
 *  2026-12-23). */
export function postJoinsRunningTurn(participant: Pick<ChatParticipant, "kind" | "hostId">, triggerMessage: ChatMessage): boolean {
  return isPostFromOutside(triggerMessage) && memberDeliveryWay(participant) === "into-running-turn";
}

/** Written into the chat from outside it, for the member it wakes: by a
 *  scheduled task, by a member of another chat (shared/crossChat.ts), or by
 *  the server as the User unlocked text it asked to change: it must know
 *  before it goes on with the paper (shared/paperNotices.ts). */
export function isPostFromOutside(message: ChatMessage): boolean {
  return message.role === "script" || crossChatOfMessage(message) !== undefined || paperNoticeOf(message) !== undefined;
}

/** A comment under a task the member works on or follows reaches it as the
 *  User's plain send does (the User, 2026-12-02): a busy member takes it
 *  after its running turn, where the User may press Send now on it, which
 *  takes it as it takes any message (RunCancel.sendNow): Codex's,
 *  Antigravity's and Grok's running turn is joined (`turn/steer`, a second
 *  `session/prompt`, `_x.ai/interject`); Antigravity's on a Gemini API key,
 *  which cannot take one, is cut. Claude
 *  Code is her conscious exception: its queue hands the comment to the
 *  running step at the next tool result, with no send-now and no card
 *  answered for it. A move notice wakes a member that is idle and waits for
 *  one at work. */
export function takesTaskNoticeMidTurn(participant: Pick<ChatParticipant, "id" | "kind">, triggerMessage: ChatMessage): boolean {
  const notice = taskNoticeOfMessage(triggerMessage);
  return notice?.kind === "comment" && notice.participantId === participant.id && participant.kind === "claude-code";
}
