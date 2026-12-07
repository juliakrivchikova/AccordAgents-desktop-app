import { memo, type ComponentProps, type RefObject } from "react";
import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";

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
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

type ThreadSummaryMap = Map<string, ChatThreadSummary>;

export function ChatConversationTimeline(props: {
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
    questionAnswers?: ChatUserQuestionAnswers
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
  timelineRef: RefObject<HTMLDivElement>;
  virtualItems: VirtualItem[];
  virtualizer: Virtualizer<HTMLDivElement, Element>;
}): JSX.Element {
  return (
    <div
      className={`chat-timeline virtual-timeline ${props.pendingApprovalRows.length > 0 ? "has-approvals" : ""}`}
      ref={props.timelineRef}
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
      <div className="virtual-timeline-inner" style={{ height: `${props.virtualizer.getTotalSize()}px` }}>
        {props.virtualItems.map((virtualItem) => {
          const row = props.rows[virtualItem.index];
          if (!row) {
            return null;
          }
          return (
            <div
              className="virtual-timeline-item"
              data-index={virtualItem.index}
              key={virtualItem.key}
              ref={props.virtualizer.measureElement}
              style={{ transform: `translateY(${virtualItem.start}px)`, ...unmeasuredRowClip(props.virtualizer, virtualItem) }}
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
                  sessions={props.sessions}
                  itemProps={{
                    activityDisclosure: props.activityDisclosure,
                    message: row.message,
                    conversationId: props.conversationId,
                    participants: props.participants,
                    participantStatusById: props.participantStatusById,
                    contextUsage: contextUsageForMessage(row.message, props.contextUsageByParticipant),
                    sessionId: sessionIdForMessage(row.message, props.sessionsByParticipant),
                    busy: props.isRunning,
                    submittingChoiceIds: props.submittingChoiceIds,
                    selected: row.message.id === props.selectedThreadRootId,
                    replyCount: props.threadSummaries.get(row.message.id)?.countedReplies.length ?? 0,
                    replyPreviewMessages: props.threadSummaries.get(row.message.id)?.countedReplies,
                    latestReplyAt: props.threadSummaries.get(row.message.id)?.latestReplyAt,
                    hasContinuationReply: props.continuedMentionRequestIds.has(row.message.id),
                    inferredParticipantRequests: props.inferredParticipantRequestsByTrigger.get(row.message.id),
                    liveProgress: props.liveProgressById.get(row.message.id),
                    appToolApprovals: props.approvalsByMessageId.get(row.message.id),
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
                  }}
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
}

type ChatMessageRowProps = {
  itemProps: ComponentProps<typeof ChatMessageItem>;
  sessions?: ChatSessionsTimelineContext;
};

function sameChatMessageRowProps(before: ChatMessageRowProps, after: ChatMessageRowProps): boolean {
  if (before.sessions !== after.sessions) return false;
  const left = before.itemProps;
  const right = after.itemProps;
  if (left === right) return true;
  const keys = Object.keys(left) as Array<keyof typeof left>;
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.is(left[key], right[key])) return false;
  }
  return true;
}

const ChatTimelineMessageRow = memo(function ChatTimelineMessageRow(props: ChatMessageRowProps): JSX.Element {
  return props.sessions
    ? <ChatSessionsTimelineRow itemProps={props.itemProps} context={props.sessions} />
    : <ChatMessageItem {...props.itemProps} />;
}, sameChatMessageRowProps);
ChatTimelineMessageRow.displayName = "ChatTimelineMessageRow";
