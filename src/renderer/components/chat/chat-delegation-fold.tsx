import { memo, useState, type ReactNode } from "react";
import { ArrowBendUpLeftIcon, CaretRightIcon, HammerIcon } from "@phosphor-icons/react";

import { Fold, FoldCaret } from "@/components/ui/fold";
import { appSentence, t, tMessage, useLocale } from "@/renderer/lib/i18n";
import { SESSIONS_REPLIED_SUMMARY, SESSIONS_WORK_STATUS_LABELS, type SessionsReplyEntry, type SessionsWorkStatus } from "../../../shared/mainSessionView";
import { sessionsDelegationSummary, sessionsSaidUnder, SESSIONS_FOLLOW_UP_PREFIX, type SessionsTaskEntry } from "../../../shared/sessionsTaskEntries";
import type { ChatParticipant, ChatProviderKind } from "../../../shared/types";
import { ChatProviderMark, ChatProviderMarkSlot } from "./chat-member-mark";
import { ChatElapsed } from "./chat-task-card";
import { formatWorkedDuration } from "../../../shared/timeWords";

/**
 * Every finished reply's "Worked for …" in the sessions view, T3 Code's quiet
 * way: muted text and a chevron, no pill. A main-session reply that gave tasks
 * folds them, as T3 Code shows a turn's sub-agents: one slim row per task (the
 * member's provider logo with a dot for its state, the task's title, one line
 * of its result, its time, a chevron into the member's session at that task;
 * a plain message to a member says to whom and how it begins instead);
 * while the reply is still being written the rows show under it, open. Any
 * other reply's fold opens its full stream, when it has one; without either
 * it is the muted text alone.
 */
export const ChatWorkedFold = memo(function ChatWorkedFold(props: {
  workedMs?: number;
  entries: readonly SessionsTaskEntry[];
  participants?: readonly ChatParticipant[];
  onOpenTask?: (entry: SessionsTaskEntry) => void;
  /** The classic view's full stream, shown in place of the reply's text
   *  while open: the label then opens it. */
  stream?: { open: boolean; toggle: () => void };
  /** A finished reply's turn of the sessions view (ChatSessionsFinishedTurn):
   *  its words and each block of steps as a folded line of its own, always
   *  shown under the label; the label only says how long it worked. */
  turn?: ReactNode;
}): JSX.Element {
  useLocale();
  const [tasksOpen, setTasksOpen] = useState(false);
  const label = props.workedMs !== undefined
    ? t("Worked for {duration}", { duration: t(formatWorkedDuration(props.workedMs)) })
    : t("Worked");
  const hasTasks = props.entries.length > 0;
  const open = hasTasks ? tasksOpen : Boolean(props.stream?.open);
  const toggle = hasTasks ? () => setTasksOpen((current) => !current) : props.stream?.toggle;
  return (
    <div className={`chat-worked-fold ${open ? "is-open" : ""}`} data-testid="chat-worked-fold">
      {toggle ? (
        <button type="button" className="chat-worked-fold-toggle" aria-expanded={open} onClick={toggle}>
          <span>{label}</span>
          <FoldCaret />
        </button>
      ) : (
        <span className="chat-worked-fold-toggle is-static">{label}</span>
      )}
      {props.turn}
      <Fold open={hasTasks && open} motion="fade" className="min-w-0">
        <ChatDelegationRows entries={props.entries} participants={props.participants} onOpenTask={props.onOpenTask} />
      </Fold>
    </div>
  );
});

/** The summary line and one row per task or message. */
export const ChatDelegationRows = memo(function ChatDelegationRows(props: {
  entries: readonly SessionsTaskEntry[];
  participants?: readonly ChatParticipant[];
  onOpenTask?: (entry: SessionsTaskEntry) => void;
  /** Without its summary line (a task shown on its own). */
  bare?: boolean;
}): JSX.Element {
  useLocale();
  return (
    <div className="chat-delegations" data-testid="chat-delegations">
      {!props.bare && (
        <div className="chat-delegations-summary">
          <HammerIcon size={13} aria-hidden />
          <span>{t(sessionsDelegationSummary(props.entries))}</span>
        </div>
      )}
      {props.entries.map((entry) => (
        <ChatDelegationRow
          key={`${entry.messageId}:${entry.item.targetParticipantId}`}
          entry={entry}
          participant={props.participants?.find((candidate) => candidate.id === entry.item.targetParticipantId)}
          onOpen={props.onOpenTask}
        />
      ))}
    </div>
  );
});

