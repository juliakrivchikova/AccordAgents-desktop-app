import { memo, useMemo, useState, type ReactNode } from "react";

import { MarkdownText } from "../content/markdown-text";
import { chatLiveReplyPieces } from "../../../shared/liveReplyOrder";
import { isReplyCardEvent } from "../../../shared/replyCards";
import { SESSIONS_WORK_STATUS_LABELS } from "../../../shared/mainSessionView";
import {
  chatActivityEventsForSegment,
  chatInlineTranscriptBlocks,
  chatInlineTranscriptParts,
  type ChatProcessingTranscriptView,
  type ChatTranscriptSegment
} from "../../../shared/processingTranscript";
import type { TaskPlanStep } from "../../../shared/tasks";
import type { ChatAgentActivityEvent, ChatImageAttachment, ChatInterimPost } from "../../../shared/types";
import {
  ChatSessionsActivityRows, ChatSessionsCappedRows, ChatSessionsEarlierSteps, newestActivityBlocks, SESSIONS_ACTIVITY_ROWS_MAX
} from "./chat-activity-rows";
import { ChatInterimPostBlock } from "./chat-interim-posts";
import { ChatLiveReplyPieces, ChatLiveSteps } from "./chat-live-steps";
import { ChatPlanCard } from "./chat-plan-card";
import { ChatReplyCard } from "./chat-reply-cards";
import { useStreamingElapsedSeconds } from "./chat-streaming";
import { formatWorkedDuration } from "./chat-worked-row";

/**
 * A reply's work in the sessions view, as T3 Code shows a turn in progress
 * (the User, 2026-11-21): a quiet "Working for 4s" over a hairline, then its
 * words and steps in the order they came, as Claude Code shows them (the
 * User, 2026-11-28): each run of steps folded into "N steps ›" above the
 * words that followed it, the newest run the live line at the bottom naming
 * the step in progress, shimmering (ChatStepRun; the User, 2026-11-27).
 * Opened, each step is a row: an outline icon by its kind and what it is
 * about in muted text (the thinking, the search query, the command, the
 * file). What it posts during its turn and its notices about the run stay
 * where they came. No status label, no "Thinking" word, no boxed groups.
 * Once the reply is done the same rows, with the words between them, are
 * what its "Worked for …" opens to.
 *
 * A Claude Code member's reads, searches and commands are folded as its CLI
 * folds them (`foldSteps`, claudeStepFold.ts; the User, 2026-11-25): one line
 * with the step it is at, then how many of each; it opens to their rows.
 */

/** "Working for 4s", ticking, over a hairline; "Waiting for you" while its
 *  member's turn is held up by her card (the User, 2026-12-03). */
export function ChatSessionsWorkingHeader(props: { since: string; waitingForUser?: boolean }): JSX.Element {
  if (props.waitingForUser) {
    return (
      <div className="chat-sessions-working" data-testid="chat-sessions-working" data-waiting="true" role="status">
        {SESSIONS_WORK_STATUS_LABELS.waiting}
      </div>
    );
  }
  return <ChatSessionsWorkingClock since={props.since} />;
}

function ChatSessionsWorkingClock(props: { since: string }): JSX.Element {
  const seconds = useStreamingElapsedSeconds(props.since);
  return (
    <div className="chat-sessions-working" data-testid="chat-sessions-working" role="status">
      Working for {formatWorkedDuration(seconds * 1000)}
    </div>
  );
}

/**
 * Streamed text and steps in the order they came: the text as the member's
 * words, each step a row (a run of steps is rows, never a group). While
 * `live`, a step at the very end is the current one.
 */
export const ChatSessionsTranscript = memo(function ChatSessionsTranscript(props: {
  content: string;
  activityEvents: readonly ChatAgentActivityEvent[];
  segment?: ChatTranscriptSegment;
  live?: boolean;
  /** Draw only the newest lines of steps this many
   *  (SESSIONS_ACTIVITY_ROWS_MAX); the finished fold lets the earlier ones be
   *  opened. */
  maxSteps?: number;
  expandable?: boolean;
  foldSteps?: boolean;
  /** Only the words, in order: the steps between them are left out (a
   *  finished reply's fold while closed). */
  wordsOnly?: boolean;
}): JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  const allBlocks = useMemo(() => {
    const blocks = chatInlineTranscriptBlocks(chatInlineTranscriptParts(props.content, props.activityEvents as ChatAgentActivityEvent[], props.segment));
    // The answered cards stay with the words (replyCards.ts).
    return props.wordsOnly ? blocks.filter((block) => block.kind === "text" || (block.kind === "activity" && isReplyCardEvent(block.event))) : blocks;
  }, [props.content, props.activityEvents, props.segment, props.wordsOnly]);
  const { blocks, hidden } = useMemo(
    () => props.maxSteps && !expanded ? newestActivityBlocks(allBlocks, props.maxSteps, props.foldSteps) : { blocks: allBlocks, hidden: 0 },
    [allBlocks, expanded, props.foldSteps, props.maxSteps]
  );
  if (blocks.length === 0) {
    return null;
  }
  return (
    <>
      {hidden > 0 && <ChatSessionsEarlierSteps count={hidden} onOpen={props.expandable ? () => setExpanded(true) : undefined} />}
      {blocks.map((block, index) => {
        const last = index === blocks.length - 1;
        if (block.kind === "text") {
          // Keyed by the step before it, so dropping the oldest steps does
          // not redraw every paragraph after them.
          const before = blocks[index - 1];
          const anchor = before && before.kind !== "text" ? (before.kind === "activity" ? before.event.id : before.events[before.events.length - 1]?.id) : undefined;
          return <div className="chat-sessions-activity-words" key={`text-${anchor ?? `start-${index}`}`}><MarkdownText content={block.text} /></div>;
        }
        const events = block.kind === "activity" ? [block.event] : block.events;
        return <ChatSessionsActivityRows events={events} live={props.live && last} foldSteps={props.foldSteps} key={events[0]?.id ?? `steps-${index}`} />;
      })}
    </>
  );
});

