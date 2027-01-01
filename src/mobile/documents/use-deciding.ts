import { createContext, useCallback, useMemo, useRef } from "react";
import { artifactLastAuthor } from "../../shared/artifacts";
import { confirmedWords, lockedChangeLine } from "../../shared/confirmedChange";
import { sha256Hex } from "../../shared/hubDeviceClient";
import type { HubArtifactState } from "../../shared/hubOps";
import { askedCards } from "../../shared/lockedChange";
import type { DecisionCard } from "../../shared/types";
import { usePhone } from "../app/nav";
import type { DraftPlace, Pick as Picked } from "../data/drafts";
import { PRESENCE_NAME } from "../data/presence";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import { sendMessage } from "../queue/operations";
import { allowedChanges, answersMessages, decisionsIn, unreadAnswers, withDecision, type Decision } from "../view/decisions";
import { mainSessionOf } from "../view/members";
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
  const isSending = useRef(false);

  const change = useCallback((decision: Decision, picked: Partial<Picked>) => drafts.change(place, withDecision(drafts.all.get()[place], decision, picked)), [drafts, place]);
  const isRead = Boolean(record.archivedAt);
  const deciding = useMemo((): Deciding => ({
    of: ({ id }) => decisions.find(({ card }) => card.id === id),
    ...(isRead ? {} : { change })
  }), [decisions, isRead, change]);

  const to = writerOf(state, chat);
  const open = isRead ? 0 : decisions.filter(({ made }) => !made).length;
  const unsent = isRead ? 0 : decisions.filter(({ given }) => given).length;
  // Who asked to change locked text need not be who wrote the version.
  const recipient = ({ lock }: DecisionCard): string => (lock && memberNamed(chat, lock.asked.by)?.id) ?? to!;
  const send = async (): Promise<void> => {
    // A second tap before it is on the disk, or while the system asks for her face, is the same tap.
    if (isSending.current || !to || unsent === 0) return;
    isSending.current = true;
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
      isSending.current = false;
    }
  };
  return { deciding, open, ...(to && open + unsent > 0 ? { unsent } : {}), problem: draft?.problem, send };
};

/** Whom her answers go to: the member who last wrote a version, else the main session. */
const writerOf = ({ projection, revisions }: HubArtifactState, chat: Chat): string | undefined => {
  const authors = new Map(revisions.map(({ versionEventId, author }) => [versionEventId, author]));
  const author = artifactLastAuthor(projection.flatMap(({ version, versionEventId }) => authors.has(versionEventId) ? [{ version, author: authors.get(versionEventId)! }] : []));
  return (author && memberNamed(chat, author)?.id) ?? mainSessionOf(chat) ?? chat.members?.[0]?.id;
};