function ChatDelegationRow(props: {
  entry: SessionsTaskEntry;
  participant?: ChatParticipant;
  onOpen?: (entry: SessionsTaskEntry) => void;
}): JSX.Element {
  const { entry } = props;
  return (
    <ChatWorkRow
      testId="chat-delegation-row"
      participantId={entry.item.targetParticipantId}
      participant={props.participant}
      kind={entry.item.targetKind}
      row={entry}
      onClick={() => props.onOpen?.(entry)}
    />
  );
}

/** The main session's answers to members on the main timeline (the User,
 *  2026-11-27): "Replied" and a row per answer, as a turn's tasks are shown;
 *  a row opens the member's session at the answer. */
export const ChatRepliedRows = memo(function ChatRepliedRows(props: {
  entries: readonly SessionsReplyEntry[];
  participants?: readonly ChatParticipant[];
  onOpen?: (entry: SessionsReplyEntry) => void;
}): JSX.Element {
  useLocale();
  return (
    <div className="chat-delegations chat-replies" data-testid="chat-replies">
      <div className="chat-delegations-summary">
        <ArrowBendUpLeftIcon size={13} aria-hidden />
        <span>{t(SESSIONS_REPLIED_SUMMARY)}</span>
      </div>
      {props.entries.map((entry) => (
        <ChatWorkRow
          key={entry.messageId}
          testId="chat-reply-row"
          participantId={entry.participantId}
          participant={props.participants?.find((candidate) => candidate.id === entry.participantId)}
          kind={entry.kind}
          row={entry}
          onClick={() => props.onOpen?.(entry)}
        />
      ))}
    </div>
  );
});

/** One slim row of a turn's work: the member's provider logo with a dot for
 *  the state, the title, one line, the time, a chevron. A message's
 *  (`messageText`) has neither the dot nor the time: it names the member, and
 *  its text begins on the same line (the User, 2027-01-01). */
function ChatWorkRow(props: {
  testId: string;
  participantId: string;
  participant?: ChatParticipant;
  kind?: ChatProviderKind;
  row: {
    title: string; messageText?: string; status: Exclude<SessionsWorkStatus, "idle">;
    line?: string; lineMuted?: true; followUpLine?: string; since?: string; durationMs?: number;
  };
  onClick: () => void;
}): JSX.Element {
  useLocale();
  const { row, participant } = props;
  const isMessage = row.messageText !== undefined;
  // A state is the app's own words; a line of a member's reply stays as it wrote it.
  const line = isMessage ? sessionsSaidUnder(row) : row.line;
  const lineText = line && (row.lineMuted || row.status === "waiting" ? t(appSentence(line)) : row.status === "failed" ? tMessage(line) : line);
  const followUpText = row.followUpLine && t("Follow-up: {text}", { text: row.followUpLine.slice(SESSIONS_FOLLOW_UP_PREFIX.length) });
  return (
    <button
      type="button"
      className="chat-delegation-row"
      data-testid={props.testId}
      data-participant-id={props.participantId}
      data-task-status={row.status}
      aria-label={isMessage ? undefined : t("{title}: {status}", { title: row.title, status: t(SESSIONS_WORK_STATUS_LABELS[row.status]) })}
      onClick={props.onClick}
    >
      <span className="chat-delegation-mark">
        {participant
          ? <ChatProviderMark member={participant} />
          : props.kind ? <ChatProviderMark member={{ kind: props.kind }} /> : <ChatProviderMarkSlot />}
        {!isMessage && <span className={`chat-delegation-dot is-${row.status}`} aria-hidden="true" />}
      </span>
      <span className="chat-delegation-text">
        {isMessage ? (
          <span className="chat-delegation-message">
            <span className="chat-delegation-title">{t("Message to")} <strong>{row.title}</strong></span>
            <span className="chat-delegation-line">{row.messageText}</span>
          </span>
        ) : <strong className="chat-delegation-title">{row.title}</strong>}
        {lineText && <span className={row.lineMuted ? "chat-delegation-line is-muted" : "chat-delegation-line"}>{lineText}</span>}
        {followUpText && <span className="chat-delegation-line" data-testid="chat-delegation-follow-up">{followUpText}</span>}
      </span>
      <span className="chat-delegation-time">
        {row.since
          ? <ChatElapsed className="chat-delegation-elapsed" since={row.since} />
          : row.durationMs !== undefined ? t(formatWorkedDuration(row.durationMs)) : null}
      </span>
      <CaretRightIcon className="chat-delegation-chevron" size={15} aria-hidden />
    </button>
  );
}
