import { useMemo } from "react";
import { ChatAccordLaunchCard } from "./chat-accord-launch-card";
import { ChatExpandedProcessingTranscript, ChatInlineTranscript } from "./chat-streaming";
import { ChatInterimPostList, StreamingContentWithInterimPosts } from "./chat-interim-posts";
import { ReplyText } from "../comments/reply-text";
import { SentComments } from "../comments/sent-comments";
import { MarkdownText } from "../content/markdown-text";
import { ChatDelegationRows } from "./chat-delegation-fold";
import { ChatSessionsRunningReply } from "./chat-sessions-activity";
import { ChatPlanCard } from "./chat-plan-card";
import { ChatStepsFold } from "./chat-live-steps";
import { ChatReplyCardList } from "./chat-reply-cards";
import { machineWaitOf } from "./chat-machine-wait";
import type { ChatMessageItemProps } from "./chat-message-item-props";
import type { ChatMessageDerived } from "./chat-message-derived";

export function ChatMessageContent({ props, d }: {
  props: ChatMessageItemProps;
  d: ChatMessageDerived;
}): JSX.Element {
  const { message } = props;
  const {
    accordLaunch, processingTranscriptOpen, isStreaming, heldForUser, displayContent,
    streamedRemoteRunStatus, streamedContent, repliedRows, liveSplit, streamingStartedAt, streamedActivity,
    livePlan, finishedPlan, interimPosts, allImageAttachments, activityEvents, placedActivityEvents, liveActivityEvents,
    placedStreamedActivityEvents,
    processingTranscriptView, queuedBehind, hasProcessingTranscript, foldSteps, sessionsTurn,
    continued, sessions, handledMemberIds
  } = d;
  const machineWait = machineWaitOf(message, d);
  // An imported thread came from this desktop's CLI store. A live reply
  // may name a file on another machine, even at the same absolute path.
  const origin = d.participant?.importOrigin;
  const importedCodexReply = message.role === "participant" && origin?.kind === "codex-cli"
    && Date.parse(message.createdAt) < Date.parse(origin.importedAt);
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
                handledMemberIds={handledMemberIds}
                content={liveSplit ? liveSplit.turn : streamedContent}
                activityEvents={liveActivityEvents}
                statusLabel={repliedRows && streamedContent?.trim() ? undefined : streamedRemoteRunStatus?.label}
                machineWait={machineWait}
                posts={interimPosts}
                attachments={allImageAttachments}
                conversationId={props.conversationId}
                foldSteps={foldSteps}
                waitingForUser={heldForUser}
                plan={livePlan}
                tasks={runningTasks}
              />
            ) : isStreaming ? (
              <StreamingContentWithInterimPosts
                activityDisclosure={props.activityDisclosure}
                content={streamedContent}
                activity={streamedActivity}
                activityEvents={placedStreamedActivityEvents}
                statusLabel={streamedRemoteRunStatus?.label}
                machineWait={machineWait}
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
                {hasProcessingTranscript && processingTranscriptOpen && processingTranscriptView && !sessionsTurn && !repliedRows ? (
                  <ChatExpandedProcessingTranscript
                    activityDisclosure={props.activityDisclosure}
                    view={processingTranscriptView}
                    activityEvents={placedActivityEvents}
                  />
                ) : accordLaunch ? (
                  <ChatAccordLaunchCard card={accordLaunch} participants={props.participants} />
                ) : message.role === "user" && message.metadata?.comments ? (
                  <SentComments conversationId={props.conversationId} comments={message.metadata.comments} />
                ) : continued && !sessions && activityEvents.length > 0 ? (
                  // The classic view's part its turn went on from: "N steps ›", which opens to its steps between its words.
                  <ChatStepsFold count={activityEvents.length} folded={<><ChatReplyCardList events={placedActivityEvents} /><ReplyText content={displayContent} /></>}>
                    <ChatInlineTranscript activityDisclosure={props.activityDisclosure} content={displayContent} activityEvents={placedActivityEvents} />
                  </ChatStepsFold>
                ) : repliedRows ?? (
                  <>
                    {/* The classic view: its answered cards above its final text, which came after them (the sessions view has them in its fold). */}
                    {!sessions && <ChatReplyCardList events={placedActivityEvents} />}
                    {message.role === "user"
                      ? <MarkdownText content={displayContent} recognizedCommand={message.metadata?.nativeCommand?.name} />
                      : <ReplyText content={displayContent} visualizationMessageId={importedCodexReply ? message.id : undefined} />}
                  </>
                )}
              </>
            )}
          </div>
  );
}
