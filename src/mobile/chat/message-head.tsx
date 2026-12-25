import { CalendarBlankIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { CopyButton } from "../kit/copy";
import { Dot } from "../kit/marks";
import { useNow } from "../kit/now";
import { Avatar } from "../members/avatar";
import type { Chat } from "../protocol/chats";
import { openCards } from "../view/cards";
import type { Row } from "../view/rows";
import { clockOf, lengthOf } from "../view/time";
import { answerOf, stateOf } from "../view/turn";

interface MessageHeadProps {
  row: Row;
  children: ReactNode;
}

/** The line over a member's message: who or how long, then how and when it ended, and Copy. */
export const MessageHead = ({ row, children }: MessageHeadProps): JSX.Element => {
  const answer = row.status === "pending" ? "" : answerOf(row);
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-2 text-caption text-quiet">
      <div className="flex min-w-1/2 flex-1 flex-wrap items-center gap-x-2">{children}</div>
      {row.stopped ? <span>Stopped</span> : row.status === "error" && <span className="flex items-center gap-2 text-ui-danger"><Dot tone="danger" />Error</span>}
      {row.status !== "pending" && <time dateTime={row.createdAt}>{clockOf(row.createdAt)}</time>}
      {answer && <CopyButton text={answer} className="-my-1.5 -ms-2 -me-3" />}
    </div>
  );
};

/** Who wrote it and how its turn stands, where members are named by their handles. */
export const Author = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const member = chat.members?.find(({ id }) => id === row.participantId);
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        {member && <Avatar chatId={chat.id} member={member} className="size-6 text-small" />}
        {row.script && <CalendarBlankIcon size={16} aria-hidden className="shrink-0" />}
        <span dir="auto" className="min-w-0 truncate text-label text-ui-text">{row.participantLabel ?? member?.displayName ?? "Agent"}</span>
      </span>
      {row.status === "pending" ? <Running row={row} /> : row.workedMs !== undefined && <span>Worked for {lengthOf(row.workedMs)}</span>}
    </>
  );
};

const Running = ({ row }: { row: Row }): JSX.Element => {
  const phone = usePhone();
  const cards = useStore(phone.cards);
  const waits = useStore(phone.queue.state, ({ entries }) => openCards(cards, entries).some((card) => card.holdsTurn && card.requesterParticipantId === row.participantId));
  if (waits) return <span className="flex items-center gap-2 text-ui-warning"><Dot tone="warning" />Waiting for you</span>;
  if (row.queued) return <span>Queued</span>;
  const state = stateOf(row);
  return (
    <span className="flex min-w-0 items-center gap-2 text-ui-link">
      <Spinner size={14} className="shrink-0" />
      <span className="min-w-0">
        {state.is === "said" ? state.words : state.is === "thinking" ? <>Thinking <Elapsed since={state.since} write={minutesOf} /></> : <>Working for <Elapsed since={state.since} write={lengthOf} /></>}
      </span>
    </span>
  );
};

/** "0:12". */
const minutesOf = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** A time that runs. A reader is not told of every second. */
const Elapsed = ({ since, write }: { since: string; write: (ms: number) => string }): JSX.Element => (
  <span aria-live="off" className="tabular-nums">{write(useNow(1000) - Date.parse(since))}</span>
);
