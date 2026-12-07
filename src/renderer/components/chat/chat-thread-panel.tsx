import { useMemo } from "react";
import { XIcon } from "@phosphor-icons/react";

import type {
  AgentContextUsage,
  AgentRunProgress,
  AppSettings,
  ChatAppToolApproval,
  ChatAppToolApprovalRequest,
  ChatClaudePlanDecision,
  ChatUserQuestionAnswers,
  ChatAppToolApprovalScope,
  ChatFileInput,
  ChatImageInput,
  ChatParticipant,
  ChatParticipantRequestBatch,
  ChatParticipantSession,
  ChatSkillMention,
  Conversation,
  RepoFileMention
} from "../../../shared/types";
import { Avatar } from "../avatar/avatar";
import { MentionDirectoryContext, type ParticipantCompactHandler } from "../content/participant-hover-card";
import { IconButton } from "../primitives";
import { FilePanelOriginContext } from "../files/file-panel-context";
import { avatarForChatParticipant } from "./chat-avatars";
import { ChatComposer } from "./chat-composer";
import {
  chatMentionDirectory,
  chatRoleLabel,
  contextUsageForMessage,
  sessionIdForMessage
} from "./chat-conversation-data";
import { ChatMessageItem, type ChatChoiceResponse } from "./chat-message-item";
import type { ChatParticipantRosterStatus } from "./chat-participant-menu";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";
import { threadDraftKey } from "../../app/composer-draft-store";

