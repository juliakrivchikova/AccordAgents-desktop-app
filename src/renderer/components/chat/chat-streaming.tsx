import { memo, useContext, useMemo } from "react";

import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { ReplyText } from "../comments/reply-text";
import { ChatTime, ChatTimeHint } from "./chat-time";
import { formatWorkedDuration } from "../../../shared/timeWords";
import { useStreamingElapsedSeconds } from "./chat-worked-row";
import type { ChatAgentActivityEvent } from "../../../shared/types";
import {
  chatActivityEventsForSegment,
  chatInlineTranscriptBlocks,
  chatInlineTranscriptParts,
  type ChatProcessingTranscriptView,
  type ChatTranscriptSegment
} from "../../../shared/processingTranscript";
import { activityGroupKey, ChatInlineActivityEvent, ChatInlineActivityGroup } from "./chat-inline-activity";
import type { ChatThinkingRow } from "./chat-conversation-progress";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";
import { ChatLiveSteps } from "./chat-live-steps";
import { ChatMembersWaitingForUserContext, runWaitsForUser } from "./use-chat-work-held";
import { SESSIONS_WORK_STATUS_LABELS } from "../../../shared/mainSessionView";

const NO_EVENTS: ChatAgentActivityEvent[] = [];

export const ChatThinkingRowItem = memo(function ChatThinkingRowItem({ row }: { row: ChatThinkingRow }): JSX.Element {
  useLocale();
  // Its run waits for the User's answer on her card: it says so, still (the
  // User, 2026-12-03: held is waiting, not working).
  const held = runWaitsForUser(useContext(ChatMembersWaitingForUserContext), row.participantId, row.startedAt);
  return (
    <div className="chat-thinking-row" aria-live="polite" data-waiting={held ? "true" : undefined}>
      <div className="chat-thinking-primary">
        <strong>{row.participantLabel}</strong>
        {held ? <span>{t(SESSIONS_WORK_STATUS_LABELS.waiting)}</span> : <span className="streaming-status-label">{t("Thinking")}</span>}
      </div>
      {/* Its steps folded into the one live line, as in a running reply (the User, 2026-11-27). */}
      <ChatLiveSteps events={row.activityEvents ?? NO_EVENTS} fallback={row.activity && !/^thinking\b/i.test(row.activity) ? row.activity : undefined} />
    </div>
  );
});

export const StreamingMessageContent = memo(function StreamingMessageContent(props: {
  activityDisclosure: ChatActivityDisclosureState;
  content?: string;
  activity?: string;
  activityEvents?: ChatAgentActivityEvent[];
  /** Where a run on a machine stands, as the machine reported it. */
  statusLabel?: string;
  /** The reply's live step line is above (ChatLiveSteps): it says what the
   *  member is doing, so no status line here. */
  stepShown?: boolean;
}): JSX.Element {
  useLocale();
  const hasContent = Boolean(props.content?.trim());
  const activity = props.activity && props.activity !== (props.statusLabel || "Thinking") && !props.stepShown ? props.activity : undefined;
  // Once the member is writing, its text and live command line show the work, so the status line
  // goes. The reply's running time is in the message header, next to the member's status.
  const showStatus = !hasContent && !props.stepShown;
  return (
    <div className="streaming-message-content" aria-live="polite">
      {showStatus && (
        <div className={`streaming-message-thinking ${hasContent ? "is-compact" : ""}`}>
          <span className="streaming-status-label">{props.statusLabel ? tMessage(props.statusLabel) : t("Thinking")}</span>
        </div>
      )}
      {hasContent && (
        <StreamingMarkdownText
          activityDisclosure={props.activityDisclosure}
          content={props.content ?? ""}
          activityEvents={props.activityEvents ?? NO_EVENTS}
        />
      )}
      {!hasContent && props.activityEvents && props.activityEvents.length > 0 && (
        <ChatInlineTranscript
          activityDisclosure={props.activityDisclosure}
          content=""
          activityEvents={props.activityEvents}
          liveTail
        />
      )}
      {!hasContent && activity && !props.activityEvents?.length && <div className="streaming-message-activity">{activity}</div>}
    </div>
  );
});

