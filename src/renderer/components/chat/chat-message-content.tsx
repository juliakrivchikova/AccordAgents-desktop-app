import { useMemo } from "react";
import { ChatAccordLaunchCard } from "./chat-accord-launch-card";
import { ChatExpandedProcessingTranscript, ChatInlineTranscript } from "./chat-streaming";
import { ChatInterimPostList, StreamingContentWithInterimPosts } from "./chat-interim-posts";
import { MarkdownText } from "../content/markdown-text";
import { ChatDelegationRows } from "./chat-delegation-fold";
import { ChatSessionsRunningReply } from "./chat-sessions-activity";
import { ChatPlanCard } from "./chat-plan-card";
import { ChatStepsFold } from "./chat-live-steps";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageContent({ props, d }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
}): JSX.Element {
  const { message } = props;
  const {
    accordLaunch, processingTranscriptOpen, isStreaming, heldForUser, displayContent,
    streamedRemoteRunStatus, streamedContent, repliedRows, streamingStartedAt, streamedActivity,
    streamedActivityEvents, livePlan, finishedPlan, interimPosts, allImageAttachments, activityEvents,
    processingTranscriptView, queuedBehind, hasProcessingTranscript, foldSteps, sessionsFoldActivity,
    continued, sessions
  } = d;
  const runningTasks = useMemo(
    () => (props.sessionsWork?.length || repliedRows ? (
      <>
        {repliedRows}
        {props.sessionsWork?.length ? <ChatDelegationRows bare entries={props.sessionsWork} participants={props.participants} onOpenTask={props.onOpenTask} /> : null}
      </>
    ) : undefined),
    [props.onOpenTask, props.participants, props.sessionsWork, repliedRows]
  );
  return (
          <div className="message-content">
            {isStreaming && sessions ? (
              <ChatSessionsRunningReply
                since={queuedBehind ? undefined : streamingStartedAt}
                content={repliedRows ? "" : streamedContent}
                activityEvents={props.liveProgress?.activityEvents ?? (streamedActivityEvents.length > 0 ? streamedActivityEvents : activityEvents)}
                statusLabel={repliedRows && streamedContent?.trim() ? undefined : streamedRemoteRunStatus?.label}
                posts={interimPosts}
                attachments={allImageAttachments}
                conversationId={props.conversationId}
                foldSteps={foldSteps}
                waitingForUser={heldForUser}
                plan={repliedRows ? undefined : livePlan}
                tasks={runningTasks}
              />
            ) : isStreaming ? (
              <StreamingContentWithInterimPosts
                activityDisclosure={props.activityDisclosure}
                content={streamedContent}
                activity={streamedActivity}
                activityEvents={streamedActivityEvents}
                statusLabel={streamedRemoteRunStatus?.label}
                conversationId={props.conversationId}
                posts={interimPosts}
                attachments={allImageAttachments}
                foldSteps={foldSteps}
                plan={livePlan}
              />
            ) : (
              <>
                {!repliedRows && !accordLaunch && finishedPlan && finishedPlan.length > 0 && <ChatPlanCard plan={finishedPlan} />}
                <ChatInterimPostList conversationId={props.conversationId} posts={interimPosts} attachments={allImageAttachments} />
                {hasProcessingTranscript && processingTranscriptOpen && processingTranscriptView && !sessionsFoldActivity && !repliedRows ? (
                  <ChatExpandedProcessingTranscript
                    activityDisclosure={props.activityDisclosure}
                    view={processingTranscriptView}
                    activityEvents={activityEvents}
                  />
                ) : accordLaunch ? (
                  <ChatAccordLaunchCard card={accordLaunch} participants={props.participants} />
                ) : continued && !sessions && activityEvents.length > 0 ? (
                  // The classic view's part its turn went on from: "N steps ›", which opens to its steps between its words.
                  <ChatStepsFold count={activityEvents.length} folded={<MarkdownText content={displayContent} />}>
                    <ChatInlineTranscript activityDisclosure={props.activityDisclosure} content={displayContent} activityEvents={activityEvents} />
                  </ChatStepsFold>
                ) : repliedRows ?? (
                  <MarkdownText
                    content={displayContent}
                    recognizedCommand={message.role === "user" ? message.metadata?.nativeCommand?.name : undefined}
                  />
                )}
              </>
            )}
          </div>
  );
}
