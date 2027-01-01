import { memo, useMemo, type ReactNode } from "react";
import { HardDrivesIcon } from "@phosphor-icons/react";

import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import { ReplyText } from "../comments/reply-text";
import { MarkdownText } from "../content/markdown-text";
import { chatLiveReplyPieces, finishedTurnBlocks } from "../../../shared/liveReplyOrder";
import { SESSIONS_WORK_STATUS_LABELS } from "../../../shared/mainSessionView";
import { chatSegmentHasVisibleText, type ChatProcessingTranscriptView } from "../../../shared/processingTranscript";
import type { TaskPlanStep } from "../../../shared/tasks";
import type { ChatAgentActivityEvent, ChatImageAttachment, ChatInterimPost } from "../../../shared/types";
import { ChatSessionsActivityRows, ChatSessionsRunFold } from "./chat-activity-rows";
import { ChatHandledFrom } from "./chat-handled-from";
import { ChatInterimPostBlock } from "./chat-interim-posts";
import { ChatLiveReplyPieces, ChatLiveSteps } from "./chat-live-steps";
import { ChatPlanCard } from "./chat-plan-card";
import { formatWorkedDuration } from "../../../shared/timeWords";
import { useStreamingElapsedSeconds } from "./chat-worked-row";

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
 * Once the reply is done its words stay and each block of steps between them
 * is one folded line of its own (ChatSessionsFinishedTurn).
 *
 * A Claude Code member's reads, searches and commands are folded as its CLI
 * folds them (`foldSteps`, claudeStepFold.ts; the User, 2026-11-25): one line
 * with the step it is at, then how many of each; it opens to their rows.
 */

/** "Working for 4s", ticking, over a hairline; "Waiting for you" while its
 *  member's turn is held up by her card (the User, 2026-12-03). */
export function ChatSessionsWorkingHeader(props: { since: string; waitingForUser?: boolean }): JSX.Element {
  useLocale();
  if (props.waitingForUser) {
    return (
      <div className="chat-sessions-working" data-testid="chat-sessions-working" data-waiting="true" role="status">
        {t(SESSIONS_WORK_STATUS_LABELS.waiting)}
      </div>
    );
  }
  return <ChatSessionsWorkingClock since={props.since} />;
}

function ChatSessionsWorkingClock(props: { since: string }): JSX.Element {
  useLocale();
  const seconds = useStreamingElapsedSeconds(props.since);
  return (
    <div className="chat-sessions-working" data-testid="chat-sessions-working" role="status">
      {t("Working for {duration}", { duration: t(formatWorkedDuration(seconds * 1000)) })}
    </div>
  );
}

/**
 * A finished reply's turn before its final text, in the order it came (the
 * User, 2026-12-13: «свернуть/развернуть должно относиться к конкретному
 * блоку вызовов инструментов между текстами»): every text it wrote, and each
 * block of tool calls between them (before the first text and after the last
 * too) as one folded line of its own, in the app's step words ("Read 1 file
 * ›", "3 steps ›"), which opens and closes in place, alone. Its answered
 * cards and its notices stand where they came, never folded into a block.
 * "Worked for …" above it is only the duration.
 */
export const ChatSessionsFinishedTurn = memo(function ChatSessionsFinishedTurn(props: {
  view?: ChatProcessingTranscriptView;
  activityEvents: ChatAgentActivityEvent[];
  foldSteps?: boolean;
}): JSX.Element | null {
  useLocale();
  const { view, activityEvents, foldSteps } = props;
  const blocks = useMemo(() => finishedTurnBlocks(view, activityEvents), [view, activityEvents]);
  const notices = view?.notices ?? [];
  if (blocks.length === 0 && notices.length === 0) {
    return null;
  }
  return (
    <div className="chat-sessions-activity is-finished" data-testid="chat-sessions-finished-turn">
      {notices.map((notice) => <div className="chat-sessions-activity-notice" key={notice}>{tMessage(notice)}</div>)}
      {blocks.map((block, index) => {
        if (block.kind === "text") {
          // Keyed by the block before it, so a block opening does not redraw every paragraph.
          const before = blocks[index - 1];
          const anchor = before && before.kind !== "text" ? (before.kind === "activity" ? before.event.id : before.events[0]?.id) : undefined;
          return <div className="chat-sessions-activity-words" key={`text-${anchor ?? `start-${index}`}`}><ReplyText content={block.text} part={`turn ${blocks.slice(0, index).filter(({ kind }) => kind === "text").length}`} /></div>;
        }
        if (block.kind === "activity") {
          return <ChatSessionsActivityRows events={[block.event]} key={block.event.id} />;
        }
        return <ChatSessionsRunFold events={block.events} foldSteps={foldSteps} key={block.events[0]?.id ?? `steps-${index}`} />;
      })}
    </div>
  );
});

