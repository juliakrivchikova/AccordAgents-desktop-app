import { memo, useMemo, type ComponentProps } from "react";

import type {
  AgentContextUsage,
  AgentRunProgress,
  AppSettings,
  ChatAppToolApproval,
  ChatAppToolApprovalRequest,
  ChatClaudePlanDecision,
  ChatUserQuestionAnswers,
  ChatAppToolApprovalScope,
  ChatParticipant,
  ChatMessage,
  ChatParticipantRequestBatch,
  ChatParticipantSession
} from "../../../shared/types";
import { TimelineLoadMoreRow } from "../conversation/timeline-primitives";
import type { ParticipantCompactHandler } from "../content/participant-hover-card";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import type { ChatTimelineRow } from "./chat-conversation-data";
import {
  contextUsageForMessage,
  sessionIdForMessage
} from "./chat-conversation-data";
import { ChatMessageItem, type ChatChoiceResponse } from "./chat-message-item";
import type { ChatThreadSummary } from "./chat-thread-data";
import type { ChatParticipantRosterStatus } from "./chat-participant-menu";
import { ChatThinkingRowItem } from "./chat-streaming";
import { ChatSessionsTimelineRow, type ChatSessionsTimelineContext } from "./chat-sessions-timeline-row";
import { unmeasuredRowClip } from "./chat-timeline-row-clip";
import { isScrollKey } from "./chat-timeline-follow";
import { useChatTimelineItems, type ChatTimelineViewport } from "./chat-timeline-virtualizer";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

type ThreadSummaryMap = Map<string, ChatThreadSummary>;
type ChatMessageItemProps = ComponentProps<typeof ChatMessageItem>;

/** What every message row of the timeline gets alike. */
type ChatRowShared = Omit<ChatMessageItemProps,
  "message" | "contextUsage" | "sessionId" | "selected" | "replyCount" | "replyPreviewMessages" | "latestReplyAt" |
  "hasContinuationReply" | "inferredParticipantRequests" | "liveProgress" | "appToolApprovals">;