export function ChatThreadPanel(props: {
  activityDisclosure: ChatActivityDisclosureState;
  rootMessage: Conversation["messages"][number];
  replies: Conversation["messages"][number][];
  /** The replies the thread's count names (not a turn-finished note). */
  replyCount: number;
  participants: ChatParticipant[];
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  conversationId?: string;
  repoPath?: string;
  contextUsageByParticipant: Map<string, AgentContextUsage>;
  sessionsByParticipant: Map<string, ChatParticipantSession>;
  settings: AppSettings;
  draft: string;
  busy: boolean;
  submittingChoiceIds?: ReadonlySet<string>;
  liveProgressById: Map<string, AgentRunProgress>;
  onDraftChange: (value: string) => void;
  onSend: (
    repoFileMentions?: RepoFileMention[],
    imageAttachments?: ChatImageInput[],
    skillMentions?: ChatSkillMention[],
    content?: string,
    fileAttachments?: ChatFileInput[]
  ) => boolean | void | Promise<boolean | void>;
  onClose: () => void;
  onApproveMentions: (sourceMessageId: string, targetParticipantIds: string[], continueRequester: boolean) => void;
  onRejectMentions: (sourceMessageId: string, targetParticipantIds: string[]) => void;
  onRespondToChoice: (sourceMessageId: string, choiceId: string, response: ChatChoiceResponse) => void | Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onDismissTurnFinishedNote?: (messageId: string) => void;
  onCompactParticipant: ParticipantCompactHandler;
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  continuedMentionRequestIds: Set<string>;
  inferredParticipantRequestsByTrigger: Map<string, ChatParticipantRequestBatch[]>;
  approvalsByMessageId: ReadonlyMap<string, ChatAppToolApproval[]>;
  submittingApprovalIds: ReadonlySet<string>;
  onRespondToAppToolApproval: (
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers
  ) => Promise<void>;
}): JSX.Element {
  const mentionDirectory = useMemo(
    () => chatMentionDirectory(props.participants, props.settings.chatRoleConfigs, props.sessionsByParticipant, props.contextUsageByParticipant),
    [props.participants, props.settings.chatRoleConfigs, props.sessionsByParticipant, props.contextUsageByParticipant]
  );
  const replyLabel = `${props.replyCount} ${props.replyCount === 1 ? "reply" : "replies"}`;
  // Stable, so file links and images in the thread do not re-render on every chat update.
  const origin = useMemo(() => ({ threadRootId: props.rootMessage.id }), [props.rootMessage.id]);
  return (
    <MentionDirectoryContext.Provider value={mentionDirectory}>
    <FilePanelOriginContext.Provider value={origin}>
    <section className="chat-thread-panel" aria-label="Chat thread" data-testid="chat-thread-panel">
      <header className="thread-panel-head chat-thread-head" data-titlebar>
        <div>
          <h2>Thread</h2>
        </div>
        <div className="thread-panel-actions">
          <IconButton icon={XIcon} label="Close thread" tooltip="Close thread" onClick={props.onClose} />
        </div>
      </header>
      <div className="chat-thread-body">
        <ChatMessageItem
          activityDisclosure={props.activityDisclosure}
          message={props.rootMessage}
          conversationId={props.conversationId ?? ""}
          participants={props.participants}
          participantStatusById={props.participantStatusById}
          contextUsage={contextUsageForMessage(props.rootMessage, props.contextUsageByParticipant)}
          sessionId={sessionIdForMessage(props.rootMessage, props.sessionsByParticipant)}
          busy={props.busy}
          submittingChoiceIds={props.submittingChoiceIds}
          inThread
          hasContinuationReply={props.continuedMentionRequestIds.has(props.rootMessage.id)}
          inferredParticipantRequests={props.inferredParticipantRequestsByTrigger.get(props.rootMessage.id)}
          liveProgress={props.liveProgressById.get(props.rootMessage.id)}
          appToolApprovals={props.approvalsByMessageId.get(props.rootMessage.id)}
          savedParticipants={props.settings.chatParticipantConfigs}
          roles={props.settings.chatRoleConfigs}
          submittingApprovalIds={props.submittingApprovalIds}
          onApproveMentions={props.onApproveMentions}
          onRejectMentions={props.onRejectMentions}
          onRespondToChoice={props.onRespondToChoice}
          onToggleReaction={props.onToggleReaction}
          onDismissTurnFinishedNote={props.onDismissTurnFinishedNote}
          onCompactParticipant={props.onCompactParticipant}
          onStopRun={props.onStopRun}
          onSendNow={props.onSendNow}
          onRespondToAppToolApproval={props.onRespondToAppToolApproval}
        />
        {props.replies.length > 0 && (
          <div className="chat-thread-replies">
            <div className="chat-thread-divider">
              <span>{replyLabel}</span>
            </div>
            {props.replies.map((message) => (
              <ChatMessageItem
                activityDisclosure={props.activityDisclosure}
                message={message}
                conversationId={props.conversationId ?? ""}
                participants={props.participants}
                participantStatusById={props.participantStatusById}
                contextUsage={contextUsageForMessage(message, props.contextUsageByParticipant)}
                sessionId={sessionIdForMessage(message, props.sessionsByParticipant)}
                busy={props.busy}
                submittingChoiceIds={props.submittingChoiceIds}
                inThread
                hasContinuationReply={props.continuedMentionRequestIds.has(message.id)}
                inferredParticipantRequests={props.inferredParticipantRequestsByTrigger.get(message.id)}
                liveProgress={props.liveProgressById.get(message.id)}
                appToolApprovals={props.approvalsByMessageId.get(message.id)}
                savedParticipants={props.settings.chatParticipantConfigs}
                roles={props.settings.chatRoleConfigs}
                submittingApprovalIds={props.submittingApprovalIds}
                onApproveMentions={props.onApproveMentions}
                onRejectMentions={props.onRejectMentions}
                onRespondToChoice={props.onRespondToChoice}
                onToggleReaction={props.onToggleReaction}
                onDismissTurnFinishedNote={props.onDismissTurnFinishedNote}
                onCompactParticipant={props.onCompactParticipant}
                onStopRun={props.onStopRun}
                onSendNow={props.onSendNow}
                onRespondToAppToolApproval={props.onRespondToAppToolApproval}
                key={message.id}
              />
            ))}
          </div>
        )}
      </div>
      <ChatComposer
        className="chat-thread-composer"
        participants={props.participants}
        savedPrompts={props.settings.chatSavedPrompts}
        conversationId={props.conversationId}
        draftKey={threadDraftKey(props.conversationId ?? "", props.rootMessage.id)}
        dictationSession={`${props.conversationId}:${props.rootMessage.id}`}
        repoPath={props.repoPath}
        draft={props.draft}
        onDraftChange={props.onDraftChange}
        onSend={props.onSend}
        isRunning={props.busy}
        placeholder="Reply @name, /name, or #path..."
        testId="chat-thread-composer"
        renderParticipantAvatar={(participant) => <Avatar className="mini-avatar" spec={avatarForChatParticipant(participant)} />}
        participantRoleLabel={(participant) => chatRoleLabel(props.settings.chatRoleConfigs, participant)}
      />
    </section>
    </FilePanelOriginContext.Provider>
    </MentionDirectoryContext.Provider>
  );
}
