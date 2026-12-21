import type { SubagentProviderChange, ChatProviderKind, ChatAppToolApprovalRequest, ChatClaudePlanDecision, ChatUserQuestionAnswers, ChatAppToolApprovalScope, ChatFileInput, ChatImageInput, ChatMessage, ChatParticipantConfig, ChatSkillMention, Conversation, RepoFileMention, ChatProviderSwitchCheck, ProviderSwitchTarget, SwitchChatParticipantProviderRequest } from "../../shared/types";
import type { StartChatAccordOptions } from "./new-chat-start";
import type { ChatParticipantRuntimePatch } from "./chat-action-helpers";

export interface ForkToNewChatOptions {
  /** Opens a chat as the sidebar does, from the notice of a fork made after
   *  she went to another chat or screen. */
  openChat?: (conversationId: string) => void;
  /** The chat forked from, as read, when it is not the open one: a refusal
   *  is worded by it. */
  source?: Pick<Conversation, "metadata" | "messages">;
  /** Fork from here: the message the copy is cut at. */
  messageId?: string;
  /** Fork from here under a User's message: left unsent in the new chat's
   *  composer, with what she attached (fork-message-draft.ts). */
  draft?: ChatMessage;
}

export interface ChatActions {
  startChat: (options?: StartChatOptions) => Promise<boolean>;
  renameChatConversation: (title: string) => Promise<boolean>;
  setChatArchived: (conversationId: string, archived: boolean) => Promise<void>;
  setChatPinned: (conversationId: string, pinned: boolean) => Promise<void>;
  deleteChatConversation: (conversationId: string) => Promise<void>;
  sendChatMessage: (options?: SendChatMessageOptions) => Promise<boolean>;
  respondToChatMentions: (sourceMessageId: string, targetParticipantIds: string[], approve: boolean, continueRequester?: boolean) => Promise<void>;
  toggleChatReaction: (messageId: string, emoji: string) => Promise<void>;
  dismissTurnFinishedNote: (messageId: string) => Promise<void>;
  respondToChatChoice: (sourceMessageId: string, choiceId: string, response: ChatChoiceResponse) => Promise<void>;
  addChatParticipant: () => Promise<void>;
  addSavedChatParticipant: (config: ChatParticipantConfig) => Promise<void>;
  /** + on a CLI's row in the side panel's Agents: a member on it that waits for her. */
  addChatAgentMember: (kind: ChatProviderKind) => Promise<boolean>;
  updateChatParticipantRuntime: (participantId: string, patch: ChatParticipantRuntimePatch) => Promise<boolean>;
  checkChatProviderSwitch: (participantId: string, targets: ProviderSwitchTarget[]) => Promise<ChatProviderSwitchCheck>;
  switchChatParticipantProvider: (participantId: string, target: ProviderSwitchTarget, generation: number, inserts?: SwitchChatParticipantProviderRequest["inserts"]) => Promise<boolean>;
  /** A change to the open chat's sub-agents (side panel), for it or its project. */
  updateChatSubagentProviders: (change: SubagentProviderChange) => Promise<boolean>;
  removeChatParticipant: (participantId: string) => Promise<void>;
  compactChatParticipant: (participantId: string, options?: ChatRunScopeOptions) => Promise<boolean>;
  restartChatParticipant: (participantId: string, stopBackgroundTasks?: boolean) => Promise<boolean>;
  /** Fork to new chat: a new chat whose main session is a copy of this member. */
  forkChatParticipantToNewChat: (participantId: string, options?: ForkToNewChatOptions) => Promise<boolean>;
  /** The same for a member of any chat, open or not. */
  forkChatToNewChat: (conversationId: string, participantId: string, options?: ForkToNewChatOptions) => Promise<boolean>;
  startChatAccord: (options: StartChatAccordOptions) => Promise<boolean>;
  respondToChatAppToolApproval: RespondToChatAppToolApproval;
}

/** Her answer to a card a member raised: approve or deny it, with what the
 *  card carries (its scope, an edited request, a CLI's decision, a plan
 *  decision, question answers, a sign-in callback). */
export type RespondToChatAppToolApproval = (
  approvalId: string,
  approve: boolean,
  scope?: ChatAppToolApprovalScope,
  draftOverride?: ChatAppToolApprovalRequest,
  codexDecisionId?: string,
  planDecision?: ChatClaudePlanDecision,
  questionAnswers?: ChatUserQuestionAnswers,
  signInCallbackUrl?: string
) => Promise<void>;

export interface SendChatMessageOptions extends ChatRunScopeOptions {
  content?: string;
  skillMentions?: ChatSkillMention[];
  repoFileMentions?: RepoFileMention[];
  imageAttachments?: ChatImageInput[];
  fileAttachments?: ChatFileInput[];
  /** Exactly these members (a member's session panel, or the sessions
   *  view's main composer to the main session). */
  targetParticipantIds?: string[];
  /** Sent from the main composer: its draft is this message's. */
  fromMainComposer?: boolean;
}

export interface StartChatOptions {
  content?: string;
  skillMentions?: ChatSkillMention[];
  repoFileMentions?: RepoFileMention[];
  imageAttachments?: ChatImageInput[];
  fileAttachments?: ChatFileInput[];
  /** New chat's Accord window: the chat starts with this Accord, led by its
   *  main session, instead of the draft (which stays). */
  accord?: Omit<StartChatAccordOptions, "facilitatorParticipantId" | "targetParticipantIds">;
}

export interface ChatRunScopeOptions {
  threadId?: string;
  parentMessageId?: string;
  chatThreadRootId?: string;
}

export type { StartChatAccordOptions };

export type ChatChoiceResponse = { cancel?: boolean; selectedOptionId?: string; customAnswer?: string; note?: string };