// The virtualizer's state lives here, not in the chat view: a scroll step draws
// the timeline and the rows it brings into view, not the whole view.
export const ChatConversationTimeline = memo(function ChatConversationTimeline(props: {
  activityDisclosure: ChatActivityDisclosureState;
  conversationId: string;
  contextUsageByParticipant: Map<string, AgentContextUsage>;
  continuedMentionRequestIds: Set<string>;
  hasOlderMessages: boolean;
  inferredParticipantRequestsByTrigger: Map<string, ChatParticipantRequestBatch[]>;
  isRunning: boolean;
  liveProgressById: Map<string, AgentRunProgress>;
  olderMessagesLoading: boolean;
  onApproveMentions: (sourceMessageId: string, targetParticipantIds: string[], continueRequester: boolean) => void;
  onCompactParticipant: ParticipantCompactHandler;
  onLoadOlderMessages: () => void;
  onOpenThread: (messageId: string) => void;
  onRejectMentions: (sourceMessageId: string, targetParticipantIds: string[]) => void;
  onRespondToAppToolApproval: (
    approvalId: string,
    approve: boolean,
    scope?: ChatAppToolApprovalScope,
    draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string,
    planDecision?: ChatClaudePlanDecision,
    questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string
  ) => Promise<void>;
  onRespondToChoice: (sourceMessageId: string, choiceId: string, response: ChatChoiceResponse) => void | Promise<void>;
  onScroll: () => void;
  onScrollIntent: () => void;
  onStopRun?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onDismissTurnFinishedNote?: (messageId: string) => void;
  participantStatusById: ReadonlyMap<string, ChatParticipantRosterStatus>;
  participants: ChatParticipant[];
  approvalsByMessageId: ReadonlyMap<string, ChatAppToolApproval[]>;
  pendingApprovalRows: ChatAppToolApproval[];
  rows: ChatTimelineRow[];
  /** The sessions view: rows without avatars or threads, task cards. */
  sessions?: ChatSessionsTimelineContext;
  selectedThreadRootId?: string;
  sessionsByParticipant: Map<string, ChatParticipantSession>;
  settings: AppSettings;
  submittingApprovalIds: ReadonlySet<string>;
  submittingChoiceIds: ReadonlySet<string>;
  threadSummaries: ThreadSummaryMap;
  viewport: ChatTimelineViewport;
}): JSX.Element {
  const virtualItems = useChatTimelineItems(props.viewport);
  const { virtualizer } = props.viewport;
  const shared = useMemo<ChatRowShared>(() => ({
    activityDisclosure: props.activityDisclosure,
    conversationId: props.conversationId,
    participants: props.participants,
    participantStatusById: props.participantStatusById,
    busy: props.isRunning,
    submittingChoiceIds: props.submittingChoiceIds,
    savedParticipants: props.settings.chatParticipantConfigs,
    cliProviderHosts: props.settings.cliProviderHosts,
    roles: props.settings.chatRoleConfigs,
    submittingApprovalIds: props.submittingApprovalIds,
    onOpenThread: props.onOpenThread,
    onApproveMentions: props.onApproveMentions,
    onRejectMentions: props.onRejectMentions,
    onRespondToChoice: props.onRespondToChoice,
    onToggleReaction: props.onToggleReaction,
    onDismissTurnFinishedNote: props.onDismissTurnFinishedNote,
    onCompactParticipant: props.onCompactParticipant,
    onStopRun: props.onStopRun,
    onSendNow: props.onSendNow,
    onRespondToAppToolApproval: props.onRespondToAppToolApproval
  }), [
    props.activityDisclosure, props.conversationId, props.participants, props.participantStatusById, props.isRunning,
    props.submittingChoiceIds, props.settings.chatParticipantConfigs, props.settings.cliProviderHosts, props.settings.chatRoleConfigs,
    props.submittingApprovalIds, props.onOpenThread, props.onApproveMentions, props.onRejectMentions, props.onRespondToChoice,
    props.onToggleReaction, props.onDismissTurnFinishedNote, props.onCompactParticipant, props.onStopRun, props.onSendNow,
    props.onRespondToAppToolApproval
  ]);
  return (
    <div
      className={`chat-timeline virtual-timeline ${props.pendingApprovalRows.length > 0 ? "has-approvals" : ""}`}
      ref={props.viewport.timelineRef}
      onKeyDown={(event) => {
        if (isScrollKey(event.key)) {
          props.onScrollIntent();
        }
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          props.onScrollIntent();
        }
      }}
      onScroll={props.onScroll}
      // A drag with the button held (selecting text past the edge) scrolls too.
      onPointerMove={(event) => {
        if (event.buttons !== 0) {
          props.onScrollIntent();
        }
      }}
      onTouchMove={props.onScrollIntent}
      onWheel={props.onScrollIntent}
    >
      <div className="virtual-timeline-inner" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {virtualItems.map((virtualItem) => {
          const row = props.rows[virtualItem.index];
          if (!row) {
            return null;
          }
          return (
            <div
              className="virtual-timeline-item"
              data-index={virtualItem.index}
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              style={{ transform: `translateY(${virtualItem.start}px)`, ...unmeasuredRowClip(virtualizer, virtualItem) }}
            >
              {row.type === "load-older" ? (
                <TimelineLoadMoreRow
                  loading={props.olderMessagesLoading}
                  disabled={!props.hasOlderMessages || props.olderMessagesLoading}
                  onClick={props.onLoadOlderMessages}
                />
              ) : row.type === "thinking" ? (
                <ChatThinkingRowItem row={row.row} />
              ) : row.type === "approval" ? (
                <ChatAppToolApprovalList
                  approvals={[row.approval]}
                  participants={props.participants}
                  savedParticipants={props.settings.chatParticipantConfigs}
                  cliProviderHosts={props.settings.cliProviderHosts}
                  roles={props.settings.chatRoleConfigs}
                  submittingIds={props.submittingApprovalIds}
                  onRespond={props.onRespondToAppToolApproval}
                />
              ) : (
                <ChatTimelineMessageRow
                  shared={shared}
                  sessions={props.sessions}
                  message={row.message}
                  contextUsage={contextUsageForMessage(row.message, props.contextUsageByParticipant)}
                  sessionId={sessionIdForMessage(row.message, props.sessionsByParticipant)}
                  selected={row.message.id === props.selectedThreadRootId}
                  thread={props.threadSummaries.get(row.message.id)}
                  hasContinuationReply={props.continuedMentionRequestIds.has(row.message.id)}
                  inferredParticipantRequests={props.inferredParticipantRequestsByTrigger.get(row.message.id)}
                  liveProgress={props.liveProgressById.get(row.message.id)}
                  appToolApprovals={props.approvalsByMessageId.get(row.message.id)}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className={`chat-app-tool-approval-slot ${props.pendingApprovalRows.length > 0 ? "has-approvals" : ""}`}>
        {props.pendingApprovalRows.length > 0 && (
          <ChatAppToolApprovalList
            approvals={props.pendingApprovalRows}
            participants={props.participants}
            savedParticipants={props.settings.chatParticipantConfigs}
            cliProviderHosts={props.settings.cliProviderHosts}
            roles={props.settings.chatRoleConfigs}
            submittingIds={props.submittingApprovalIds}
            onRespond={props.onRespondToAppToolApproval}
          />
        )}
      </div>
    </div>
  );
});
ChatConversationTimeline.displayName = "ChatConversationTimeline";

interface ChatMessageRowProps {
  shared: ChatRowShared;
  sessions?: ChatSessionsTimelineContext;
  message: ChatMessage;
  contextUsage?: AgentContextUsage;
  sessionId?: string;
  selected: boolean;
  thread?: ChatThreadSummary;
  hasContinuationReply: boolean;
  inferredParticipantRequests?: ChatParticipantRequestBatch[];
  liveProgress?: AgentRunProgress;
  appToolApprovals?: ChatAppToolApproval[];
}

// Drawn again only when its own message or what it shows of the chat changes.
const ChatTimelineMessageRow = memo(function ChatTimelineMessageRow({ shared, sessions, thread, ...row }: ChatMessageRowProps): JSX.Element {
  const itemProps: ChatMessageItemProps = {
    ...shared,
    ...row,
    replyCount: thread?.countedReplies.length ?? 0,
    replyPreviewMessages: thread?.countedReplies,
    latestReplyAt: thread?.latestReplyAt
  };
  return sessions
    ? <ChatSessionsTimelineRow itemProps={itemProps} context={sessions} />
    : <ChatMessageItem {...itemProps} />;
});
ChatTimelineMessageRow.displayName = "ChatTimelineMessageRow";
