import type { ChatSubagentProviders } from "./subagentProviders";
import type { ChatLastMessageByParticipant, ChatMessage, ChatPromptContextPointers } from "./messages";
import type { ChatProviderKind } from "./providers";
import type { Finding } from "./reviews";
import type { ChatViewMode } from "./settings";

export type ConversationKind = "general" | "code-review" | "implementation-plan" | "chat";

export interface ConversationSummary {
  id: string;
  title: string;
  kind: ConversationKind;
  createdAt: string;
  updatedAt: string;
  repoPath?: string;
  running?: boolean;
  /** A member's reply in the chat has not ended (`isPendingReply`), though
   *  this device may hold no run in it: a machine member's turn asked from
   *  the phone. The chat list shows it as work; unlike `running` it blocks
   *  nothing (a reply whose machine is gone may never end). */
  replyPending?: boolean;
  archived?: boolean;
  /** Pinned by the User, shared through her server like the archive state. */
  pinned?: boolean;
  pinnedAt?: string;
  /** Her last message, or a member's last finished reply or post
   *  (shared/chatLastMessage.ts): what Recents ranks the chat by, never
   *  updatedAt, which every save of the chat moves. Absent while it has none,
   *  and when the list was read without it. */
  lastMessageAt?: string;
  /** A card in the chat waits for the User's answer (`chatCardWaits`): the
   *  chat list marks the chat with it. */
  waitingChoice?: boolean;
  /** The chat's work is all held up by her cards (`chatWorkWaitsForUser`:
   *  a question, a permission or a plan approval stops each member at
   *  work): the chat list shows it waiting for her answer, not working.
   *  `running` still says a run is live (it cannot be deleted). */
  waitsForUser?: boolean;
  /** An urgent alert's card in the chat stands open (`urgentAlertOpen`):
   *  the chat list shows a bell in place of the row's other mark until she
   *  presses Got it or closes it (the User, 2026-12-09, variant A). */
  openUrgentAlert?: boolean;
  chatParticipants?: ConversationSummaryChatParticipant[];
  /** The provider of the chat's main session (shared/mainSession.ts): the
   *  chat list shows its glyph before the title (the User, 2026-11-26,
   *  variant A). Absent for a chat without one (a classic chat with its
   *  Assistant). */
  mainSessionKind?: ChatProviderKind;
  /** Which of `chatParticipants` it is. */
  mainSessionId?: string;
}

export interface ConversationSummaryChatParticipant {
  id?: string;
  participantConfigId?: string;
  handle: string;
  kind: ChatProviderKind;
  /** What the sessions view names it by (ChatParticipant.taskTitle): a task's text names it so too. */
  taskTitle?: string;
}

export interface ChatParticipantCompactionState {
  runId: string;
  startedAt: string;
}

export type ChatParticipantWatcherPausedReason = "wake-limit" | "error";

export interface ChatParticipantWatcherState {
  lastSeenMessageId?: string;
  lastRunId?: string;
  lastTriggeredAt?: string;
  wakeChainDepth: number;
  pausedReason?: ChatParticipantWatcherPausedReason;
  updatedAt: string;
}

/** A Claude Code member's guess at the User's next prompt, sent by its CLI
 *  after a reply (`--prompt-suggestions`) and offered in the chat composer as
 *  the dedicated CLI offers it in its input. Kept in memory per chat only. */
export interface ChatPromptSuggestion {
  participantId: string;
  text: string;
  createdAt: string;
}

export interface ChatPromptSuggestionsUpdate {
  conversationId: string;
  /** Newest first, at most one per member. */
  suggestions: ChatPromptSuggestion[];
}

export type ConversationMetadata = Record<string, unknown> & {
  /** The chat's main session (shared/mainSession.ts): the member every
   *  message without an addressee goes to. Set when the chat is made and
   *  never changed; a chat without it is an Assistant chat from before. */
  mainSessionParticipantId?: string;
  /** The chat's own changes to its Agents list (src/shared/subagentProviders.ts):
   *  a CLI taken out, or its own model and effort. Set empty when the chat is
   *  made; none, or none for a CLI, means every ready CLI on Settings' values. */
  subagentProviders?: ChatSubagentProviders;
  /** The chat's view, switched by the User any number of times and shared
   *  through her server like the pin. Read it through chatViewFor(). */
  chatView?: ChatViewMode;
  /** When the computer moved this sessions-view chat's members with rights
   *  from the classic view into their CLI's own mode as it opened the chat
   *  (ChatList.convertMembersForSessionsView), so that is done once and a
   *  later change is not undone. Shared through her server. */
  cliModesConvertedAt?: string;
  /** The same, as this computer recorded it: never shared, so a server on an
   *  older program that drops cliModesConvertedAt (and a full read from it)
   *  does not make the computer move the members again at its next start. */
  cliModesConvertedHereAt?: string;
  /** This device's own record of the Accords folded into the chat (a line
   *  her server took), worked out from the whole chat, not the loaded page:
   *  their cards are not pinned (accordProgress.ts). Never shared. */
  accordClosedLaunchIds?: string[];
  /** The User's comments not sent yet, oldest first (chat/comments): with
   *  the chat on the computer she wrote them on. Never shared. */
  waitingComments?: import("./chatComments").ChatComment[];
  /** Her sent comments no member has taken off yet, worked out from the
   *  whole chat (recordSentComments). Never shared. */
  sentComments?: import("./chatComments").SentComment[];
  machineRepository?: { sourcePath: string; paths: Record<string, string> };
  activationProviderKind?: ChatProviderKind;
  activeRunParticipantIdsByRunId?: Record<string, string>;
  lastMessageByParticipant?: ChatLastMessageByParticipant;
  participantCompactionsByParticipantId?: Record<string, ChatParticipantCompactionState>;
  participantSelfCompactionRequestedAtByParticipantId?: Record<string, string>;
  promptContextPointers?: ChatPromptContextPointers;
  participantWatchers?: Record<string, ChatParticipantWatcherState>;
};