/**
 * What a finished reply's "Worked for …" opens to: the same rows its turn
 * showed while it ran (and the words it wrote between them, which its final
 * text does not repeat), its tasks after them.
 */
export function ChatSessionsFinishedActivity(props: {
  view?: ChatProcessingTranscriptView;
  activityEvents: ChatAgentActivityEvent[];
  foldSteps?: boolean;
  /** The fold closed: every text of the turn, in order, and none of the
   *  steps between them. */
  wordsOnly?: boolean;
}): JSX.Element | null {
  const { view, activityEvents, foldSteps } = props;
  if (props.wordsOnly) {
    // The User, 2026-12-13 (her words): «текст схлопывается и когда ход
    // закончен — виден только самый последний кусок, так быть не должно,
    // схлопываться должны вызовы инструментов между текстами». A finished
    // turn's closed fold hides only its tool calls: every text stays, in
    // order, for every provider. The last text is the message's own content,
    // drawn under the fold.
    // Its answered cards stay in view too, where they were asked; those
    // after its last words come right above its final text.
    const segments = view?.leadingSegments.filter((segment) => segment.content.trim() || chatActivityEventsForSegment(activityEvents, segment).some(isReplyCardEvent)) ?? [];
    const lastCards = (view ? (view.finalSegment ? chatActivityEventsForSegment(activityEvents, view.finalSegment) : []) : activityEvents).filter(isReplyCardEvent);
    if (segments.length === 0 && lastCards.length === 0) return null;
    return (
      <div className="chat-sessions-activity is-finished is-words-only" data-testid="chat-sessions-finished-words">
        {segments.map((segment) => (
          <ChatSessionsTranscript content={segment.content} activityEvents={activityEvents} segment={segment} key={segment.key} wordsOnly />
        ))}
        {lastCards.map((event) => <ChatReplyCard event={event} key={event.id} />)}
      </div>
    );
  }
  return (
    <div className="chat-sessions-activity is-finished" data-testid="chat-sessions-finished-activity">
      {view ? (
        <>
          {view.notices.map((notice) => <div className="chat-sessions-activity-notice" key={notice}>{notice}</div>)}
          {view.leadingSegments.map((segment) => (
            <ChatSessionsTranscript content={segment.content} activityEvents={activityEvents} segment={segment} key={segment.key}
              maxSteps={SESSIONS_ACTIVITY_ROWS_MAX} expandable foldSteps={foldSteps} />
          ))}
          {view.finalSegment && <ChatSessionsCappedRows events={chatActivityEventsForSegment(activityEvents, view.finalSegment)} foldSteps={foldSteps} />}
        </>
      ) : (
        <ChatSessionsCappedRows events={activityEvents} foldSteps={foldSteps} />
      )}
    </div>
  );
}

/** Whether a finished reply has steps or earlier words for its fold. */
export function sessionsReplyHasActivity(activityEvents: readonly ChatAgentActivityEvent[], view: ChatProcessingTranscriptView | undefined): boolean {
  return activityEvents.length > 0 || Boolean(view && view.leadingSegments.some((segment) => segment.content.trim()));
}

/**
 * A running reply of the sessions view: the header, then its words and its
 * steps in the order they came (the User, 2026-11-28): each run of steps
 * folded into "N steps ›" above the words that followed it, the newest run,
 * with no words after it, the live line at the bottom (ChatStepRun); its
 * notices about the run and its posts where they came; then the turn's tasks
 * (the member rows). A reply still queued has no header: it has not started.
 */
export const ChatSessionsRunningReply = memo(function ChatSessionsRunningReply(props: {
  since?: string;
  content?: string;
  activityEvents?: ChatAgentActivityEvent[];
  /** Where a run on a machine stands ("Preparing the workspace"), shown as
   *  the live line until the first step of its own. */
  statusLabel?: string;
  posts: ChatInterimPost[];
  attachments: ChatImageAttachment[];
  conversationId: string;
  tasks?: ReactNode;
  foldSteps?: boolean;
  /** Its member's turn is held up by the User's card. */
  waitingForUser?: boolean;
  plan?: readonly TaskPlanStep[];
}): JSX.Element {
  const content = props.content ?? "";
  const events = props.activityEvents ?? NO_EVENTS;
  const status = props.statusLabel?.trim();
  const showStatus = Boolean(status) && events.length === 0 && !content.trim() && !/^(thinking|running)\b/i.test(status ?? "");
  const pieces = useMemo(() => chatLiveReplyPieces(content, events, props.posts), [content, events, props.posts]);
  return (
    <div className="chat-sessions-running" data-testid="chat-sessions-running" aria-live="polite">
      {props.since && <ChatSessionsWorkingHeader since={props.since} waitingForUser={props.waitingForUser} />}
      {props.plan && props.plan.length > 0 && <ChatPlanCard plan={props.plan} live />}
      <div className="chat-sessions-activity">
        {showStatus && <ChatLiveSteps events={NO_EVENTS} fallback={status} />}
        <ChatLiveReplyPieces
          pieces={pieces}
          foldSteps={props.foldSteps}
          words={(text) => <div className="chat-sessions-activity-words"><MarkdownText content={text} /></div>}
          notice={(event) => <ChatSessionsActivityRows events={[event]} />}
          post={(post) => <ChatInterimPostBlock conversationId={props.conversationId} post={post} attachments={props.attachments} />}
        />
        {props.tasks}
      </div>
    </div>
  );
});

const NO_EVENTS: ChatAgentActivityEvent[] = [];
