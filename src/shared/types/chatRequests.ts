import type {
  ChatAppToolApprovalRequest, ChatAppToolApprovalScope, ChatApprovalAnsweredBy, ChatClaudePlanDecision, GivenAnswers
} from "./cards";
import type { CloudRunRemoteExecutionMode } from "./cloudRuns";
import type { ChatAgentMode, ChatAgentPermissions, ChatParticipantInput, ChatReasoningEffort } from "./members";
import type { Attached, AttachedInputs, ChatAttachment, ChatFileAttachment, ChatFileInput, ChatImageAttachment, ChatImageInput, ChatMessage, Given } from "./messages";
import type { ChatProviderKind } from "./providers";
import type { RepoFileMention } from "./repositories";
import type { ChatSkillMention } from "./skills";

export interface CreateChatConversationRequest {
  runId?: string;
  title?: string;
  repoPath?: string;
  skipDefaultParticipants?: boolean;
  participants: ChatParticipantInput[];
  /** Fork to new chat (src/shared/forkToNewChat.ts): the chat is made with
   *  one main session, a copy of this member's CLI session, in its chat's
   *  project; the title, folder and members given are not used. */
  forkOf?: ChatForkToNewChatSource;
}

export interface ChatForkToNewChatSource {
  conversationId: string;
  participantId: string;
  /** Fork from here (forkFromMessagePoint): the message the copy is cut at,
   *  not the member's newest turn. */
  messageId?: string;
}

/** A member the User adds herself: as she set it up, or (a chat with a main
 *  session) with + on one of its Agents-list CLIs, made as the main session
 *  makes its members and waiting for her (the User, 2026-12-18). */
export type AddChatParticipantRequest =
  | { conversationId: string; participant: ChatParticipantInput }
  | { conversationId: string; agent: ChatProviderKind };

export interface UpdateChatParticipantRuntimeRequest {
  conversationId: string;
  participantId: string;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  agentMode?: ChatAgentMode;
  permissions?: ChatAgentPermissions;
  remoteExecution?: CloudRunRemoteExecutionMode;
  homeMachineId?: string;
  /** Cloud choice is saved before the machine is ready. */
  cloudRun?: import("../cloudRunPreparation").CloudRunSelection;
  skipToolchainPreflight?: boolean;
  autoWatch?: boolean;
}

export interface RemoveChatParticipantRequest {
  conversationId: string;
  participantId: string;
}

export interface CompactChatParticipantRequest {
  conversationId: string;
  participantId?: string;
  handle?: string;
  instructions?: string;
  triggeredBy?: "user" | "agent";
  /** The chat's main session compacted this member
   *  (`app_chat_compact_participant`); its line says so. */
  requestedByParticipantId?: string;
  runId?: string;
  threadId?: string;
  parentMessageId?: string;
  chatThreadRootId?: string;
}

/** Restart a member's CLI process (the members list): its next turn starts a
 *  new process that resumes the same session with the settings of then. */
export interface RestartChatParticipantRequest {
  conversationId: string;
  participantId: string;
  runId?: string;
  /** The User agreed to stop the member's background tasks; without it a
   *  member that has some is not restarted. */
  stopBackgroundTasks?: boolean;
}

export interface RenameChatConversationRequest {
  conversationId: string;
  title: string;
}

/** A chat's name as saved: all the window needs back from a rename (the chat
 *  itself can be megabytes, and the rest comes with the chat's own update). */
export interface ChatTitleState {
  conversationId: string;
  title: string;
}

export interface SetChatArchivedRequest {
  conversationId: string;
  archived: boolean;
  onlyIfEmpty?: boolean;
}

export interface SetChatPinnedRequest {
  conversationId: string;
  pinned: boolean;
}

/** A chat's pin as saved: all the window needs back (the chat itself can be
 *  megabytes, and its list row updates from the chat's own update). */
export interface ChatPinState {
  conversationId: string;
  pinned: boolean;
  pinnedAt?: string;
}

export interface DeleteChatConversationRequest {
  conversationId: string;
}

export interface StartChatAccordRequest {
  conversationId: string;
  facilitatorParticipantId: string;
  targetParticipantIds: string[];
  /** A chat with a main session: CLIs of its Agents list with no member yet
   *  (src/shared/accordCandidates.ts), each made a member when the Accord
   *  starts and asked with the other members. */
  targetProviderKinds?: ChatProviderKind[];
  /** The model and effort the User chose in the Accord window for some of
   *  those CLIs; the others run on what the main session's member for a
   *  task would (subagentMemberRuntime). */
  targetProviderChoices?: AccordProviderChoice[];
  subject: string;
  /** What the User attached to the subject. */
  attached?: AttachedInputs;
}

/** A CLI's new member's model and effort, both as shown when chosen; ""
 *  is the CLI's own default. */
export interface AccordProviderChoice {
  kind: ChatProviderKind;
  model: string;
  reasoningEffort: ChatReasoningEffort | "";
}

/** A new agent's model and effort without its CLI; "" is the CLI's own default. */
export type AccordAgentRuntime = Omit<AccordProviderChoice, "kind">;

export interface StartChatAccordResult {
  runId: string;
  sourceMessageId: string;
}

export interface DismissConversationWarningsRequest {
  conversationId: string;
  warnings: string[];
}