export const ChatInlineTranscript = memo(function ChatInlineTranscript(props: {
  activityDisclosure: ChatActivityDisclosureState;
  content: string;
  activityEvents: ChatAgentActivityEvent[];
  segment?: ChatTranscriptSegment;
  /** The run is still streaming and nothing follows this transcript, so a trailing activity group is in progress. */
  liveTail?: boolean;
}): JSX.Element | null {
  useLocale();
  const blocks = chatInlineTranscriptBlocks(chatInlineTranscriptParts(props.content, props.activityEvents, props.segment));
  if (blocks.length === 0) {
    return null;
  }
  // The final text, which its steps may cut into stretches, or what stood before it in the turn (ReplyCommentPlace.part).
  const turnPart = props.segment && props.segment.key !== "final" ? props.segment.key : undefined;
  const isStretch = !turnPart && blocks.filter(({ kind }) => kind === "text").length > 1;
  return (
    <div className="chat-inline-transcript">
      {blocks.map((block, index) => block.kind === "text" ? (
        <ReplyText content={block.text} part={turnPart && `${turnPart} ${index}`} isStretch={isStretch} key={`text-${index}`} />
      ) : block.kind === "activity" ? (
        <ChatInlineActivityEvent activityDisclosure={props.activityDisclosure} event={block.event} key={block.event.id} />
      ) : (
        <ChatInlineActivityGroup
          activityDisclosure={props.activityDisclosure}
          events={block.events}
          live={Boolean(props.liveTail) && index === blocks.length - 1}
          key={activityGroupKey(block.events)}
        />
      ))}
    </div>
  );
});

export const ChatExpandedProcessingTranscript = memo(function ChatExpandedProcessingTranscript(props: {
  activityDisclosure: ChatActivityDisclosureState;
  view: ChatProcessingTranscriptView;
  activityEvents: ChatAgentActivityEvent[];
}): JSX.Element {
  useLocale();
  return (
    <>
      {props.view.notices.length > 0 && (
        <div className="chat-processing-transcript-notices">
          {props.view.notices.map((notice) => <span key={notice}>{tMessage(notice)}</span>)}
        </div>
      )}
      {props.view.leadingSegments.length > 0 && (
        <div className="chat-processing-expanded-prefix">
          {props.view.leadingSegments.map((segment) => (
            <ChatInlineTranscript
              activityDisclosure={props.activityDisclosure}
              content={segment.content}
              activityEvents={props.activityEvents}
              segment={segment}
              key={segment.key}
            />
          ))}
        </div>
      )}
      {props.view.renderFinalContent && props.view.finalSegment && (
        chatActivityEventsForSegment(props.activityEvents, props.view.finalSegment).length > 0 ? (
          <ChatInlineTranscript
            activityDisclosure={props.activityDisclosure}
            content={props.view.finalSegment.content}
            activityEvents={props.activityEvents}
            segment={props.view.finalSegment}
          />
        ) : (
          <ReplyText content={props.view.finalSegment.content} />
        )
      )}
    </>
  );
});

