import type { Card } from "../protocol/cards";
import { isKind, type QueueEntry } from "../queue/entry";

/** What still waits for her, in the order it was asked: without what she has answered on this phone, unless the answer came back. */
export const openCards = (cards: readonly Card[], entries: readonly QueueEntry[]): Card[] => {
  const answers = entries.filter((entry) => isKind(entry, "card.answer")).filter((entry) => entry.status !== "refused");
  const isAnswered = ({ id, refusedAnswers }: Card): boolean =>
    answers.some(({ eventId, payload }) => payload.cardId === id && !refusedAnswers?.some(({ operationId }) => operationId === eventId));
  return cards.filter((card) => card.status === "pending" && !isAnswered(card)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
};
