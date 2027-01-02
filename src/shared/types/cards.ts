import type { ChatScriptChangeRequest } from "../scripts";
import type { ChatEnvironmentSaveRequest } from "../environmentSave";
import type { ChatToolPermissionScope } from "../toolPermissionScope";
import type { DecisionPlace } from "./chatComments";
import type { PaperToSign } from "./papers";
import type { ChatCodexApprovalRequest } from "./codexApprovals";
import type { Attached, ChatImageAttachment, Given } from "./messages";
import type { ChatParticipantRequestApprovalRequest } from "./memberRequests";
import type { ChatAgentMode, ChatAppToolCapability, ChatShellPermissionRule } from "./members";
import type {
  ChatParticipantChangeRequest, ChatParticipantRemovalRequest, ChatRoleChangeRequest, ChatRoleParticipantChangeRequest,
  ChatRosterChangeParticipantInput, ChatRosterChangeRequest
} from "./rosterChanges";

export type ChatMentionApprovalStatus = "pending" | "approved" | "rejected";

export interface ChatPendingMention {
  targetParticipantId: string;
  targetHandle: string;
  status: ChatMentionApprovalStatus;
  approvedAt?: string;
  rejectedAt?: string;
}

export type ChatChoiceStatus = "pending" | "selected" | "cancelled";

export interface ChatChoiceOption {
  id: string;
  label: string;
  description?: string;
}

/** `selectedOptionId` of a choice answered in her own words, which are in `customAnswer`. */
export const CHAT_CUSTOM_CHOICE_OPTION_ID = "__custom__";

export interface ChatPendingChoice {
  id: string;
  title: string;
  question: string;
  options: ChatChoiceOption[];
  recommendedOptionId?: string;
  status: ChatChoiceStatus;
  selectedOptionId?: string;
  customAnswer?: string;
  note?: string;
  /** What she attached to either: among the chat's files. */
  attached?: Attached;
  selectedAt?: string;
  cancelledAt?: string;
  /** When the member asked it (the end of the reply that carries it). */
  askedAt?: string;
  /** Closed by the app, not by the User: as soon as a message of hers,
   *  written after it, started a turn of its member (she went on instead of
   *  choosing; the User, 2026-11-15). Its status is `cancelled`, so it is
   *  closed everywhere a cancelled choice is; it is shown as expired. */
  expiredAt?: string;
  /** Closed by the app because its member is no longer in the chat (removed,
   *  or replaced by a member of the same name): nobody is there to take an
   *  answer. Shown as expired; never refused by the server for an answer
   *  given before (the answer has nobody to go to either). */
  memberGoneAt?: string;
  /** Closed by the app because its chat was archived, as its member's
   *  request cards are. Shown as expired; an answer she gave first is kept
   *  on the server and applied as for any expiry (refused, with why, while
   *  the chat is archived). */
  archivedAt?: string;
  /** The durable answer which saved this selection, before native admission. */
  decisionEventId?: string;
  responseMessageId?: string;
  responseRunId?: string;
  /** The last few answers this choice was given and refused, oldest first,
   *  each by the operation it was sent under. Shown to the devices that sent
   *  them only while the choice still waits. */
  refusals?: Array<{ operationId: string; reason: string; at: string }>;
}

export type ChatPermissionGrant = "workspaceWrite" | "webAccess" | "repoRead";

export interface ChatPortablePermissionChangeRequest {
  kind: "portable";
  reason?: string;
  permissions: ChatPermissionGrant[];
}

export interface ChatShellRulesPermissionChangeRequest {
  kind: "shellRules";
  reason?: string;
  rules: ChatShellPermissionRule[];
}

export interface ChatProviderNativePermissionChangeRequest {
  kind: "providerNative";
  reason?: string;
  provider: "claude-code";
  allowedTools: string[];
}

export interface ChatGitHubAppPermissionChangeRequest {
  kind: "githubApp";
  reason?: string;
  repository_full_name: string;
  permissions: string[];
}

export type ChatPermissionChangeRequest =
  | ChatPortablePermissionChangeRequest
  | ChatShellRulesPermissionChangeRequest
  | ChatProviderNativePermissionChangeRequest
  | ChatGitHubAppPermissionChangeRequest;