export interface Conversation extends ConversationSummary {
  messages: ChatMessage[];
  findings: Finding[];
  finalSummary?: string;
  metadata: ConversationMetadata;
}

/** Where to open a member's turn that is in progress: the message itself,
 *  and the thread it is in when it is a thread reply. */
export interface ChatRunningMessageTarget {
  messageId: string;
  threadRootId?: string;
}

export interface ConversationMessagePageRequest {
  conversationId: string;
  beforeSequence?: number;
  /** The page strictly before this message; takes precedence over the other
   *  cursors. Used by readers that know message ids but not sequences. */
  beforeMessageId?: string;
  aroundMessageId?: string;
  limit?: number;
  /** All `limit` rows, past the byte cap other pages stop at: for a reader
   *  that loads every message of a range anyway (a jump to a far message),
   *  where the cap would only add requests. */
  fullPage?: boolean;
}

export interface ConversationMessagePageInfo {
  oldestSequence?: number;
  newestSequence?: number;
  hasMoreBefore: boolean;
  totalMessages: number;
}

export interface ConversationMessagePage extends ConversationMessagePageInfo {
  /** Desktop history only: the durable row immediately newer than this page. */
  nextMessageId?: string;
  messages: ChatMessage[];
}

export interface ConversationOpenResult {
  revision?: number;
  rowHashes?: Record<string, string>;
  conversation: Conversation;
  messagePage: ConversationMessagePageInfo;
}

/** How `conversations:updated` describes a large chat without resending every
 *  message. `messages` then holds only the messages that changed since the
 *  previous update plus the newest `tailCount` messages (the last `tailCount`
 *  entries, in conversation order); `removedIds` names messages that no longer
 *  exist. The receiver merges these into the messages it already holds. Absent
 *  on legacy and first-time updates, which carry the full message list. */
export interface ConversationMessageDelta {
  totalMessages: number;
  tailCount: number;
  rowHashes?: Record<string, string>;
  /** Pre-transport, used to merge mutations across a frame. */
  changedIds?: string[];
  /** A desktop packet relative to the preceding window, across contextBridge. */
  tailIds?: string[];
  metadataRemoved?: string[];
  removedIds: string[];
  /** Whether any member's reply in the whole chat has not ended yet
   *  (`isPendingReply`): the carried messages may not include it
   *  (`ConversationSummary.replyPending`). */
  replyPending?: boolean;
  /** Whether any card in the whole chat waits for the User
   *  (`chatCardWaits`; `ConversationSummary.waitingChoice`). */
  waitingChoice?: boolean;
  /** The whole chat's last message (`ConversationSummary.lastMessageAt`). */
  lastMessageAt?: string;
  /** When the whole chat last had something for the User (`chatNewsAtOf`):
   *  what turns it unread. Absent for a chat without a main session, which
   *  any change turns unread. */
  newsAt?: string;
  /** Whether the whole chat's work is held up by her cards
   *  (`chatWorkWaitsForUser`; `ConversationSummary.waitsForUser`). */
  waitsForUser?: boolean;
  /** Whether an urgent alert anywhere in the chat stands open
   *  (`isOpenUrgentAlertMessage`; `ConversationSummary.openUrgentAlert`). */
  openUrgentAlert?: boolean;
}

/** Desktop window epoch and predecessor revision for incremental bodies and metadata. */
export interface ChatWindowPacket {
  previousRevision: number;
  windowRevision: number;
  id: string;
  update: ConversationUpdate;
  tailIds: string[];
  metadataRemoved: string[];
}

export interface ConversationUpdate extends Conversation {
  windowReset?: ConversationMessagePageInfo;
  sidebar?: ConversationMetadata;
  revision?: number;
  messageDelta?: ConversationMessageDelta;
}
