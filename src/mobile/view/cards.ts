import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { Card } from "../protocol/cards";
import { isKind, type QueueEntry } from "../queue/entry";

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
