import type { CloudRunRemoteExecutionMode, RemoteParticipantSessionHandle } from "./cloudRuns";
import type { ChatProviderKind, CliProviderHostVendor, ProviderKind } from "./providers";
import type { ChatParticipantImportOrigin } from "./cliImport";
import type { ChatBehaviorRuleSnapshot, ChatRoleParticipantDefaults, ChatRoleRuntime } from "./roles";
import type { ChatSkillMention } from "./skills";
import type { SessionInsertKind, SessionInsertsMode } from "./sessionTransfer";

export type ChatAppToolCapability = "participants.manage" | "participants.request" | "compaction.request" | "permissions.request" | "scripts.request" | "participants.delegate" | "accord.start" | "participants.compact" | "participants.control" | "questions.ask" | "roles.manage" | "permissions.prompt" | "chat.title" | "connectors.sign-in" | "browser.use" | "papers.old-names";

export interface ChatStaleRunRecovery {
  runId?: string;
  at: string;
}

export type AgentContextUsageSource = Extract<ProviderKind, "codex-cli" | "claude-code" | "gemini-cli" | "grok-cli">;

export interface AgentContextUsage {
  usedTokens: number;
  contextWindowTokens: number;
  percentage: number;
  source: AgentContextUsageSource;
  updatedAt: string;
  model?: string;
  /** The window is the one the CLI itself reported for the model (not the
   *  app's map): reading the session log again keeps it for that model. */
  windowFromCli?: true;
}

/** What a member's CLI said its session can use, as the CLI itself reported
 *  it (Claude Code's `system/init`, Codex app-server's MCP server status).
 *  The app passes it on and adds nothing: whether a member can use a
 *  browser, a tool or a service is read here or asked of the member, never
 *  guessed; what it does not list proves nothing (the User, 2026-12-04: a
 *  main session told her a Codex member could not open a browser it had). */
export interface AgentToolSurface {
  source: AgentContextUsageSource;
  /** When this device last heard it. */
  updatedAt: string;
  /** The CLI's own tools by name, when it lists them (MCP tools are counted
   *  under their server); `toolCount` alone when the names did not fit. */
  tools?: string[];
  toolCount?: number;
  mcpServers: AgentMcpServerReport[];
  /** How many servers did not fit. */
  moreServers?: number;
}

export interface AgentMcpServerReport {
  name: string;
  /** Its state as the CLI said it (for example connected, failed,
   *  needs-auth, pending). */
  status?: string;
  /** How many tools the CLI listed for it, when it listed them. */
  toolCount?: number;
  /** The plugin that brought the server, when the CLI names it. */
  plugin?: string;
  /** The services one server stands for: Codex puts every app connected in
   *  ChatGPT behind its single `codex_apps`. */
  apps?: AgentMcpAppReport[];
}

export interface AgentMcpAppReport {
  name: string;
  toolCount?: number;
}

/** A member's mode. "full-access" never asks: Codex's Full Access preset
 *  (its danger-full-access sandbox), Claude Code's Bypass permissions,
 *  Grok's Always-approve, Antigravity's Skip permissions. */
export type ChatAgentMode = "default" | "plan" | "auto" | "full-access";

export type ChatReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export type ChatParticipantRequestPermission = "ask" | "allow" | "deny";

export type ChatShellPermissionAction = "allow" | "ask" | "deny";

export type ChatShellPermissionMatch = "exact" | "prefix";

export interface ChatShellPermissionRule {
  action: ChatShellPermissionAction;
  pattern: string;
  match: ChatShellPermissionMatch;
}

export interface ChatAgentPermissions {
  repoRead: boolean;
  workspaceWrite: boolean;
  webAccess: boolean;
  requestParticipants: ChatParticipantRequestPermission;
  requestCompaction?: ChatParticipantRequestPermission;
  manageRolesParticipants?: ChatParticipantRequestPermission;
  /**
   * Manages scheduled tasks (`app_scripts_request_change`: create, update,
   * enable, disable, delete) without a card: the app makes the change at
   * once. Only the User gives it (Settings → General → New chats), never a
   * member's or a machine's word. Absent: every change waits for her on a
   * card. A task that needs keys she has not entered always does.
   */
  scheduleWithoutAsking?: true;
  shell: {
    enabled: boolean;
    rules: ChatShellPermissionRule[];
  };
  providerNative?: {
    "claude-code"?: {
      allowedTools: string[];
    };
  };
  /**
   * The member's CLI runs in its own permission mode (the sessions view's
   * access picker, src/shared/chatAccessModes.ts): what the rights above do
   * not already allow, the CLI asks about as it does in its own terminal —
   * Claude Code, Codex, Grok and Antigravity through the app's approval
   * cards; Antigravity on a Gemini API key runs in print mode, which cannot
   * ask, so agy refuses it there. Without it (the classic controls), the app
   * refuses what is not granted.
   */
  cliApprovals?: true;
  /**
   * Codex's Plan mode (its collaboration mode, `/plan` or Shift+Tab in its
   * terminal) on top of its permissions preset; read only with
   * `cliApprovals`, and only for Codex: Claude Code's and Antigravity's Plan
   * is one of their permission modes (`agentMode: "plan"`).
   */
  codexPlanMode?: true;
}