export interface ChatToolPermissionRequest {
  kind: "toolPermission";
  agentMode?: ChatAgentMode;
  nativeOccurrenceId?: string;
  reason?: string;
  toolName: string;
  toolInput?: unknown;
  /** What "for this chat" covers, as Claude Code scopes its "don't ask
   *  again" (src/shared/toolPermissionScope.ts): set when the card is
   *  raised. A scoped tool's card without one offers no "for this chat". */
  chatScope?: ChatToolPermissionScope;
  /** Claude Code's ExitPlanMode: its own plan approval ("Ready to code?",
   *  src/shared/claudePlanApproval.ts) instead of a tool permission card. */
  planApproval?: ChatClaudePlanApproval;
  /** Claude Code's AskUserQuestion: its questions, as a question card
   *  (src/shared/userQuestions.ts) instead of a tool permission card. */
  userQuestion?: ChatUserQuestionSet;
}

/** One option of a question a member's CLI asks. */
export interface ChatUserQuestionOption {
  label: string;
  description?: string;
  /** What she picks by looking at it. No CLI's own tool gives one: the app's does (app_chat_ask_user, app_tasks_block). */
  picture?: ChatImageAttachment;
  /** The button of a proposal that says no to it. */
  declines?: true;
}

/** One question a member's CLI asks the User with its own question tool
 *  (Claude Code's AskUserQuestion, Codex's request_user_input, Grok's
 *  ask_user_question; src/shared/userQuestions.ts). */
export interface ChatUserQuestion {
  /** The CLI's id for the question (Codex's), else its text. */
  id: string;
  /** The short chip above it (Claude Code, Codex). */
  header?: string;
  question: string;
  /** None: she answers in her own words only. */
  options: ChatUserQuestionOption[];
  multiSelect: boolean;
  /** She may type her own answer instead of (or, with several, beside) the
   *  options, as the CLI offers it. */
  allowsOther: boolean;
  /** Codex's secret question: her words are hidden as she types and never
   *  kept on the card. */
  secret?: boolean;
  /** The paper the app's own question names in its words, as it was called
   *  then: a card links that name to it (linkedQuestion). */
  paper?: { artifactId: string; name: string };
}

/** What a question card asks: one or more questions, answered together. */
export interface ChatUserQuestionSet {
  /** Claude Code's optional heading above the questions. */
  title?: string;
  questions: ChatUserQuestion[];
  /** A proposal (the User, 2026-12-26): its only question is a few sentences
   *  that end with one question, and its options are the card's buttons, the
   *  first one recommended. */
  proposal?: true;
  /** Its member works on meanwhile, as on what it asks once about a paper
   *  she signed (the User, 2027-01-01): the card holds no turn and no task,
   *  and waits until she answers it, whatever else she writes. */
  keepsWorking?: true;
}

/** Her answer to one question: the options she picked, in the card's
 *  order, her own words, and a note. An unanswered question has none. */
export interface ChatUserQuestionAnswer {
  selected: string[];
  other?: string;
  note?: string;
  /** A secret question answered in her own words: the words reached the
   *  member and are not kept. */
  hidden?: boolean;
  /** What she attached to it, among the chat's files. */
  attached?: Attached;
}

/** Her answers to a question card, by question id. */
export type ChatUserQuestionAnswers = Record<string, ChatUserQuestionAnswer>;

/** The same as she gives them on a card of this device. */
export type GivenAnswers = Record<string, Given<ChatUserQuestionAnswer>>;

/** What Claude Code's plan approval shows and offers. Answered, it keeps
 *  the plan only up to CLAUDE_PLAN_KEPT_CHARS (until 2026-12-13 it was
 *  dropped), for the opened card. */