const StreamingMarkdownText = memo(function StreamingMarkdownText(props: {
  activityDisclosure: ChatActivityDisclosureState;
  content: string;
  activityEvents: ChatAgentActivityEvent[];
}): JSX.Element {
  const { activityEvents, content } = props;
  const { completed, tail, tailOffset } = useMemo(() => splitStreamingMarkdown(content), [content]);
  // Activities before the first character of the paragraph in progress belong with the
  // completed text: they sit in the same place on screen and are usually the same run, which
  // must stay one line rather than split at the paragraph break.
  const leadEnd = tail.search(/\S/);
  const bound = tailOffset + (leadEnd < 0 ? tail.length : leadEnd);
  // The same list while the paragraph in progress grows, so the completed text is not
  // drawn again on every token.
  const completedEvents = useMemo(() => {
    const events = activityEvents.filter((event) => (event.afterContentLength ?? 0) <= bound);
    return events.length === activityEvents.length ? activityEvents : events;
  }, [activityEvents, bound]);
  const tailEvents = useMemo(() => activityEvents
    .filter((event) => (event.afterContentLength ?? 0) > bound)
    .map((event) => ({ ...event, afterContentLength: (event.afterContentLength ?? 0) - tailOffset })), [activityEvents, bound, tailOffset]);
  const showTail = Boolean(tail.trim()) || tailEvents.length > 0;
  return (
    <div className="streaming-message-text">
      {(completed || completedEvents.length > 0) && (
        <ChatInlineTranscript
          activityDisclosure={props.activityDisclosure}
          content={completed}
          activityEvents={completedEvents}
          liveTail={!showTail}
        />
      )}
      {showTail && (
        <StreamingTailTranscript
          activityDisclosure={props.activityDisclosure}
          content={tail}
          activityEvents={tailEvents}
        />
      )}
      {!showTail && <span className="streaming-caret" aria-hidden="true" />}
    </div>
  );
});

const StreamingTailTranscript = memo(function StreamingTailTranscript(props: {
  activityDisclosure: ChatActivityDisclosureState;
  content: string;
  activityEvents: ChatAgentActivityEvent[];
  segment?: ChatTranscriptSegment;
}): JSX.Element {
  const blocks = chatInlineTranscriptBlocks(chatInlineTranscriptParts(props.content, props.activityEvents, props.segment));
  const lastBlock = blocks[blocks.length - 1];
  return (
    <div className="streaming-tail-transcript">
      {blocks.map((block, index) => block.kind === "text" ? (
        <div className="streaming-message-tail" key={`text-${index}`}>
          {block.text}
          {index === blocks.length - 1 && <span className="streaming-caret" aria-hidden="true" />}
        </div>
      ) : block.kind === "activity" ? (
        <ChatInlineActivityEvent activityDisclosure={props.activityDisclosure} event={block.event} key={block.event.id} />
      ) : (
        <ChatInlineActivityGroup
          activityDisclosure={props.activityDisclosure}
          events={block.events}
          live={index === blocks.length - 1}
          key={activityGroupKey(block.events)}
        />
      ))}
      {lastBlock?.kind !== "text" && <span className="streaming-caret" aria-hidden="true" />}
    </div>
  );
});

function splitStreamingMarkdown(content: string): { completed: string; tail: string; tailOffset: number } {
  const normalized = content.replace(/\r\n/g, "\n");
  const splitIndex = normalized.lastIndexOf("\n\n");
  if (splitIndex < 0) {
    return { completed: "", tail: normalized, tailOffset: 0 };
  }
  let tailOffset = splitIndex + 2;
  while (normalized[tailOffset] === "\n") {
    tailOffset += 1;
  }
  return {
    completed: normalized.slice(0, splitIndex).trimEnd(),
    tail: normalized.slice(tailOffset),
    tailOffset
  };
}

/** The message header's time: a running reply shows how long it has been running, ticking every
 * second in the same "1m 5s" form as "Worked for" so it never reads as a clock time; any other
 * message shows when it was sent. The tooltip of both is the full date and time it was sent. */
export const ChatMessageWhen = memo(function ChatMessageWhen(props: {
  createdAt: string;
  runningSince?: string;
}): JSX.Element {
  useLocale();
  if (props.runningSince) {
    return <ChatMessageElapsed startedAt={props.runningSince} sentAt={props.createdAt} />;
  }
  return <ChatTime className="message-when" at={props.createdAt} />;
});

function ChatMessageElapsed(props: { startedAt: string; sentAt: string }): JSX.Element {
  useLocale();
  const elapsedSeconds = useStreamingElapsedSeconds(props.startedAt);
  return <ChatTimeHint at={props.sentAt}><span className="message-when is-elapsed">{t(formatWorkedDuration(elapsedSeconds * 1000))}</span></ChatTimeHint>;
}