export interface ChatParticipant {
  id: string;
  participantConfigId?: string;
  handle: string;
  roleConfigId: string;
  roleConfigVersion?: number;
  behaviorRuleIds?: string[];
  kind: ChatProviderKind;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  avatarId?: string;
  /** Added provider this member runs through (see CliProviderHost); absent =
   *  the built-in CLI with its own sign-in. */
  hostId?: string;
  /** Display snapshot of the provider's name and vendor, refreshed when the
   *  provider is edited; kept on the member so old chats still read correctly
   *  and the vendor's model defaults resolve without a settings lookup. */
  hostLabel?: string;
  hostVendor?: CliProviderHostVendor;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  remoteExecution?: CloudRunRemoteExecutionMode;
  /** Machine that hosts this participant's sessions (machines transport).
   *  Absent = this desktop unless a Cloud choice is awaiting preparation. */
  homeMachineId?: string;
  /** Cloud choice is saved before the machine is ready. */
  cloudRun?: import("../cloudRunPreparation").CloudRunSelection;
  /** The member's session, put on the User's server by the device it moved
   *  away from, for the device it runs on now to take before its next turn.
   *  Written only by the computer, like the other home fields. */
  sessionHandoff?: import("../memberSessionMove").ChatSessionHandoff;
  skipToolchainPreflight?: boolean;
  autoWatch?: boolean;
  /** In a chat with a main session, the member that added this one without
   *  a card (the main session delegating, or a member it made adding its
   *  own), or the main session for an Agents-list CLI an Accord the User
   *  started added (made as for a delegated task): its rights and mode never
   *  go above the main session's as they are at each turn
   *  (docs/main-session.md). Absent for members the User added or approved
   *  herself. Set once, when the member is added. */
  delegatedByParticipantId?: string;
  /** The short title the main session gave the task it made this member for
   *  (app_chat_delegate_task): its name in the sessions view
   *  (sessionsMemberTitle), kept with the member so it names it however much
   *  of the chat is loaded, on every device. Set once, when the member is
   *  added; a later task never renames it. */
  taskTitle?: string;
  /** The main session of a chat made by Fork to new chat (src/shared/
   *  forkToNewChat.ts): the member of another chat whose CLI session it
   *  starts from. Written once, by the computer, when the chat is made; the
   *  device the main session runs on copies that member's session (which it
   *  holds: a fork never crosses devices) at its first turn. */
  forkOrigin?: ChatParticipantForkOrigin;
  /** The main session of a chat imported from a CLI thread of the User's own
   *  (src/shared/types/cliImport.ts): that thread's CLI session, which its
   *  first turn resumes. Written once, by the computer, when the chat is
   *  made. */
  importOrigin?: ChatParticipantImportOrigin;
  /** Grows with each move of its session to another provider (Settings
   *  unchanged; docs/design/provider-switch): a switch asked for on an older
   *  one is refused, as the member is no longer what it was checked as. */
  providerGeneration?: number;
  /** The providers it ran on before its current one, oldest first, each up
   *  to the switch that left it: its earlier replies keep their provider. */
  providerHistory?: ChatParticipantProviderSpan[];
}

/** A provider a member ran on before a switch (ChatParticipant.providerHistory). */
export interface ChatParticipantProviderSpan {
  kind: ChatProviderKind;
  hostId?: string;
  hostLabel?: string;
  hostVendor?: CliProviderHostVendor;
  model?: string;
  /** When the switch that left it took effect (ISO). */
  until: string;
}

/** Where a forked main session comes from: a member of another chat. */
export interface ChatParticipantForkOrigin {
  conversationId: string;
  participantId: string;
  /** Its handle and its chat's title when it was forked, for the note the
   *  main session is given and the chat's lines about its copy. */
  handle: string;
  conversationTitle: string;
  kind: ChatProviderKind;
  /** What the User saw when she tapped Fork: the member's last reply that
   *  ended a turn of its CLI (lastMemberTurnEnd). The copy ends with that
   *  turn (the User, 2026-11-21: "When you tap Fork"). Absent when it had
   *  none. */
  seen?: ChatForkSeenReply;
  /** Fork from here at a turn before the member's newest: a copy that
   *  cannot end there is not made (it would hold what came after), and the
   *  main session starts clean instead, said in the chat. */
  exactCut?: true;
}

