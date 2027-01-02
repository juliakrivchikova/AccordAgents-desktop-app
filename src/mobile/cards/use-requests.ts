import { useRef, useState } from "react";
import { confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import { sha256Hex } from "../../shared/hubDeviceClient";
import { usePhone } from "../app/nav";
import { askingStarts, type MachineStart } from "../data/machine-starts";
import { useStore } from "../data/store";
import { useNow } from "../kit/now";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { AnswerError } from "../protocol/failures";
import { allowedBy, answerOf, type CardAnswer } from "../queue/card-answer";
import type { PendingFile } from "../queue/entry";
import { answerCard } from "../queue/operations";
import { askedOnce, cardNamed, openCards, standingAs, waitingElsewhere, type Asked, type Standing } from "../view/cards";

/** How old an answer is changes what a card says, by the minute. */
const TICK_MS = 60_000;
const NOT_SAVED = "Could not save your answer on this phone. Try again.";

export type Give = (card: Card, given: CardAnswer, files?: readonly PendingFile[]) => void;

export interface Requests {
  /** False until the chat is read. */
  isRead: boolean;
  /** Any card of the chat, a used one too. */
  card: (id: string) => Card | undefined;
  /** What asks her, in the order it was asked. */
  asking: readonly Asked[];
  /** Answered, and not applied yet. */
  settling: readonly Card[];
  /** Undefined until they are read. */
  starts: readonly MachineStart[] | undefined;
  asksToStart: readonly MachineStart[];
  elsewhere: readonly { chat: Chat; asked: Asked }[];
  standing: (id: string) => Standing;
  /** By the minute. */
  now: number;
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

  const give: Give = (card, answer, files) => {
    const { id } = card;
    // Forward of the browser can bring back a sheet of a card that is answered.
    if (locked.current.has(id) || standingAs(id, phone.cards.get(), phone.queue.state.get().entries, Date.now()).kind !== "open") return;
    locked.current.add(id);
    const stand = (standing: Standing | undefined): void => setGiven((all) => ({ ...all, [id]: standing }));
    const send = async (): Promise<void> => {
      const change = allowedBy(card, answer);
      const confirmation = change && await phone.presence.confirm([lockedChangeLine(change.artifactId, change, await sha256Hex(confirmedWords(change)))]);
      stand({ kind: "sent", answer: answerOf(card, answer, files).label });
      await phone.queue.add(answerCard(card, answer, confirmation, files));
    };
    send().then(() => stand(undefined), (error: unknown) => stand({ kind: "open", failure: error instanceof AnswerError ? error.message : NOT_SAVED }))
      .finally(() => locked.current.delete(id));
  };
  const card = (id: string): Card | undefined => cardNamed(cards, id);
  const standing = (id: string): Standing => (card(id)?.status === "pending" ? given[id] : undefined) ?? standingAs(id, cards, entries, now);
  const open = openCards(cards, entries, now).filter(({ id }) => standing(id).kind === "open");
  const asking = useStore(phone.chats, (chats) => askedOnce(open, chats, chat));
  return {
    isRead: isRead || cards.length > 0,
    card,
    asking,
    settling: cards.filter(({ id }) => ["sent", "waiting"].includes(standing(id).kind)),
    starts,
    asksToStart: askingStarts(starts ?? []),
    elsewhere,
    standing,
    now,
    give
  };
};