export interface ChatClaudePlanApproval {
  /** The plan as Claude wrote it (empty: the CLI's "No plan found"). */
  plan?: string;
  planFilePath?: string;
  /** The account has Claude Code's auto mode, as far as the app knows it
   *  (the member's CLI ran in auto): "Yes, and use auto mode" in place of
   *  "Yes, auto-accept edits", as the CLI offers. */
  autoModeAvailable?: boolean;
  /** Too large to show (over the CLI's 200,000 characters): only "No, keep
   *  planning" is offered, as in the CLI. */
  withheld?: boolean;
  /** Answered, the plan is kept only up to CLAUDE_PLAN_KEPT_CHARS
   *  (src/shared/usedCards.ts): this one was cut there. */
  planCut?: boolean;
}

/** The User's pick on Claude Code's plan approval: the CLI's own value for
 *  the row, and her words for "No, keep planning". */
export interface ChatClaudePlanDecision {
  optionId: string;
  feedback?: string;
  /** With her words, or without them: among the chat's files. */
  attached?: Attached;
}

/** A member asks the User to sign in to (or reconnect) an MCP server its task
 *  needs, or to connect a new one (src/shared/connectorSignIn.ts). The sign-in
 *  address comes from the member's CLI, never from the member; a new server's
 *  address comes from the member, so its card shows it whole. Answering it
 *  approves "Done" (the app reconnects the server) or "Connect" (it adds the
 *  server), or declines "Not now". */
export interface ChatConnectorSignInRequest {
  kind: "connectorSignIn";
  /** The server's name as the CLI lists it, e.g. "claude.ai Sentry". */
  connector: string;
  /** sign-in: the CLI needs the User to authenticate; reconnect: the server
   *  failed to connect, and the User fixes it, then reconnects; add: the CLI
   *  does not have the server yet, and nothing is written before she says so. */
  action: "sign-in" | "reconnect" | "add";
  authUrl?: string;
  /** add: the server's address, exactly as its CLI would get it. */
  serverUrl?: string;
  /** add: the CLI it is added to, as the card names it. */
  cli?: string;
  /** sign-in right after an add: that card, so the window its Connect was
   *  pressed in opens the sign-in page at once, as `codex mcp add` does. */
  afterApprovalId?: string;
  /** The server's own sign-in, whose browser return the member's CLI takes on
   *  the computer it runs on. In a browser there it finishes by itself; a card
   *  shown elsewhere (a member on a cloud machine, any card on the phone) asks
   *  for the address the browser landed on and sends it with Done. */
  callbackOnMemberComputer?: boolean;
  reason?: string;
}

export type ChatAppToolApprovalStatus = "pending" | "approved" | "denied" | "cancelled" | "expired" | "auto-applied";

export type ChatAppToolApprovalScope = "once" | "chat";

export type ChatPermissionRequestToolStatus =
  | "pending_user_approval"
  | "approved"
  | "denied"
  | "already_granted"
  | "not_found";

export interface ChatPermissionRequestToolResult {
  ok: boolean;
  status: ChatPermissionRequestToolStatus;
  requestId?: string;
  approvalId?: string;
  summary?: string;
  request?: ChatPermissionChangeRequest;
  approvalScope?: ChatAppToolApprovalScope;
  updatedAt?: string;
  error?: string;
}

export type ChatAppToolApprovalRequest =
  | ChatScriptChangeRequest
  | ChatEnvironmentSaveRequest
  | ChatRosterChangeRequest
  | ChatRoleChangeRequest
  | ChatParticipantChangeRequest
  | ChatParticipantRemovalRequest
  | ChatRoleParticipantChangeRequest
  | ChatPermissionChangeRequest
  | ChatToolPermissionRequest
  | ChatConnectorSignInRequest
  | ChatParticipantRequestApprovalRequest
  | ChatSelfCompactionRequest
  | ChatCodexApprovalRequest
  | ChatUserQuestionRequest;

/** Questions asked of the User by a member whose CLI does not wait for the
 *  answer: through the app's own question tool (app_chat_ask_user), or
 *  Antigravity's ask_question, after which agy ends its turn. The same
 *  question card; her answer goes to the member as its next message
 *  (src/shared/userQuestions.ts; the User, 2026-12-01). */
export interface ChatUserQuestionRequest {
  kind: "userQuestion";
  userQuestion: ChatUserQuestionSet;
  /** Who asked: the app's tool, or agy's own (its tool call, by id). */
  via: "app" | "antigravity";
  toolCallId?: string;
  /** The task this card blocks: the User's server raised it, holds it and
   *  takes its answer (src/shared/taskCards.ts). */
  blocksTask?: ChatTaskBlock;
}

