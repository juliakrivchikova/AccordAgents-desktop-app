import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { recordsUnder } from "../view/cards";
import type { Row } from "../view/rows";
import { CardRecord } from "./record";

interface CardRowProps {
  row: Row;
  chat: Chat;
  /** The one a piece of the turn names, where the turn asked it. Without it: those of the message that no piece names, under it. */
  cardId?: string;
}

/** The used cards of a message. What still waits stands above the composer. */
export const CardRow = ({ row, chat, cardId }: CardRowProps): JSX.Element | null => {
  const cards = useStore(usePhone().records, (records) => cardId === undefined ? recordsUnder(row, records) : cardId in records.named ? [records.named[cardId]!] : []);
  if (cards.length === 0) return null;
  return <div data-own-tap className="grid grid-cols-[minmax(0,1fr)] gap-1.5 py-1.5">{cards.map((card) => <CardRecord key={card.id} card={card} chat={chat} />)}</div>;
};