/** Whether a finished reply has steps or earlier words for its fold. */
export function sessionsReplyHasActivity(activityEvents: readonly ChatAgentActivityEvent[], view: ChatProcessingTranscriptView | undefined): boolean {
  return activityEvents.length > 0 || Boolean(
    view && view.leadingSegments.some((segment) => chatSegmentHasVisibleText(segment, segment.key === "full" ? view.fullFinalSpan : undefined))
  );
}

/**
 * A running reply of the sessions view: the header, then its words and its
 * steps in the order they came (the User, 2026-11-28): each run of steps
 * folded into "N steps ›" above the words that followed it, the newest run,
 * with no words after it, the live line at the bottom (ChatStepRun); its
 * notices about the run and its posts where they came; then the turn's tasks
 * (the member rows). A reply still queued has no header: it has not started.
 */
/** A run's status shown as its live line: not the "Thinking"/"Running" its header already says. */
export function statusShownAsLine(status: string | undefined): boolean {
  return Boolean(status?.trim()) && !/^(thinking|running)\b/i.test(status?.trim() ?? "");
}

export const ChatSessionsRunningReply = memo(function ChatSessionsRunningReply(props: {
  since?: string;
  /** The members whose message this turn handles. */
  handledMemberIds?: readonly string[];
  content?: string;
  activityEvents?: ChatAgentActivityEvent[];
  /** Where a run on a machine stands ("Preparing the workspace"), shown as
   *  the live line until the first step of its own. */
  statusLabel?: string;
  /** Its machine has not taken its turn yet (machineWaitOf): the live line. */
  machineWait?: AppText;
  posts: ChatInterimPost[];
  attachments: ChatImageAttachment[];
  conversationId: string;
  tasks?: ReactNode;
  foldSteps?: boolean;
  /** Its member's turn is held up by the User's card. */
  waitingForUser?: boolean;
  plan?: readonly TaskPlanStep[];
}): JSX.Element {
  useLocale();
  const content = props.content ?? "";
  const events = props.activityEvents ?? NO_EVENTS;
  const status = props.statusLabel?.trim();
  const showStatus = events.length === 0 && !content.trim() && statusShownAsLine(status);
  const pieces = useMemo(() => chatLiveReplyPieces(content, events, props.posts), [content, events, props.posts]);
  return (
    <div className="chat-sessions-running" data-testid="chat-sessions-running" aria-live="polite">
      {props.since && <ChatSessionsWorkingHeader since={props.since} waitingForUser={props.waitingForUser} />}
      {props.since && props.handledMemberIds && <ChatHandledFrom memberIds={props.handledMemberIds} isRunning />}
      {props.plan && props.plan.length > 0 && <ChatPlanCard plan={props.plan} live />}
      <div className="chat-sessions-activity">
        {props.machineWait
          ? <ChatLiveSteps events={NO_EVENTS} fallback={t(props.machineWait)} fallbackIcon={HardDrivesIcon} />
          : showStatus && <ChatLiveSteps events={NO_EVENTS} fallback={status ? tMessage(status) : undefined} />}
        <ChatLiveReplyPieces
          pieces={pieces}
          foldSteps={props.foldSteps}
          words={(text) => <div className="chat-sessions-activity-words"><MarkdownText content={text} /></div>}
          notice={(event) => <ChatSessionsActivityRows events={[event]} live={event.status === "started"} />}
          post={(post) => <ChatInterimPostBlock conversationId={props.conversationId} post={post} attachments={props.attachments} />}
        />
        {props.tasks}
      </div>
    </div>
  );
});

const NO_EVENTS: ChatAgentActivityEvent[] = [];
