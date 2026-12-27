import { memo, useState } from "react";
import { cn } from "@/lib/utils";
import { AlertRow } from "../alerts/alert-row";
import { FinishedNote } from "../alerts/finished-note";
import { useNav, usePhone } from "../app/nav";
import { CardRow } from "../cards/card-row";
import { useStore } from "../data/store";
import { ClosedAccord } from "../documents/accord-row";
import { DocumentNote } from "../documents/document-note";
import type { Chat } from "../protocol/chats";
import { kindOf } from "../view/kind";
import type { Row } from "../view/rows";
import { useNote } from "./chat-notes";
import { Message } from "./message";
import { QueuedMessage, QueueEditor } from "./queued-message";
import { UnderRow } from "./row-notes";
import { isOnRow } from "./tap";

interface ChatRowProps {
  row: Row;
  chat: Chat;
  /** In its thread already: a tap opens nothing. */
  inThread?: boolean;
}

const MessageRow = ({ row, chat, inThread }: ChatRowProps): JSX.Element => {
  const nav = useNav();
  const note = useNote(row.id);
  const edit = useStore(usePhone().queueEdit, (open) => open?.messageId === row.id ? open : undefined);
  // Here, so that they still stand open after an edit in between.
  const [hasActs, setActs] = useState(false);
  if (edit) return <QueueEditor key={edit.editId} edit={edit} chat={chat} />;
  if (note?.queued) return <QueuedMessage row={row} chat={chat} queued={note.queued} unknown={note.unknown} isOpen={hasActs} onToggle={() => setActs(!hasActs)} />;
  const isClassic = !chat.mainSessionParticipantId;
  const toThread = (): void => nav.go({ kind: "thread", chatId: chat.id, rootId: row.threadRootId ?? row.id });
  const hasThread = isClassic && !inThread && row.role !== "system" && !row.sending;
  // A tap on an answer being written opens its steps.
  const open = hasThread && row.status !== "pending" ? toThread : undefined;
  return (
    <div className={cn("flex flex-col gap-1", open && "rounded-ui-6 active:bg-ui-row-active has-[button:active,a:active]:bg-transparent")} onClick={open && ((event) => { if (isOnRow(event)) open(); })}>
      <Message row={row} chat={chat} attributed={isClassic} />
      <CardRow row={row} chat={chat} />
      <UnderRow row={row} chat={chat} note={note} onOpen={open ?? (hasThread && note?.replies ? toThread : undefined)} />
    </div>
  );
};

/** One row of a chat, by its kind. */
export const ChatRow = memo(({ row, chat, inThread }: ChatRowProps): JSX.Element => {
  switch (kindOf(row)) {
    case "message":
      return <MessageRow row={row} chat={chat} inThread={inThread} />;
    case "document":
      return <DocumentNote row={row} chat={chat} />;
    case "accord":
      return <ClosedAccord row={row} chat={chat} />;
    case "alert":
      return <AlertRow row={row} />;
    case "finished":
      return <FinishedNote row={row} chat={chat} />;
  }
}, (last, next) => last.row === next.row && last.inThread === next.inThread && isSameInRows(last.chat, next.chat));
ChatRow.displayName = "ChatRow";

/** What the list says of a chat changes with every word a member writes, and no row shows it. */
const OF_THE_LIST: ReadonlySet<string> = new Set<keyof Chat>(["snippet", "who", "updatedAt", "lastMessageAt", "newsAt", "endedSilently", "activity"]);

export const isSameInRows = (last: Chat, next: Chat): boolean => last === next ||
  Object.keys({ ...last, ...next }).every((key) => OF_THE_LIST.has(key) || last[key as keyof Chat] === next[key as keyof Chat]);
