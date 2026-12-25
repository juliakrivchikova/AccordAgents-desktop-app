import { useRef, useState } from "react";
import { usePhone } from "../app/nav";
import { askingStarts, type MachineStart } from "../data/machine-starts";
import { useStore } from "../data/store";
import { useNow } from "../kit/now";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { answerOf, type CardAnswer } from "../queue/card-answer";
import { answerCard } from "../queue/operations";
import { answerTo, openCards, standingOf, waitingElsewhere, type Standing } from "../view/cards";

/** How old an answer is changes what a card says, by the minute. */
const TICK_MS = 60_000;
const NOT_SAVED = "Could not save your answer on this phone. Try again.";

export type Give = (card: Card, given: CardAnswer) => void;

export interface Requests {
  /** Every card of the chat, used ones too; undefined until the chat is read. */
  cards: readonly Card[] | undefined;
  /** What asks her, in the order it was asked. */
  asking: readonly Card[];
  /** Answered, and not applied yet. */
  settling: readonly Card[];
  starts: readonly MachineStart[];
  asksToStart: readonly MachineStart[];
  elsewhere: readonly { chat: Chat; card: Card }[];
  standing: (card: Card) => Standing;
  /** What she answered from this phone, also for a card the server names no more. */
  answered: (cardId: string) => string | undefined;
  give: Give;
}

/** What waits for her in a chat, and how she answers it. */
export const useRequests = (chat: Chat | undefined): Requests => {
  const phone = usePhone();
  const now = useNow(TICK_MS);
  const entries = useStore(phone.queue.state, (state) => state.entries);
  const isRead = useStore(phone.data.opened, (opened) => chat !== undefined && opened[chat.id]?.page !== undefined);
  const cards = useStore(phone.cards, (all) => all.filter((card) => card.conversationId === chat?.id));
  const elsewhere = useStore(phone.chats, (chats) => waitingElsewhere(chat?.id, chats, entries, now));
  const starts = useStore(phone.machineStarts.all);
  // An answer stands here from the tap until the phone has written it down. The lock closes in the tap itself: two taps on two buttons can come before a drawing.
  const locked = useRef(new Set<string>());
  const [given, setGiven] = useState<Readonly<Record<string, Standing | undefined>>>({});

  const give: Give = (card, answer) => {
    if (locked.current.has(card.id)) return;
    locked.current.add(card.id);
    const stand = (standing: Standing | undefined): void => setGiven((all) => ({ ...all, [card.id]: standing }));
    stand({ kind: "sent", answer: answerOf(card, answer).label });
    phone.queue.add(answerCard(card, answer))
      .then(() => stand(undefined), () => stand({ kind: "open", failure: NOT_SAVED }))
      .finally(() => locked.current.delete(card.id));
  };
  const standing = (card: Card): Standing => (card.status === "pending" ? given[card.id] : undefined) ?? standingOf(card, entries, now);
  const answered = (cardId: string): string | undefined => {
    const answer = answerTo(cardId, entries);
    return answer?.status === "refused" ? undefined : answer?.payload.label;
  };
  const settled = (card: Card): boolean => ["sent", "waiting"].includes(standing(card).kind);
  return {
    cards: isRead || cards.length > 0 ? cards : undefined,
    asking: openCards(cards, entries, now).filter((card) => standing(card).kind === "open"),
    settling: cards.filter(settled),
    starts,
    asksToStart: askingStarts(starts),
    elsewhere,
    standing,
    answered,
    give
  };
};
