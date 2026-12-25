import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import type { Card } from "../protocol/cards";
import { isKind, isOwed, type QueueEntry } from "../queue/entry";

/** An answer nobody applied stops holding its card after so long: on its way, and once her server has taken it. */
const OWED_MS = 10 * 60_000;
const TAKEN_MS = 60 * 60_000;

/**
 * The cards of a chat as last heard: its page and the list of chats both name
 * them, and the later one says which still ask. A list that carries no cards
 * says nothing about them.
 */
export const cardsOf = (chatId: string, list: ChatList, page: ChatPage | undefined): readonly Card[] => {
  const listed = list.chats?.find((chat) => chat.id === chatId)?.pendingCards;
  const held = page?.cards ?? [];
  if (!listed || (page && page.askedAt >= (list.askedAt ?? ""))) return held;
  const ids = new Set(listed.map(({ id }) => id));
  return [...held.filter((card) => card.status !== "pending" && !ids.has(card.id)), ...listed];
};

/** Whether her last answer to it holds a card: not one that came back, nor one that nobody applied. */
const isAnswered = ({ id, refusedAnswers }: Card, entries: readonly QueueEntry[], now: number): boolean => {
  const answer = entries.filter((entry) => isKind(entry, "card.answer"))
    .filter(({ payload, status }) => payload.cardId === id && status !== "superseded")
    .sort((left, right) => left.order - right.order).at(-1);
  if (!answer || answer.status === "refused" || refusedAnswers?.some(({ operationId }) => operationId === answer.eventId)) return false;
  return isOwed(answer) ? now - Date.parse(answer.createdAt) < OWED_MS : now - Date.parse(answer.updatedAt) < TAKEN_MS;
};

/** What still waits for her, in the order it was asked: without what she has answered on this phone, unless the answer came back. */
export const openCards = (cards: readonly Card[], entries: readonly QueueEntry[], now = Date.now()): Card[] =>
  cards.filter((card) => card.status === "pending" && !isAnswered(card, entries, now)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));

/** A request in a few words, where the card itself is not drawn. */
export const cardLabel = ({ title, questions }: Card, names: SessionsViewNames | undefined): string => {
  if (questions && questions.length > 1) return `${questions.length} questions`;
  return sessionsViewSummaryText(questions?.[0]?.header || title, names) || "Question";
};
