import { AlertRow } from "../alerts/alert-row";
import { FinishedNote } from "../alerts/finished-note";
import { CardRow } from "../cards/card-row";
import { AccordRow } from "../documents/accord-line";
import { DocumentNote } from "../documents/document-note";
import type { Chat } from "../protocol/chats";
import { kindOf } from "../view/kind";
import type { Row } from "../view/rows";
import { Message } from "./message";

/** One row of a chat, by its kind. */
export const ChatRow = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  switch (kindOf(row)) {
    case "message":
      return <><Message row={row} chat={chat} attributed={!chat.mainSessionParticipantId} /><CardRow row={row} chat={chat} /></>;
    case "request":
      return <CardRow row={row} chat={chat} />;
    case "document":
      return <DocumentNote row={row} chat={chat} />;
    case "accord":
      return <AccordRow row={row} chat={chat} />;
    case "alert":
      return <AlertRow row={row} chat={chat} />;
    case "finished":
      return <FinishedNote row={row} chat={chat} />;
  }
};
