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
  // An answer that reaches the chat's first message is the whole of it.
  const joint = held && answer.before ? held.events.findIndex((event) => event.id === answer.events[0]?.id) : -1;
  const removed = new Set(answer.removedNoteIds);
  const older = joint > 0 && held ? held.events.slice(0, joint).filter((event) => !removed.has(event.id)) : [];
  const events = [...older, ...answer.events];
  const before = joint >= 0 && held ? cursorFor(events, held) : answer.before;
  const named = new Set(answer.cards?.map((card) => card.id));
  const olderIds = new Set<string | undefined>(older.map((event) => event.id));
  const used = held?.cards.filter((card) => isUsed(card) && olderIds.has(card.sourceMessageId) && !named.has(card.id)) ?? [];
  return keepSame(held, {
    conversationId,
    events,
    cards: [...used, ...answer.cards ?? []],
    ...(answer.archived ? { archived: true } : {}),
    ...(before ? { before } : {}),
    ...(answer.events[0] ? { newestFrom: answer.events[0].id } : {}),
    ...(held?.chat ? { chat: held.chat } : {}),
    askedAt
  });
};

/** A page held from before, with the cards that wait by the word of a list asked for later: one closed on another device is not offered again. */
export const withListed = (held: ChatPage, waiting: readonly Card[] | undefined, askedAt: string | undefined): ChatPage => {
  if (!waiting || !askedAt || askedAt <= held.askedAt) return held;
  const named = new Set(waiting.map((card) => card.id));
  // The list does not name an approved one that is still being applied.
  return keepSame(held, { ...held, cards: [...held.cards.filter((card) => card.status === "answered" && !named.has(card.id)), ...waiting] });
};

/** Answered, and the member has taken the answer. */
const isUsed = (card: Card): boolean => card.status === "answered" && !card.waiting;

/** What to ask earlier messages with once `held` became `events`: the server knows nothing before a message it has no more. */
const cursorFor = (events: readonly TimelineEvent[], held: ChatPage): string | undefined => {
  const isGone = held.events.some((event) => event.id === held.before) && !events.some((event) => event.id === held.before);
  return isGone ? events[0]?.id : held.before;
};

/** Earlier messages, asked for with `askedWith`. When what is held starts elsewhere by now, they would not join it. */
export const withEarlier = (held: ChatPage, answer: PageAnswer, askedWith: string): ChatPage => {
  if (held.before !== askedWith) return held;
  const { before: _, ...rest } = held;
  const known = new Set(held.events.map((event) => event.id));
  return { ...rest, events: [...answer.events.filter((event) => !known.has(event.id)), ...held.events], ...(answer.before ? { before: answer.before } : {}) };
};

/** One message read again by itself; no event: the chat has it no more. */
export const withMessage = (held: ChatPage, id: string, event: TimelineEvent | undefined): ChatPage => {
  const events = held.events.flatMap((known) => known.id === id ? event ?? [] : known);
  return { ...held, events, before: cursorFor(events, held) };
};

/** Answers still running above the newest page: nothing but asking for each brings its end. */
export const runningAbove = (page: ChatPage): string[] => {
  const newest = page.events.findIndex((event) => event.id === page.newestFrom);
  return page.events.slice(0, Math.max(0, newest)).filter(isRunning).map((event) => event.id);
};

export const isRunning = (event: TimelineEvent): boolean => event.role === "participant" && event.status === "pending";