export interface SendChatMessageRequest {
  conversationId: string;
  runId?: string;
  /** Client-generated UUID for optimistic rendering: the backend reuses it
   *  when valid and unused so the optimistic bubble reconciles without flicker. */
  messageId?: string;
  mobileEventId?: string;
  content: string;
  skillMentions?: ChatSkillMention[];
  repoFileMentions?: RepoFileMention[];
  imageAttachments?: ChatImageInput[];
  fileAttachments?: ChatFileInput[];
  threadId?: string;
  parentMessageId?: string;
  chatThreadRootId?: string;
  /** Exactly these members get the message (a member's session panel):
   *  the @handles in its text are not read for addressees, and there is no
   *  fallback to the main session or the last speaker. */
  targetParticipantIds?: string[];
  /** Comments to send instead of typed text (chat/comments): the message says
   *  them in words, and they leave the chat's batch with its save. */
  comments?: import("./chatComments").ChatComment[];
  /** Everything she had for these members (ChatMessageMetadata.sentAll), and the papers it publishes and signs. */
  sentAll?: true | "goes-on";
  papersSent?: import("./papers").PaperSent[];
}

export interface ToggleChatReactionRequest {
  conversationId: string;
  messageId: string;
  emoji: string;
}

/** Her queued message's pencil: hold it (and what waits after it) for an
 *  edit, save its new text, or cancel (chat/turns/queueEdits.ts). */
export interface EditQueuedMessageRequest {
  conversationId: string;
  messageId: string;
  action: "hold" | "save" | "cancel";
  content?: string;
  /** Files she adds to it with its save: from her other device they are on her server already. */
  inputs?: AttachedInputs;
  attached?: Attached;
  /** The edit's id from its hold (EditQueuedMessageResult.editId), for its save or cancel. */
  editId?: string;
}

export interface EditQueuedMessageResult {
  ok: boolean;
  /** Held: its text, for the composer. */
  content?: string;
  /** Refused: why, in her words. */
  reason?: string;
  /** Held, and asked of a member on another device: the edit's id, whose answer comes on her message (ChatMessageMetadata.queueEdit). */
  editId?: string;
}

/** Takes a turn-finished note away (its cross), on every device. */
export interface DismissTurnFinishedNoteRequest {
  conversationId: string;
  messageId: string;
}

/** Folds the pinned Accord card into a line at the end of the chat (its
 *  cross), on every device. */
export interface CloseAccordCardRequest {
  conversationId: string;
  launchMessageId: string;
  /** The document's name, for the line's words. */
  title?: string;
}

export interface ReadChatAttachmentRequest {
  conversationId: string;
  attachmentId: string;
}

export interface ReadChatAttachmentResult {
  attachment: ChatAttachment;
  dataBase64: string;
}

export interface ResolveChatAttachmentPathRequest {
  conversationId: string;
  attachmentId: string;
}

export interface ResolveChatAttachmentPathResult {
  attachment: ChatAttachment;
  localPath: string;
}

export type ChatListedAttachment =
  | {
      kind: "file";
      id: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      kind: "image";
      id: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      width?: number;
      height?: number;
    };

export interface ListChatAttachmentsRequest {
  conversationId: string;
}

export interface ListChatAttachmentsResult {
  attachments: ChatListedAttachment[];
}

/** Where a picture is shown: the whole chat's Attachments, its main timeline, one member's session, or a thread. */
export type ChatPictureFeed =
  | { kind: "chat" }
  | { kind: "main" }
  | { kind: "member"; participantId: string }
  | { kind: "thread"; rootMessageId: string };

export interface ListChatFeedPicturesRequest {
  conversationId: string;
  feed: ChatPictureFeed;
}

/** One picture of a feed, with the message it is in: whose and from when. */
export interface ChatFeedPicture extends Pick<ChatMessage, "role" | "participantId" | "participantLabel" | "createdAt"> {
  id: string;
  filename: string;
}

export interface ExportChatAttachmentRequest {
  attachmentId: string;
  targetPath: string;
  overwrite?: boolean;
}

export interface ExportChatAttachmentResult {
  attachment: Omit<ChatImageAttachment, "storageKey"> | Omit<ChatFileAttachment, "storageKey">;
  targetPath: string;
  sizeBytes: number;
  overwrite: boolean;
}

export interface RespondToChatMentionsRequest {
  conversationId: string;
  sourceMessageId: string;
  targetParticipantIds: string[];
  approve: boolean;
  continueRequester?: boolean;
  runId?: string;
}

export interface RespondToChatChoiceRequest {
  conversationId: string;
  sourceMessageId: string;
  choiceId: string;
  cancel?: boolean;
  selectedOptionId?: string;
  customAnswer?: string;
  note?: string;
  /** What she attached, as she picked it here (`inputs`), or among the chat's files already. */
  inputs?: AttachedInputs;
  attached?: Attached;
  runId?: string;
}

export interface RespondToChatAppToolApprovalRequest {
  conversationId: string;
  approvalId: string;
  approve: boolean;
  scope?: ChatAppToolApprovalScope;
  draftOverride?: ChatAppToolApprovalRequest;
  codexDecisionId?: string;
  /** Claude Code's plan approval: the row she picked and her words. */
  planDecision?: Given<ChatClaudePlanDecision>;
  /** A question card: her answers, by question id (unchecked here; the
   *  card's owner checks them against its questions). */
  questionAnswers?: GivenAnswers;
  /** A question card declined because the User wrote to its member instead
   *  (that message): as the CLI's Esc, her message goes to the member. */
  declinedByMessageId?: string;
  /** The chat's main session answers, not the User (app_chat_answer_approval). */
  answeredBy?: ChatApprovalAnsweredBy;
  /** A connector sign-in finished away from the member's computer: the
   *  address the browser was sent back to, for the member's CLI to take
   *  (src/shared/connectorSignIn.ts, signInReturnAddress). */
  signInCallbackUrl?: string;
}