/** A member's reply that ended a turn, as Fork to new chat cuts the copy at
 *  it (forkSeenReplyOf): the same fields on the computer and the phone. */
export interface ChatForkSeenReply {
  messageId: string;
  /** Where its CLI session stood when that turn ended, as the device that
   *  ran it recorded (ChatMessageMetadata.sessionCut). */
  sessionCut?: ChatMessageSessionCut;
  /** When the reply finished, on the clock of the device that ran its turn
   *  (its turn's start plus workedMs): a reply from before sessionCut is
   *  matched to its session by time. */
  finishedAt?: string;
}

/** Where a member's CLI session stood when one of its turns ended. */
export interface ChatMessageSessionCut {
  sessionId: string;
  /** Claude Code: the uuid of the turn's last assistant message (what
   *  `--resume-session-at` takes); Codex: the turn's id (thread/fork
   *  `lastTurnId`). */
  at: string;
}

/** Where a fork's copy ends (a forked main session's first turn), as the
 *  device that holds the source session reads it (forkCutFor). */
export interface ChatSessionForkCut {
  /** The CLI's own point: the copy ends there. */
  at?: string;
  /** The session that point is in, when it is not the member's session now
   *  (its session changed after the reply): that one is copied, when it is
   *  still on this device. */
  sessionId?: string;
  /** The reply's finish on the clock of the device that ran it: the copy ends
   *  with the last turn that finished by then. */
  finishedBy?: string;
  /** Why no point can be named: the whole session is copied and the chat
   *  says so. */
  unknown?: string;
  /** ChatParticipantForkOrigin.exactCut: no copy rather than a whole one. */
  exact?: true;
}

export interface ChatSessionForkSource {
  participantId: string;
  sessionId: string;
  kind: ChatProviderKind;
  /** The chat the source member is in, when it is not this one (Fork to new
   *  chat): the copy becomes this chat's main session. */
  conversationId?: string;
  /** Fork to new chat: where the copy ends (what the User saw when she
   *  tapped Fork). A delegated fork has none: it copies the session as it
   *  is. */
  cut?: ChatSessionForkCut;
}

/** Where a CLI's own record of a session (Antigravity's transcript) was read to: its size then, and when (ISO). */
export interface CliTranscriptMark {
  sessionId: string;
  size: number;
  at: string;
}

/** The member's session from before a provider switch, kept until its first turn after it. */
export interface ChatProviderSwitchRestore {
  /** Its session record then, whole (without a restore of its own). */
  session: ChatParticipantSession;
  /** Its binding then: provider, model, and the settings only that provider has. */
  binding: Pick<ChatParticipant, "kind" | "hostId" | "hostLabel" | "hostVendor" | "model" | "reasoningEffort" | "agentMode" | "permissions">;
  /** A hash of that session as the switch read it: a move back needs it unchanged (its CLI may have removed it since). */
  fingerprint: string;
  /** How the switch read its CLI's inserts; the hash is of that reading. */
  inserts?: SessionInsertsMode;
  /** A hash of the session the switch wrote, as read back: a move back needs
   *  it unchanged too, so a first turn cut short (the app quit mid-turn)
   *  that wrote into it is never dropped. */
  copyFingerprint: string;
}