/** What a card that blocks a task says of it (app_tasks_block; the User,
 *  2026-12-26). */
export interface ChatTaskBlock {
  taskId: string;
  title: string;
  /** The member whose work it holds: the answer goes to it and starts it
   *  (the member that asked, or the one the main session asked for). */
  participantId: string;
  handle: string;
  /** Cards raised together share it: the main session is woken once. */
  batchId: string;
  /** The run that raised it, when that member did itself. */
  runId?: string;
  /** The chat's newest message when it was raised: what the User writes
   *  after it, not answering, folds the card (src/shared/awaitingItems.ts). */
  afterMessageId?: string;
  /** The app's own card, after that member's turn failed: why, and Continue. */
  failure?: true;
  /** It asks a question of a paper attached to the task (src/shared/taskPapers.ts): only the User answers it. */
  paper?: DecisionPlace;
  /** It asks her to sign a paper attached to the task. Apart from `paper`, which an app of before it takes for a question in the paper's text. */
  signs?: PaperToSign;
}

export interface ChatSelfCompactionRequest {
  type: "self_compaction";
  instructions?: string;
  /** The member said its work is done: after the compaction it is not
   *  called again to go on, and what waits for it runs next. */
  workDone?: boolean;
  /** The member's context indicator (AgentContextUsage.percentage) when it
   *  asked: the card's meter, the same on the desktop and the phone. Set by
   *  the app, never taken from the member's arguments; absent when the
   *  indicator had no figure (the card then shows no meter). */
  contextPercentage?: number;
  /** Another member the chat's main session asks to compact
   *  (app_chat_compact_participant) while it compacts on a card: the same
   *  card, naming that member (the User, 2026-12-03). Set by the app; absent
   *  on a member's card for its own conversation. */
  targetParticipantId?: string;
  targetHandle?: string;
}

