import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { chatActivityStandsAlone } from "../../../shared/processingTranscript";
import { ownStepText, sessionsActivityRow, type SessionsActivityRow } from "../../../shared/sessionsActivity";
import type { ChatLiveReplyPiece } from "../../../shared/liveReplyOrder";
import type { ChatAgentActivityEvent, ChatInterimPost } from "../../../shared/types";
import { ChatSessionsCappedRows, SESSIONS_ACTIVITY_ICONS } from "./chat-activity-rows";
import { ChatElapsed } from "./chat-task-card";

/**
 * A running reply's newest run of steps, when no words came after it (the
 * User, 2026-11-27 and 2026-11-28, in both views, here and on the phone):
 * one line at the bottom of the reply naming the step the member is at, in
 * the same words its row has, shimmering; the newest step replaces it.
 * Pressed, it opens to every step of the run, which keeps growing while
 * open; pressed again, it folds. Without a step yet it says where the run
 * stands (`fallback`, shown as given; `fallbackIcon` when not the status
 * one), as a line that does not open. `open`/`onToggle`: kept by the run (ChatStepRun),
 * so the run stays open once words follow it.
 */
export function ChatLiveSteps(props: {
  events: readonly ChatAgentActivityEvent[];
  fallback?: string;
  fallbackIcon?: PhosphorIcon;
  foldSteps?: boolean;
  open?: boolean;
  onToggle?: () => void;
}): JSX.Element | null {
  useLocale();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const toggle = props.onToggle ?? (() => setOwnOpen(!ownOpen));
  const steps = useMemo(() => props.events.filter((event) => !chatActivityStandsAlone(event)), [props.events]);
  const line = chatLiveStepOf(steps, props.fallback);
  if (!line) {
    return null;
  }
  const own = steps.length > 0 ? ownStepText(line) : undefined;
  const Icon = steps.length === 0 && props.fallbackIcon ? props.fallbackIcon : SESSIONS_ACTIVITY_ICONS[line.kind];
  const newest = steps[steps.length - 1];
  const words = (
    <>
      <Icon className="chat-sessions-activity-icon" size={14} aria-hidden />
      <span className="chat-sessions-activity-text">{own ? t(own) : line.text}</span>
      {/* How long it has run once it is long, as Claude Code's "Running… (45s)" (the User, 2026-12-18). */}
      {newest?.status === "started" && <ChatElapsed since={newest.createdAt} minSeconds={10} className="chat-step-time" />}
    </>
  );
  if (steps.length === 0) {
    return (
      <div className="chat-live-steps" data-testid="chat-live-steps">
        <div className="chat-sessions-activity-row chat-live-step is-current" data-testid="chat-live-step">{words}</div>
      </div>
    );
  }
  return (
    <div className="chat-live-steps" data-testid="chat-live-steps">
      <button
        type="button"
        className="chat-sessions-activity-row chat-live-step is-current"
        data-testid="chat-live-step"
        data-activity-kind={line.kind}
        aria-expanded={open}
        onClick={toggle}
      >
        {words}
        <CaretRightIcon className="chat-live-step-caret" size={12} aria-hidden />
      </button>
      <Fold open={open} motion="fade" className="chat-live-steps-rows" data-testid="chat-live-steps-rows">
        <ChatSessionsCappedRows events={steps} foldSteps={props.foldSteps} />
      </Fold>
    </div>
  );
}

/**
 * A run of a running reply's steps (no words between them) where it was
 * made: the live line while it is the newest with no words after it, else
 * one quiet line "N steps ›" above the words that followed it, which opens
 * to its rows (a Claude Code member's folded as its CLI folds them). Whether
 * it is open stays with the run as it turns from one into the other.
 */