export interface ChatParticipantSession {
  participantId: string;
  sessionId: string;
  /** The member was made as a fork of another member's session (the main
   *  session delegating with start "fork"): its first turn starts from a copy
   *  of that session instead of an empty one, through the CLI's own fork
   *  (Claude --resume <id> --fork-session, Codex thread/fork). Cleared once
   *  the fork has its own sessionId. */
  forkFrom?: ChatSessionForkSource;
  /** The member whose session this one was forked from. Kept after the fork
   *  has its own id: both CLIs keep the source's system and developer
   *  instructions in a fork, so its first turn tells the member who it is. */
  forkedFromParticipantId?: string;
  executionSessionId?: string;
  roleConfigId: string;
  roleConfigVersion: number;
  roleAppToolCapabilities?: ChatAppToolCapability[];
  roleParticipantDefaults?: ChatRoleParticipantDefaults;
  roleRuntime?: ChatRoleRuntime;
  participantKind?: ChatProviderKind;
  participantModel?: string;
  participantReasoningEffort?: ChatReasoningEffort;
  participantBehaviorRules?: ChatBehaviorRuleSnapshot[];
  participantAgentMode?: ChatAgentMode;
  participantPermissions?: ChatAgentPermissions;
  runtimeConfigVersion?: number;
  appMcpClientGeneration?: number;
  roleLabel: string;
  roleInstructions: string;
  lastSyncedMessageId?: string;
  remoteSession?: RemoteParticipantSessionHandle;
  invalidatedRemoteSessionId?: string;
  invalidatedRemoteSessionAt?: string;
  /** The handoff (its body's hash) this session was taken from, so it is
   *  taken once on this device; see ChatParticipant.sessionHandoff. */
  importedHandoff?: string;
  /** Device-local: it moved here with this session, and its next turn tells
   *  it so (memberMovedNote); cleared once a turn of it succeeded. */
  movedHere?: { from: string; to: string; at: string };
  /** An imported main session not yet told it is one (importOrigin): its
   *  turns carry the chat's full instructions and its access until a turn of
   *  it succeeded; meanwhile a session the CLI cannot resume is an error, not
   *  a clean start (it would run without the imported history). Travels
   *  with the session when it moves. */
  importIntroPending?: boolean;
  /** Its session was moved here from another provider's (docs/design/
   *  provider-switch): with importIntroPending its first turn is told so,
   *  once, with the chat's full instructions. */
  providerSwitchedFrom?: {
    kind: ChatProviderKind;
    hostLabel?: string;
    model?: string;
    at: string;
    /** What happened to the old CLI's own inserts (decisions-for-review.md item 22), per kind. */
    inserts?: { mode: SessionInsertsMode; counts: Partial<Record<SessionInsertKind, number>>; approximate?: SessionInsertKind[] };
  };
  /** Until its first turn on the provider it was moved to, a move back
   *  continues its session from before the move (docs/design/provider-switch,
   *  decision 22); cleared by any turn, and not taken along to another device. */
  providerSwitchRestore?: ChatProviderSwitchRestore;
  /** A hash of the member's access (repository, mode, permissions, what an
   *  @handle does) as its CLI session was last told it, in its instructions
   *  or a note: the CLI keeps the instructions a session started with, so a
   *  turn whose access differs says the change once. Absent for a session
   *  told nothing yet; "restate" after its conversation was compacted (the
   *  CLI rebuilt its instructions from the text its process was launched
   *  with, which may be older): its next turn says its access again. */
  instructionsAccessHash?: string;
  /** It began with the tools for papers under their names of now
   *  (app_paper_*). In the conversation of a session from before they have
   *  the old ones, so its CLI is given those too (OLD_PAPER_TOOLS). */
  paperToolNames?: true;
  /** Its list of memory notes said that notes come with each message
   *  (search by meaning picks them): while picks are off it gets the list
   *  instead. Kept with the session, so a restart does not forget it. */
  memoryNotesPicked?: boolean;
  /** The notes loaded in full (loadFullContent) the session has, by id and
   *  version: from its list of notes, or a message since. A note added or
   *  changed after goes with the next message. Absent: none given yet (a
   *  session from before such notes gets them with its next message). */
  memoryFullNotesGiven?: Array<{ id: string; version: number }>;
  /** The selected skills whose workflow this session runs and has not ended:
   *  its reply's last line `Skill complete:` or `Skill blocked:`, the User's
   *  Stop, or another skill selected after. A compaction meanwhile makes the
   *  next turn name them again (TurnPrompt). */
  activeSkillMentions?: ChatSkillMention[];
  /** It compacted while `activeSkillMentions` ran: its next turn names them
   *  again (cleared once a turn carrying that note reached its CLI). */
  skillRestateAfterCompaction?: boolean;
  /** When its CLI last compacted the session, as this device heard it: a
   *  context figure older than this is not the session's now. */
  compactedAt?: string;
  /** Antigravity: how far the app read its CLI's record of this session (agy's transcript), its compactions counted
   *  up to there: after a restart the next turn reads on from here, so one agy recorded meanwhile is counted. */
  transcriptMark?: CliTranscriptMark;
  /** Its list of memory notes came in a message (the prompt fallback), and
   *  the session compacted since: the list goes with its next message, until
   *  a message carrying it reached the CLI. A list in the launch
   *  instructions outlives the CLI's compaction (docs/member-memory.md). */
  memoryListDue?: boolean;
  updatedAt: string;
}

export interface ChatParticipantInput {
  participantConfigId?: string;
  handle: string;
  roleConfigId: string;
  behaviorRuleIds?: string[];
  kind: ChatProviderKind;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  avatarId?: string;
  hostId?: string;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  remoteExecution?: CloudRunRemoteExecutionMode;
  homeMachineId?: string;
  /** Cloud choice is saved before the machine is ready. */
  cloudRun?: import("../cloudRunPreparation").CloudRunSelection;
  skipToolchainPreflight?: boolean;
  autoWatch?: boolean;
}
