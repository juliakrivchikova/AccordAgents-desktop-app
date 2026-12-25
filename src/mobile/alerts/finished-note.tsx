import { XIcon } from "@phosphor-icons/react";
import { useNav, usePhone } from "../app/nav";
import type { Place } from "../app/places";
import { useStore } from "../data/store";
import { IconButton } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { isKind } from "../queue/entry";
import { removeNote } from "../queue/operations";
import { actorIn } from "../view/names";
import type { Row } from "../view/rows";
import { clockOf } from "../view/time";
import { useTimeUntil } from "./time-until";

const PROBLEM_MS = 1_600;

/** The note that a member's turn has ended: it leads to the reply, and she can take it away. */
export const FinishedNote = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const nav = useNav();
  const { queue, rows } = usePhone();
  const { messageId, participantId, participantLabel } = row.finishedNote!;
  const refused = useStore(queue.state, ({ entries }) => entries.filter((entry) => isKind(entry, "message.remove")).filter((entry) => entry.status === "refused" && entry.payload.messageId === row.id).at(-1));
  const until = Date.parse(refused?.updatedAt ?? "") + PROBLEM_MS;
  const hasProblem = until > useTimeUntil(until);
  const member = chat.members?.find(({ id }) => id === participantId);
  const who = actorIn(chat, participantLabel);
  const open = (): void => {
    const place = placeOfReply(chat, participantId, messageId, rows.get().find(({ id }) => id === messageId));
    if (place.kind === "chat") nav.replace(place);
    else nav.go(place);
  };
  return (
    <div className="flex items-start rounded-ui-8 border border-ui-border">
      <button type="button" onClick={open} className="flex min-h-11 min-w-0 flex-1 items-start gap-2 py-2.5 ps-2.5 text-start active:bg-ui-row-active">
        {member && <span className="grid h-lh shrink-0 place-items-center text-label"><ProviderMark provider={member.kind} size={16} /></span>}
        <span className="min-w-0 flex-1">
          <span className="flex justify-between gap-x-3 text-label">
            <span className="min-w-0 wrap-anywhere">{who ? `${who} finished answering` : "Finished answering"}</span>
            <span className="shrink-0 text-caption text-quiet">{clockOf(row.createdAt)}</span>
          </span>
          {hasProblem
            ? <StatusLine tone="danger">Could not dismiss: {refused?.lastError ?? "your server refused it."}</StatusLine>
            : row.content && <span dir="auto" className="line-clamp-2 text-note text-ui-text-2 wrap-anywhere">{row.content}</span>}
        </span>
      </button>
      <IconButton icon={XIcon} label="Dismiss note" onClick={() => void queue.add(removeNote(chat.id, row.id))} />
    </div>
  );
};

/** Where a reply is read: a member's in its session, one of a thread in the thread. */
const placeOfReply = (chat: Chat, participantId: string, messageId: string, reply: Row | undefined): Place => {
  if (chat.mainSessionParticipantId && participantId !== chat.mainSessionParticipantId) return { kind: "session", chatId: chat.id, memberId: participantId, messageId };
  if (reply?.threadRootId && !chat.mainSessionParticipantId) return { kind: "thread", chatId: chat.id, rootId: reply.threadRootId, messageId };
  return { kind: "chat", chatId: chat.id, messageId };
};