export interface ChatAppToolApproval {
  id: string;
  conversationId: string;
  requesterParticipantId: string;
  requesterHandle: string;
  requesterRoleConfigId: string;
  toolName: string;
  capability: ChatAppToolCapability;
  status: ChatAppToolApprovalStatus;
  request: ChatAppToolApprovalRequest;
  summary: string;
  createdAt: string;
  updatedAt: string;
  /** How far the asking turn's words and steps had come when it asked (its
   *  reply's text length and step sequence): it stands there inside the turn
   *  once answered (shared/replyCards.ts). */
  afterContentLength?: number;
  afterActivitySequence?: number;
  approvalScope?: ChatAppToolApprovalScope;
  appliedParticipantIds?: string[];
  resumeContext?: {
    runId: string;
    triggerMessageId: string;
    participantRequestBatchId?: string;
    remoteRun?: boolean;
  };
  consumedAt?: string;
  error?: string;
  /** A member removal decided (approved by the User, or auto-applied under
   *  the member's Manage members setting) and waiting for the chat's running
   *  turns to finish; cleared when the removal is applied or could not be.
   *  The asking member's own device applies it (Д2). */
  memberRemovalQueuedAt?: string;
  /** An approved (or auto-applied) addition requested by a member on a
   *  machine, waiting for the desktop, which owns the member list, to apply it. */
  memberAdditionQueuedAt?: string;
  /** A new chat the User approved that its server has not confirmed yet, with
   *  the main session she left on the card: the asking member's own device
   *  starts it, after a restart too (CrossChat.startQueued). */
  newChatQueued?: { at: string; mainSession: ChatRosterChangeParticipantInput };
  /** A scheduled task a machine's member created without a card
   *  (ChatAgentPermissions.scheduleWithoutAsking): its card stands on the
   *  User's server, answered by that machine itself, until it is settled
   *  right after, so every device shows the task in the chat. */
  taskCreatedAt?: string;
  /** Desktop only: when the desktop applied (or could not apply) a machine
   *  member's roster change, so an older copy of the card from the machine
   *  does not bring the waiting state back. */
  rosterChangeSettledAt?: string;
  /** The desktop's view of a card a member on this machine raised on the
   *  User's server: the desktop shows it, and answers it there. */
  homeMachineId?: string;
  /** Answered on the User's server (from any device), not applied by the
   *  member's machine yet. */
  machineDecisionPending?: { decisionId: string; machineName: string; approve: boolean; at: string };
  machineDecisionReceiptId?: string;
  /** Desktop only: the User's answer to a machine member's roster change, as
   *  the User's server holds it (`server:<card>@<answered at>`); the desktop
   *  applies the change only for that answer. */
  machineAppliedDecisionId?: string;
  /** Answers its device could not apply (the last few), by the operation
   *  each was sent under: the card is asked again and says why. */
  cardRefusals?: ChatCardRefusal[];
  /** Claude Code's plan approval, answered: the row she picked. */
  planDecision?: ChatClaudePlanDecision;
  /** A Codex, Grok or Antigravity approval, answered: the CLI's choice
   *  given, by its decision id and words (kept from 2026-12-13 on, so the
   *  opened card shows it). */
  codexDecision?: { id: string; label: string };
  /** A question card, answered: her answers (a secret question's words
   *  are never kept). */
  questionAnswers?: ChatUserQuestionAnswers;
  /** A question card she did not answer because she wrote to its member
   *  instead (that message): declined, as the CLI's Esc declines it, and her
   *  message went to the member (the User, 2026-12-01). */
  declinedByMessageId?: string;
  /** A card that blocked a task, closed without an answer: why, as its row
   *  says it ("No longer needed"). */
  taskCardClosed?: string;
  /** A question card whose member's CLI no longer waits for it (its turn
   *  stopped, crashed, ran out of time, or the app or machine restarted):
   *  it stays open, and her answer goes to the member as a message with the
   *  questions and her answers (the User, 2026-12-01). */
  questionDetachedAt?: string;
  /** A question card answered into the CLI call waiting on it, which has not
   *  taken her answer yet: set in the save that records her answer, dropped
   *  once the call takes it. Still set when its device starts again (the app
   *  quit between the two): her answer goes to the member as a message then,
   *  so a card never says Answered for an answer the member did not get. */
  questionUndeliveredAt?: string;
  /** Her decision on a member's CLI's card (or the main session's) never
   *  reached that CLI: its process was gone, or the request had ended, as the
   *  decision was handed to it. The card keeps the decision, `error` says so
   *  (saveDecisionNotReceived). A question's answer goes as a message instead. */
  decisionNotReceived?: true;
  /** Answered by the chat's main session rather than the User
   *  (app_chat_answer_approval), or declined for a request of its delivered
   *  now: the card says who answered it. */
  answeredBy?: ChatApprovalAnsweredBy;
}

/** The chat's main session, when it answered a member's approval card. */
export interface ChatApprovalAnsweredBy {
  participantId: string;
  handle: string;
  /** Declined so the member takes this request of the main session at once
   *  (`deliver: "now"`), as "No, and tell it what to do differently" does
   *  in the member's CLI. */
  forRequestMessageId?: string;
}

export interface ChatAppToolApprovalPolicy {
  id: string;
  participantId: string;
  roleConfigId: string;
  toolName: string;
  capability: ChatAppToolCapability;
  targetParticipantId?: string;
  targetToolName?: string;
  /** For a tool permission rule: what of the tool it covers (a command
   *  prefix, a domain, a folder; ChatToolPermissionRequest.chatScope). A rule
   *  without one covers the whole tool. */
  targetToolScope?: ChatToolPermissionScope;
  scope: "chat";
  createdAt: string;
  updatedAt: string;
}

/** An answer a member's device could not apply, by the operation it was
 *  sent under on the User's server. */
export interface ChatCardRefusal {
  operationId: string;
  reason: string;
  at: string;
}

/** A card answered on the User's server for a member that runs elsewhere,
 *  while its device has not applied the answer yet. */
export interface ChatServerCardMark {
  cardId: string;
  state: "answered";
  answer: Record<string, unknown>;
  answeredAt: string;
  /** Where the member runs ("the machine" when unnamed). */
  machineName: string;
}
