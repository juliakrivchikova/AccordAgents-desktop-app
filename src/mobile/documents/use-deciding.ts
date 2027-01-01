import { createContext, useCallback, useMemo, useRef, useState } from "react";
import { confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import { sha256Hex } from "../../shared/hubDeviceClient";
import { askedCards } from "../../shared/lockedChange";
import type { DecisionCard } from "../../shared/types";
import { usePhone } from "../app/nav";
import type { DraftPlace, Pick as Picked } from "../data/drafts";
import { PRESENCE_NAME } from "../data/presence";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import { sendMessage } from "../queue/operations";
import { addresseeOf, allowedChanges, answersMessages, decisionsIn, unreadAnswers, withDecision, type Decision } from "../view/decisions";
import { memberNamed } from "../view/names";
import type { FoundDocument } from "./read-document";

export interface Deciding {
  of: (card: DecisionCard) => Decision | undefined;
  /** Picks, or changes her own words. Absent where the document is only read. */
  change?: (decision: Decision, change: Partial<Picked>) => void;
}

/** The questions of the document on screen, for its cards. An earlier version has none: its cards only show what was asked. */
export const DecidingContext = createContext<Deciding | undefined>(undefined);

interface Answers {
  deciding: Deciding;
  /** How many questions wait for her. */
  open: number;
  /** How many answers she has not sent; absent where there is nothing to answer. */
  unsent?: number;
  problem?: string;
  /** From the tap until her answers are in the queue, the system's question to her included. */
  isSending: boolean;
  send: () => Promise<void>;
}

/** The questions of a document's current version, what she picks, and the way to send it. */
export const useDeciding = ({ state, content = "", readAt }: FoundDocument, chat: Chat): Answers => {
  const { drafts, presence, queue, rows } = usePhone();
  const { record } = state;
  const place: DraftPlace = `document:${record.id}`;
  const draft = useStore(drafts.all)[place];
  const { entries } = useStore(queue.state);
  const cards = useMemo(() => askedCards(content, record.locks, PRESENCE_NAME), [content, record]);
  const decisions = useMemo(() => decisionsIn(cards, record.decisions, draft, unreadAnswers(entries, record.id, readAt)), [cards, record, draft, entries, readAt]);
  const isTapped = useRef(false);
  const [isSending, setSending] = useState(false);

  const change = useCallback((decision: Decision, picked: Partial<Picked>) => drafts.change(place, withDecision(drafts.all.get()[place], decision, picked)), [drafts, place]);
  const isRead = Boolean(record.archivedAt);
  const deciding = useMemo((): Deciding => ({
    of: ({ id }) => decisions.find(({ card }) => card.id === id),
    ...(isRead ? {} : { change })
  }), [decisions, isRead, change]);

  const to = addresseeOf(record, chat);
  const open = isRead ? 0 : decisions.filter(({ made }) => !made).length;
  const unsent = isRead ? 0 : decisions.filter(({ given }) => given).length;
  // Who asked to change locked text need not be who owns the paper.
  const recipient = ({ lock }: DecisionCard): string => (lock && memberNamed(chat, lock.asked.by)?.id) ?? to!;
  const send = async (): Promise<void> => {
    // A second tap before it is on the disk, or while the system asks for her face, is the same tap.
    if (isTapped.current || !to || unsent === 0) return;
    isTapped.current = true;
    setSending(true);
    try {
      const changes = allowedChanges(decisions);
      const confirmation = changes.length === 0 ? undefined
        : await presence.confirm(await Promise.all(changes.map(async (asked) => lockedChangeLine(record.id, asked, await sha256Hex(confirmedWords(asked))))));
      const messages = answersMessages(decisions, { artifactId: record.id, name: record.name, version: record.headVersion }, recipient, confirmation);
      await queue.add(messages.flatMap((message) => sendMessage(chat, rows.get(), message)));
      drafts.clear(place);
      // The keyboard has nothing left to do, and would stand over the document.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    } catch (error) {
      drafts.change(place, { problem: `Not sent. ${failureOf(error).reason}` });
    } finally {
      isTapped.current = false;
      setSending(false);
    }
  };
  return { deciding, open, ...(to && open + unsent > 0 ? { unsent } : {}), problem: draft?.problem, isSending, send };
};
