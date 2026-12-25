import type { PageAnswer } from "../protocol/answers";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { keepSame } from "./store";

/** What the phone holds of a chat: its messages without a hole, from some moment to the newest page. Kept whole on the phone. */
export interface ChatPage {
  conversationId: string;
  events: TimelineEvent[];
  cards: Card[];
  archived?: true;
  /** What to ask earlier messages with; absent when the chat's first one is here. */
  before?: string;
  /** Where the newest page began: what is held above it hears of no change by itself. */
  newestFrom?: string;
  /** The chat as last listed: the server lists no archived one, nor one of long ago. */
  chat?: Chat;
  /** When the newest part was asked for, by this phone's clock: what she did after it cannot be in it. */
  askedAt: string;
}

/**
 * The newest page replaces everything from its first message on. What is held
 * before that message stays if the message itself was held; if it was not,
 * something between them is missing, and the older part goes. The answer
 * names every card that waits, but of the used ones only its own messages':
 * those of the older part stay with it.
 */
export const withNewest = (held: ChatPage | undefined, conversationId: string, answer: PageAnswer, askedAt: string): ChatPage => {
  // An answer that was overtaken by a later one.
  if (held && held.askedAt > askedAt) return held;
  const joint = held ? held.events.findIndex((event) => event.id === answer.events[0]?.id) : -1;
  const removed = new Set(answer.removedNoteIds);
  const older = joint > 0 && held ? held.events.slice(0, joint).filter((event) => !removed.has(event.id)) : [];
  const before = joint >= 0 && held ? held.before : answer.before;
  const named = new Set(answer.cards?.map((card) => card.id));
  const olderIds = new Set<string | undefined>(older.map((event) => event.id));
  const used = held?.cards.filter((card) => card.status === "answered" && !card.waiting && olderIds.has(card.sourceMessageId) && !named.has(card.id)) ?? [];
  return keepSame(held, {
    conversationId,
    events: [...older, ...answer.events],
    cards: [...used, ...answer.cards ?? []],
    ...(answer.archived ? { archived: true } : {}),
    ...(before ? { before } : {}),
    ...(answer.events[0] ? { newestFrom: answer.events[0].id } : {}),
    ...(held?.chat ? { chat: held.chat } : {}),
    askedAt
  });
};

/** Earlier messages, asked for with `askedWith`. When what is held starts elsewhere by now, they would not join it. */
export const withEarlier = (held: ChatPage, answer: PageAnswer, askedWith: string): ChatPage => {
  if (held.before !== askedWith) return held;
  const { before: _, ...rest } = held;
  const known = new Set(held.events.map((event) => event.id));
  return { ...rest, events: [...answer.events.filter((event) => !known.has(event.id)), ...held.events], ...(answer.before ? { before: answer.before } : {}) };
};

/** One message read again by itself; no event: the chat has it no more. */
export const withEvent = (events: TimelineEvent[], id: string, event: TimelineEvent | undefined): TimelineEvent[] => events.flatMap((known) => known.id === id ? event ?? [] : known);

export const withMessage = (held: ChatPage, id: string, event: TimelineEvent | undefined): ChatPage => keepSame(held, { ...held, events: withEvent(held.events, id, event) });

/** What the newest page tells nothing of. */
export const aboveNewest = (page: ChatPage): TimelineEvent[] => page.events.slice(0, Math.max(0, page.events.findIndex((event) => event.id === page.newestFrom)));

export const isRunning = (event: TimelineEvent): boolean => event.role === "participant" && event.status === "pending";
