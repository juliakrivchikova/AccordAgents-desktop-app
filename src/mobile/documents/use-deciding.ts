import { createContext, useCallback, useMemo, useRef, useState } from "react";
import { confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import { sha256Hex } from "../../shared/hubDeviceClient";
import { askedCards } from "../../shared/lockedChange";
import type { DecisionCard } from "../../shared/types";
import { usePhone } from "../app/nav";
import type { DraftPlace, Pick as Picked } from "../data/drafts";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import { sendMessage } from "../queue/operations";
import { addresseeOf, allowedChanges, answersMessages, decisionsIn, unreadAnswers, withoutPicks, withPick, type Decision } from "../view/decisions";
import { memberNamed } from "../view/names";
import type { FoundDocument } from "./read-document";

export interface Deciding {
  of: (card: DecisionCard) => Decision | undefined;
  /** Picks a row, or changes her own words. Absent where the document is only read. */
  change?: (decision: Decision, change: Partial<Picked>) => void;
  /** Puts what is picked into the batch, or takes it out again. */
  batch?: (decision: Decision) => void;
  /** Sends what is picked, without the rest (the User, 2027-01-02). Call it from her tap: the system may ask for her face. */
  send?: (decision: Decision) => void;
  /** What is going, and why her last tap did not. */
  sending?: Decision;
  problem?: string;
}

/** The questions of the document on screen, for its cards. An earlier version has none: its cards only show what was asked. */
export const DecidingContext = createContext<Deciding | undefined>(undefined);

/** What she can do with the questions of a document, whatever her server makes of it. */
export interface Answering {
  deciding: Deciding;
  /** How many questions wait for her. */
  open?: number;
  /** Once she picked something: how many of the questions not sent have an answer. */
  answered?: { done: number; of: number };
  problem?: string;
  /** The one button under the document; absent while there is nothing for it to do. `busy`: from the tap until that is done, the system's question to her included; then a tap does nothing. */
  foot?: { label: string; busy?: boolean; disabled: boolean; note?: string; press: () => Promise<void> };
}

/** The questions of a document on a server of before papers kept her answers: her batch stays on this phone too until she sends it. */
export const useDeciding = ({ state, content = "", readAt }: FoundDocument, chat: Chat): Answering => {
  const { drafts, presence, queue, rows } = usePhone();
  const { record } = state;
  const place: DraftPlace = `document:${record.id}`;
  const draft = useStore(drafts.all)[place];
  const { entries } = useStore(queue.state);
  const cards = useMemo(() => askedCards(content, record.locks), [content, record]);
  const decisions = useMemo(() => decisionsIn(cards, record.decisions, draft, unreadAnswers(entries, record.id, readAt)), [cards, record, draft, entries, readAt]);
  const isTapped = useRef(false);
  /** All she picked, or one answer. */
  const [going, setGoing] = useState<"all" | Decision>();

  const keep = useCallback((card: DecisionCard, pick: Picked) => drafts.change(place, withPick(drafts.all.get()[place], card, pick)), [drafts, place]);
  // Her words change where they are; another row is no answer yet, and neither is an empty field.
  const change = useCallback(({ card, pick, isBatched }: Decision, next: Partial<Picked>) =>
    keep(card, { ...pick, ...next, ...(isBatched && next.own?.trim() ? {} : { saved: undefined }) }), [keep]);
  const batch = useCallback(({ card, pick, isBatched }: Decision) => keep(card, { ...pick, saved: isBatched ? undefined : "" }), [keep]);
  const isRead = Boolean(record.archivedAt);
  const to = addresseeOf(record, chat);
  const batched = isRead ? [] : decisions.filter(({ isBatched }) => isBatched);
  const open = isRead ? 0 : decisions.filter(({ made, isBatched }) => !made && !isBatched).length;
  const unsent = batched.length;
  // Who asked to change locked text need not be who owns the paper.
  const recipient = ({ lock }: DecisionCard): string => (lock && memberNamed(chat, lock.asked.by)?.id) ?? to!;
  const send = async (one?: Decision): Promise<void> => {
    // A second tap before it is on the disk, or while the system asks for her face, is the same tap.
    if (isTapped.current || !to || (!one && unsent === 0)) return;
    isTapped.current = true;
    setGoing(one ?? "all");
    drafts.change(place, { problem: undefined });
    const [sent, before] = [one ? [one] : batched, drafts.all.get()[place]];
    try {
      const changes = allowedChanges(sent);
      const confirmation = changes.length === 0 ? undefined
        : await presence.confirm(await Promise.all(changes.map(async (asked) => lockedChangeLine(record.id, asked, await sha256Hex(confirmedWords(asked))))));
      const messages = answersMessages(sent, { artifactId: record.id, name: record.name, version: record.headVersion }, recipient, confirmation);
      await queue.add(messages.flatMap((message) => sendMessage(chat, rows.get(), message)));
      drafts.change(place, withoutPicks(drafts.all.get()[place], sent.map(({ card }) => card), before));
      // The keyboard has nothing left to do, and would stand over the document.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    } catch (error) {
      drafts.change(place, { problem: `Not sent. ${failureOf(error).reason}` });
    } finally {
      isTapped.current = false;
      setGoing(undefined);
    }
  };
  const deciding: Deciding = {
    of: ({ id }) => decisions.find(({ card }) => card.id === id),
    ...(isRead ? {} : { change, batch, send: (one) => void send(one), problem: draft?.problem, ...(typeof going === "object" ? { sending: going } : {}) })
  };
  const label = unsent === 0 ? "Send" : unsent === 1 ? "Send 1 answer" : `Send ${unsent} answers`;
  return { deciding, open, problem: draft?.problem, ...(to && open + unsent > 0 ? { foot: { label, busy: going === "all", disabled: unsent === 0, press: () => send() } } : {}) };
};
