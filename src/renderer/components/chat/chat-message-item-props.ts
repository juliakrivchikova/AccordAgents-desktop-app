import { type ReactNode } from "react";
import type { AgentContextUsage, AgentRunProgress, ChatAppToolApproval, ChatAppToolApprovalRequest, ChatClaudePlanDecision, ChatUserQuestionAnswers, ChatAppToolApprovalScope, ChatParticipant, ChatParticipantConfig, CliProviderHost, ChatParticipantRequestBatch, ChatRoleConfig, Conversation } from "../../../shared/types";
import { type ParticipantCompactHandler } from "../content/participant-hover-card";
import type { ChatParticipantRosterStatus } from "./chat-participant-menu";
import { type SessionsReplyEntry, type SessionsTaskEntry } from "../../../shared/mainSessionView";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";
import type { ChatWaitingLine } from "./chat-waiting-message";
import type { ChatQueuedRow } from "./chat-queue";

export type ChatChoiceResponse = {
  cancel?: boolean;
  selectedOptionId?: string;
  customAnswer?: string;
  note?: string;
};

export interface ChatMessageItemProps {
  activityDisclosure: ChatActivityDisclosureState;
  message: Conversation["messages"][number];
  conversationId: string;
  participants?: ChatParticipant[];
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  contextUsage?: AgentContextUsage;
  sessionId?: string;
  busy: boolean;
  submittingChoiceIds?: ReadonlySet<string>;
  selected?: boolean;
  inThread?: boolean;
  /** The sessions view (docs/main-session.md): no avatar, no author or
   *  provider, the User's message a bubble on the right. `authorLabel` names
   *  an author there when one must be told apart (the main session in a
   *  member's session). */
  presentation?: "sessions";
  authorLabel?: string;
  /** The sessions view: the author's mark where it has no name (the main
   *  session in a member's session: its provider's logo). */
  authorMark?: ReactNode;
  /** The sessions view: the main session's tasks of this turn, shown in its
   *  "Worked for …" fold (under the reply while it is being written). */
  sessionsWork?: readonly SessionsTaskEntry[];
  /** The sessions view's main timeline: the main session's answer to a
   *  member, shown as a "Replied" row in place of its text (the text is in
   *  the member's session), live from its first token. */
  sessionsReplied?: SessionsReplyEntry;
  onOpenReply?: (entry: SessionsReplyEntry) => void;
  /** The sessions view: the User's message not taken yet, what can be done
   *  for each member that has not taken it (chatWaitingLines). */
  waiting?: readonly ChatWaitingLine[];
  /** Her message no member has taken yet: in her queue (queuedRowsOf). */
  queued?: ChatQueuedRow;
  onOpenTask?: (entry: SessionsTaskEntry) => void;
  replyCount?: number;
  replyPreviewMessages?: Conversation["messages"];
  latestReplyAt?: string;
  hasContinuationReply?: boolean;
  inferredParticipantRequests?: ChatParticipantRequestBatch[];
  liveProgress?: AgentRunProgress;
  /** The answered cards this reply's turn asked, drawn inside it where they
   *  were asked (shared/replyCards.ts). */
  replyCards?: readonly ChatAppToolApproval[];
  savedParticipants?: ChatParticipantConfig[];
  cliProviderHosts?: CliProviderHost[];
  roles?: ChatRoleConfig[];
  submittingApprovalIds?: ReadonlySet<string>;
  onOpenThread?: (messageId: string) => void;
  onApproveMentions: (sourceMessageId: string, targetParticipantIds: string[], continueRequester: boolean) => void;
  onRejectMentions: (sourceMessageId: string, targetParticipantIds: string[]) => void;
  onRespondToChoice: (sourceMessageId: string, choiceId: string, response: ChatChoiceResponse) => void | Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => void;
  /** Takes a turn-finished note away (its cross). */
  onDismissTurnFinishedNote?: (messageId: string) => void;
  onCompactParticipant?: ParticipantCompactHandler;
  onStopRun?: (runId: string) => void;
  /** Send now on a message waiting behind the running reply `runId` (the
   *  CLI's send-now), the one waiting as `waitingRunId`, or every one. */
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  onRespondToAppToolApproval?: (
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string
  ) => Promise<void>;
}
