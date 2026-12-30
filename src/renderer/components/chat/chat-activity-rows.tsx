import { memo, useMemo, useState } from "react";
import { CaretRightIcon, PulseIcon, BrainIcon, FileTextIcon, GlobeIcon, PencilSimpleIcon, TerminalIcon, WarningIcon, WrenchIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { claudeStepBlocks, claudeStepSummary } from "../../../shared/claudeStepFold";
import { isReplyCardEvent } from "../../../shared/replyCards";
import { isEmptyThought, ownStepText, sessionsActivityRow, stepRun, THOUGHT_LABEL, type SessionsActivityKind } from "../../../shared/sessionsActivity";
import type { ChatAgentActivityEvent } from "../../../shared/types";
import { ChatReplyCard } from "./chat-reply-cards";

/*
 * A reply's steps as rows (chat-sessions-activity.tsx, chat-live-steps.tsx):
 * one quiet line per step, an outline icon by its kind and what it is about
 * in muted text. A Claude Code member's reads, searches and commands are
 * folded as its CLI folds them (`foldSteps`, claudeStepFold.ts; the User,
 * 2026-11-25): one line with how many of each, which opens to their rows.
 */

export const SESSIONS_ACTIVITY_ICONS: Record<SessionsActivityKind, PhosphorIcon> = {
  thinking: BrainIcon,
  web: GlobeIcon,
  shell: TerminalIcon,
  read: FileTextIcon,
  edit: PencilSimpleIcon,
  tool: WrenchIcon,
  status: PulseIcon,
  warning: WarningIcon
};

/** How many of a running reply's newest steps are drawn; the earlier ones
 *  are one muted "N earlier steps" row (the finished fold opens them). */
export const SESSIONS_ACTIVITY_ROWS_MAX = 50;

export const ChatSessionsActivityRow = memo(function ChatSessionsActivityRow(props: {
  event: ChatAgentActivityEvent;
  current?: boolean;
}): JSX.Element {
  useLocale();
  const row = sessionsActivityRow(props.event);
  const Icon = SESSIONS_ACTIVITY_ICONS[row.kind];
  const own = ownStepText(row);
  const text = own ? t(own) : row.text;
  if (props.event.detail && THOUGHT_LABEL.test(row.text)) return <ChatThoughtRow text={text} thought={props.event.detail} />;
  return (
    <div
      className={`chat-sessions-activity-row is-${row.kind}${props.current ? " is-current" : ""}`}
      data-testid="chat-sessions-activity-row"
      data-activity-kind={row.kind}
      title={text}
    >
      <Icon className="chat-sessions-activity-icon" size={14} aria-hidden />
      <span className="chat-sessions-activity-text">{text}</span>
    </div>
  );
}, (before, after) => before.current === after.current && sameActivityRow(before.event, after.event));

/** A thought its CLI folds, "Thought for 6s ›", which opens to what it
 *  thought (the User, 2026-12-18: docs/design/member-status/mockup.png). */
function ChatThoughtRow(props: { text: string; thought: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="chat-sessions-activity-row chat-sessions-step-fold is-thinking" data-testid="chat-thought-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <BrainIcon className="chat-sessions-activity-icon" size={14} aria-hidden />
        <span className="chat-sessions-activity-text">{props.text}</span>
        <CaretRightIcon className="chat-sessions-step-fold-caret" size={12} aria-hidden />
      </button>
      <Fold open={open} motion="fade" className="chat-thought-text">{props.thought}</Fold>
    </>
  );
}

/** A row is drawn again only when what it shows changed (a streamed update
 *  hands it a new object for the same step). */
export function sameActivityRow(left: ChatAgentActivityEvent, right: ChatAgentActivityEvent): boolean {
  return left === right || (left.id === right.id && left.kind === right.kind && left.label === right.label && left.detail === right.detail);
}

/** The muted row standing for the steps not drawn; a button where it opens them. */
export function ChatSessionsEarlierSteps(props: { count: number; onOpen?: () => void }): JSX.Element {
  useLocale();
  const text = props.count === 1 ? t("1 earlier step") : t("{count} earlier steps", { count: props.count });
  return props.onOpen ? (
    <button type="button" className="chat-sessions-activity-row chat-sessions-activity-earlier" data-testid="chat-sessions-activity-earlier" onClick={props.onOpen}>
      <span className="chat-sessions-activity-text">{text}</span>
    </button>
  ) : (
    <div className="chat-sessions-activity-row chat-sessions-activity-earlier" data-testid="chat-sessions-activity-earlier">
      <span className="chat-sessions-activity-text">{text}</span>
    </div>
  );
}

/** The lines steps are drawn as: each its own, or folded as Claude Code folds them. */
function stepLines(events: readonly ChatAgentActivityEvent[], foldSteps: boolean | undefined): ChatAgentActivityEvent[][] {
  return foldSteps ? claudeStepBlocks(events).map((block) => block.fold ? block.events : [block.event]) : events.map((event) => [event]);
}

/** Lines of steps without their first `count`, and how many steps those were. */
function withoutFirstLines(lines: ChatAgentActivityEvent[][], count: number): { events: ChatAgentActivityEvent[]; hidden: number } {
  return { events: lines.slice(count).flat(), hidden: lines.slice(0, count).reduce((sum, line) => sum + line.length, 0) };
}

/**
 * The blocks drawn when only the newest `max` lines of steps are: everything
 * from the first kept line on, and how many steps came before it (the words
 * between them go with them).
 */
export function newestActivityBlocks<T extends { kind: string; event?: ChatAgentActivityEvent; events?: ChatAgentActivityEvent[] }>(
  blocks: readonly T[],
  max: number,
  foldSteps?: boolean
): { blocks: T[]; hidden: number } {
  const counted = blocks.map((block) => ({
    block,
    lines: block.kind === "activity" ? (isReplyCardEvent(block.event!) ? [] : [[block.event!]]) : block.kind === "activity-group" ? stepLines(block.events ?? [], foldSteps) : []
  }));
  let toHide = counted.reduce((sum, { lines }) => sum + lines.length, 0) - max;
  if (toHide <= 0) return { blocks: [...blocks], hidden: 0 };
  const kept: T[] = [];
  let hidden = 0;
  for (const { block, lines } of counted) {
    if (toHide <= 0) {
      kept.push(block);
      continue;
    }
    // An answered card stays, where it was asked; words before the cut go.
    if (block.kind === "activity" && isReplyCardEvent(block.event!)) kept.push(block);
    if (lines.length === 0) continue;
    const rest = withoutFirstLines(lines, Math.min(toHide, lines.length));
    if (rest.events.length > 0) kept.push({ ...block, events: rest.events });
    toHide -= lines.length;
    hidden += rest.hidden;
  }
  return { blocks: kept, hidden };
}

/** Steps Claude Code folds: one line, the step it is at while `live`, then
 *  how many of each they were; pressed, their rows under it (an empty thought only where the line says its time). */
function ChatSessionsStepFold(props: { events: readonly ChatAgentActivityEvent[]; live?: boolean }): JSX.Element | null {
  useLocale();
  const [open, setOpen] = useState(false);
  const newest = props.events[props.events.length - 1]!;
  // Live: the step itself, in its CLI's words. Finished: the app's count.
  const row = props.live ? sessionsActivityRow(newest) : undefined;
  const own = row ? ownStepText(row) : claudeStepSummary(props.events);
  const text = own ? t(own) : row?.text;
  if (!text) return null;
  return (
    <>
      <button
        type="button"
        className={`chat-sessions-activity-row chat-sessions-step-fold${props.live ? " is-current" : ""}`}
        data-testid="chat-sessions-step-fold"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="chat-sessions-activity-text">{text}</span>
        <CaretRightIcon className="chat-sessions-step-fold-caret" size={12} aria-hidden />
      </button>
      <Fold open={open} motion="fade" className="chat-sessions-step-fold-rows">{() => props.events.filter((event) => props.live || !isEmptyThought(event)).map((event) => <ChatSessionsActivityRow event={event} key={event.id} />)}</Fold>
    </>
  );
}

/** A finished turn's block of steps, closed to one line in the app's step words ("Read 1 file ›", "3 steps ›"); pressed,
 *  its rows under it, in place; pressed again, it folds. Each block opens and closes alone. Thoughts with nothing to
 *  open are left out only where the line says their time ("Thought for 19s, read 3 files"). */
export function ChatSessionsRunFold(props: { events: readonly ChatAgentActivityEvent[]; foldSteps?: boolean }): JSX.Element {
  useLocale();
  const [open, setOpen] = useState(false);
  const line = useMemo(() => stepRun(props.events, props.foldSteps), [props.events, props.foldSteps]);
  const words = typeof line === "string" ? line : line.text;
  const own = typeof line === "string" ? line : ownStepText(line);
  const rows = useMemo(() => (THOUGHT_LABEL.test(words) ? props.events.filter((event) => !isEmptyThought(event)) : props.events), [words, props.events]);
  if (rows.length === 0) return <ChatSessionsActivityRows events={props.events} foldSteps={props.foldSteps} />;
  return (
    <>
      <button
        type="button"
        className="chat-sessions-activity-row chat-sessions-step-fold"
        data-testid="chat-sessions-run-fold"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="chat-sessions-activity-text">{own ? t(own) : words}</span>
        <CaretRightIcon className="chat-sessions-step-fold-caret" size={12} aria-hidden />
      </button>
      <Fold open={open} motion="fade" className="chat-sessions-step-fold-rows" data-testid="chat-sessions-run-fold-rows"><ChatSessionsCappedRows events={rows} /></Fold>
    </>
  );
}

/** Each step one row, or folded as Claude Code folds them; the last one is
 *  the current step while `live`. */
export function ChatSessionsActivityRows(props: { events: readonly ChatAgentActivityEvent[]; live?: boolean; foldSteps?: boolean }): JSX.Element | null {
  // The answered cards among them, each where it was asked (replyCards.ts):
  // the steps on either side are rows of their own.
  const runs = useMemo(() => cardRuns(props.events), [props.events]);
  if (!runs) return <ChatSessionsStepRows {...props} />;
  return (
    <>
      {runs.map((run, index) => run.card
        ? <ChatReplyCard event={run.card} key={run.card.id} />
        : <ChatSessionsStepRows events={run.events} live={props.live && index === runs.length - 1} foldSteps={props.foldSteps} key={run.events[0]!.id} />)}
    </>
  );
}

type CardRun = { card: ChatAgentActivityEvent; events?: undefined } | { card?: undefined; events: ChatAgentActivityEvent[] };

/** Steps cut at the cards among them; nothing when there are none. */
function cardRuns(events: readonly ChatAgentActivityEvent[]): CardRun[] | undefined {
  if (!events.some(isReplyCardEvent)) return undefined;
  const runs: CardRun[] = [];
  for (const event of events) {
    const last = runs[runs.length - 1];
    if (isReplyCardEvent(event)) runs.push({ card: event });
    else if (last && !last.card) last.events.push(event);
    else runs.push({ events: [event] });
  }
  return runs;
}

function ChatSessionsStepRows(props: { events: readonly ChatAgentActivityEvent[]; live?: boolean; foldSteps?: boolean }): JSX.Element | null {
  const { events, live, foldSteps } = props;
  const blocks = useMemo(() => (foldSteps ? claudeStepBlocks(events) : undefined), [events, foldSteps]);
  if (events.length === 0) {
    return null;
  }
  if (blocks) {
    return (
      <>
        {blocks.map((block, index) => {
          const current = live && index === blocks.length - 1;
          return block.fold
            ? <ChatSessionsStepFold events={block.events} live={current} key={block.events[0]!.id} />
            : <ChatSessionsActivityRow event={block.event} current={current} key={block.event.id} />;
        })}
      </>
    );
  }
  return (
    <>
      {events.map((event, index) => (
        <ChatSessionsActivityRow event={event} current={live && index === events.length - 1} key={event.id} />
      ))}
    </>
  );
}

/** A finished reply's rows: the newest SESSIONS_ACTIVITY_ROWS_MAX lines, the
 *  earlier ones behind "N earlier steps", which opens them. */
export function ChatSessionsCappedRows(props: { events: readonly ChatAgentActivityEvent[]; foldSteps?: boolean }): JSX.Element | null {
  const [expanded, setExpanded] = useState(false);
  // Answered cards are no step lines and never hidden behind "N earlier".
  const lines = useMemo(() => stepLines(props.events.filter((event) => !isReplyCardEvent(event)), props.foldSteps), [props.events, props.foldSteps]);
  const { events, hidden } = useMemo(() => {
    if (expanded || lines.length <= SESSIONS_ACTIVITY_ROWS_MAX) return { events: props.events, hidden: 0 };
    const earlier = new Set(lines.slice(0, lines.length - SESSIONS_ACTIVITY_ROWS_MAX).flat());
    return { events: props.events.filter((event) => !earlier.has(event)), hidden: earlier.size };
  }, [expanded, lines, props.events]);
  return (
    <>
      {hidden > 0 && <ChatSessionsEarlierSteps count={hidden} onOpen={() => setExpanded(true)} />}
      <ChatSessionsActivityRows events={events} foldSteps={props.foldSteps} />
    </>
  );
}
