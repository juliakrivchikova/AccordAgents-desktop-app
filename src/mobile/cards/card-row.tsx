import type { Chat } from "../protocol/chats";
import type { Row } from "../view/rows";

interface CardRowProps {
  row: Row;
  chat: Chat;
  /** Of an answer that asked it on its way: the one that stands here among its words. */
  cardId?: string;
}

/** A request in its place in the chat: answered, its folded record; waiting, the line that opens it. */
export const CardRow = ({ row, cardId }: CardRowProps): JSX.Element | null => cardId ? null : <p className="text-note text-quiet">{row.content}</p>;