export const ChatStepRun = memo(function ChatStepRun(props: { events: readonly ChatAgentActivityEvent[]; live: boolean; foldSteps?: boolean }): JSX.Element | null {
  useLocale();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);
  if (props.live) {
    return <ChatLiveSteps events={props.events} foldSteps={props.foldSteps} open={open} onToggle={toggle} />;
  }
  return (
    <div className="chat-step-run" data-testid="chat-step-run">
      <ChatStepsFold count={props.events.length} open={open} onToggle={toggle}>
        <div className="chat-live-steps-rows" data-testid="chat-live-steps-rows">
          <ChatSessionsCappedRows events={props.events} foldSteps={props.foldSteps} />
        </div>
      </ChatStepsFold>
    </div>
  );
// A streamed word makes every run's events a new list: a run is drawn again
// only when its steps, or whether it is live, change.
}, (before, after) => before.live === after.live && before.foldSteps === after.foldSteps && sameEvents(before.events, after.events));

function sameEvents(before: readonly ChatAgentActivityEvent[], after: readonly ChatAgentActivityEvent[]): boolean {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i += 1) {
    const a = before[i]!;
    const b = after[i]!;
    if (
      a !== b && (
        a.id !== b.id ||
        a.sequence !== b.sequence ||
        a.status !== b.status ||
        a.label !== b.label ||
        a.detail !== b.detail ||
        a.kind !== b.kind
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * A running reply's pieces in the order they came (chatLiveReplyPieces; the
 * User, 2026-11-28): its words drawn by `words` (`last`: nothing follows
 * them), each run of its steps where it was made (ChatStepRun), its notices
 * by `notice` and its posts by `post`.
 */
export function ChatLiveReplyPieces(props: {
  pieces: readonly ChatLiveReplyPiece[];
  foldSteps?: boolean;
  words: (text: string, last: boolean) => ReactNode;
  notice: (event: ChatAgentActivityEvent) => ReactNode;
  post: (post: ChatInterimPost) => ReactNode;
}): JSX.Element {
  // Words are keyed by what came before them, so a new run or post does not
  // draw every paragraph after it again.
  let anchor = "start";
  return (
    <>
      {props.pieces.map((piece, index) => {
        switch (piece.kind) {
          case "text":
            return <Fragment key={`text-${anchor}`}>{props.words(piece.text, index === props.pieces.length - 1)}</Fragment>;
          case "steps":
            anchor = `steps-${piece.events[0]!.id}`;
            return <ChatStepRun key={anchor} events={piece.events} live={piece.live} foldSteps={props.foldSteps} />;
          case "notice":
            anchor = `notice-${piece.event.id}`;
            return <Fragment key={anchor}>{props.notice(piece.event)}</Fragment>;
          case "post":
            anchor = `post-${piece.post.id}`;
            return <Fragment key={anchor}>{props.post(piece.post)}</Fragment>;
        }
      })}
    </>
  );
}

/** What the live line says: the newest step with words (in its row's
 *  words; notices are never named), or without any step where the run
 *  stands (`fallback`). Takes a reply's events, notices and all. */
export function chatLiveStepOf(events: readonly ChatAgentActivityEvent[], fallback?: string): SessionsActivityRow | undefined {
  let sawStep = false;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (chatActivityStandsAlone(event)) continue;
    sawStep = true;
    const row = sessionsActivityRow(event);
    if (row.text) return row;
  }
  const text = sawStep ? undefined : fallback?.trim();
  return text ? { kind: "status", text } : undefined;
}

/**
 * Steps folded into one quiet line, "N steps ›", which opens to them and
 * folds again (the User, 2026-11-27): a run of a running reply's steps
 * above the words that followed it (ChatStepRun), and a part of a turn the
 * next message joined (turnContinues). `folded` is what shows while it is
 * closed.
 */
export function ChatStepsFold(props: { count: number; children: ReactNode; folded?: ReactNode; open?: boolean; onToggle?: () => void }): JSX.Element {
  useLocale();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const label = props.count > 0 ? (props.count === 1 ? t("1 step") : t("{count} steps", { count: props.count })) : t("Steps");
  return (
    <>
      <button type="button" className="chat-worked-fold-toggle chat-steps-fold" data-testid="chat-steps-fold" aria-expanded={open}
        onClick={props.onToggle ?? (() => setOwnOpen(!ownOpen))}>
        <span>{label}</span>
        <FoldCaret />
      </button>
      <Fold open={open} motion="fade" className="min-w-0">{props.children}</Fold>
      {!open && props.folded}
    </>
  );
}
