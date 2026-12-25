import type { ChatUserQuestionAnswers } from "../../shared/types";
import { USER_QUESTION_ANSWER_MAX_CHARS } from "../../shared/userQuestions";
import type { Draft, Pick } from "../data/drafts";
import type { Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";

/** One question of a card: a choice is a single one, a CLI's card has several. */
export interface Question {
  id: string;
  question: string;
  many: boolean;
  options: { id: string; label: string; description?: string; isRecommended?: boolean }[];
  takesOwn: boolean;
  isSecret?: boolean;
}

const UNTOUCHED: Pick = { options: [] };

export const questionsOf = (card: Card): Question[] => {
  if (card.kind === "choice") {
    const options = card.options.map((option) => ({ ...option, isRecommended: option.id === card.recommendedOptionId }));
    return [{ id: card.id, question: card.summary || card.title, many: false, options, takesOwn: card.allowsCustomAnswer }];
  }
  return (card.questions ?? []).map(({ id, question, multiSelect, options, allowsOther, secret }) => ({
    // A CLI knows its options by their words.
    id, question, many: multiSelect, options: options.map((option) => ({ ...option, id: option.label })),
    // Without options there is nothing else to answer with.
    takesOwn: allowsOther || options.length === 0,
    ...(secret ? { isSecret: true } : {})
  }));
};

/** What a card offers, told apart: a draft made for other options is not this card's. */
export const offeredBy = (card: Card): string =>
  JSON.stringify([card.recommendedOptionId, ...questionsOf(card).map(({ id, options }) => [id, ...options.map((option) => option.id)])]);

/** Her answers so far, by question: the recommended one is picked up front. */
export const picksOf = (card: Card, draft: Draft | undefined): Readonly<Record<string, Pick>> => {
  const kept = draft?.offered === offeredBy(card) ? draft.picks : undefined;
  return Object.fromEntries(questionsOf(card).map(({ id, options, isSecret }) => {
    const recommended = options.filter(({ isRecommended }) => isRecommended).map((option) => option.id);
    const pick = kept?.[id] ?? { ...UNTOUCHED, options: recommended };
    return [id, isSecret ? { ...pick, own: draft?.secrets?.[id] } : pick];
  }));
};

const wordsOf = (text: string | undefined): string | undefined => text?.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS) || undefined;

const isAnsweredInOwnWords = ({ options }: Question, pick: Pick): boolean => options.length === 0 || pick.isOwn === true;

/** What Submit sends; undefined while nothing is answered. */
export const givenBy = (card: Card, picks: Readonly<Record<string, Pick>>): CardAnswer | undefined => {
  const answers = questionsOf(card).flatMap((question) => {
    const pick = picks[question.id] ?? UNTOUCHED;
    const own = isAnsweredInOwnWords(question, pick) ? wordsOf(pick.own) : undefined;
    const selected = question.options.map(({ id }) => id).filter((id) => pick.options.includes(id));
    const note = wordsOf(pick.note);
    return selected.length > 0 || own ? [{ id: question.id, selected, own, note }] : [];
  });
  const first = answers[0];
  if (!first) return undefined;
  if (card.kind === "choice") return { ...(first.own ? { custom: first.own } : { option: first.selected[0]! }), ...(first.note ? { note: first.note } : {}) };
  const questionAnswers: ChatUserQuestionAnswers = Object.fromEntries(answers.map(({ id, selected, own, note }) =>
    [id, { selected, ...(own ? { other: own } : {}), ...(note ? { note } : {}) }]));
  return { questionAnswers };
};
