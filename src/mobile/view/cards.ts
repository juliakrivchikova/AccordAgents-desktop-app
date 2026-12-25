import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import type { Card } from "../protocol/cards";
import { isKind, type QueueEntry } from "../queue/entry";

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

/** What still waits for her, in the order it was asked: without what she has answered on this phone, unless the answer came back. */
export const openCards = (cards: readonly Card[], entries: readonly QueueEntry[]): Card[] => {
  const answers = entries.filter((entry) => isKind(entry, "card.answer")).filter((entry) => entry.status !== "refused");
  const isAnswered = ({ id, refusedAnswers }: Card): boolean =>
    answers.some(({ eventId, payload }) => payload.cardId === id && !refusedAnswers?.some(({ operationId }) => operationId === eventId));
  return cards.filter((card) => card.status === "pending" && !isAnswered(card)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
};

/** A request in a few words, where the card itself is not drawn. */
export const cardLabel = ({ title, questions }: Card, names: SessionsViewNames | undefined): string => {
  if (questions && questions.length > 1) return `${questions.length} questions`;
  return sessionsViewSummaryText(questions?.[0]?.header || title, names) || "Question";
};
