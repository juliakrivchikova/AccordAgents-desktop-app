import type { ChatUserQuestionAnswers } from "../../shared/types";
import { USER_QUESTION_ANSWER_MAX_CHARS } from "../../shared/userQuestions";
import type { Draft, Pick } from "../data/drafts";
import type { Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";

/** One question of a card: a choice is a single one, a CLI's card has several. */
export interface Question {
  id: string;
  /** A word or two on what it is about, from the CLI. */
  header?: string;
  question: string;
  many: boolean;
  options: { id: string; label: string; description?: string; isRecommended?: boolean }[];
  takesOwn: boolean;
  isSecret?: boolean;
}

type Picks = Readonly<Record<string, Pick>>;

export const questionsOf = (card: Card): Question[] => {
  if (card.kind === "choice") {
    const options = card.options.map((option) => ({ ...option, isRecommended: option.id === card.recommendedOptionId }));
    return [{ id: card.id, question: card.summary || card.title, many: false, options, takesOwn: card.allowsCustomAnswer }];
  }
  return (card.questions ?? []).map(({ id, header, question, multiSelect, options, allowsOther, secret }) => ({
    // A CLI knows its options by their words.
    id, header, question, many: multiSelect, options: options.map((option) => ({ ...option, id: option.label })),
    // Without options there is nothing else to answer with.
    takesOwn: allowsOther || options.length === 0,
    ...(secret ? { isSecret: true } : {})
  }));
};

const offeredBy = (card: Card): string =>
  JSON.stringify([card.recommendedOptionId, ...questionsOf(card).map(({ id, options }) => [id, ...options.map((option) => option.id)])]);

/** What she has begun: nothing once the card offers other options. */
const begunOn = (card: Card, draft: Draft | undefined): Draft | undefined => draft?.offered === offeredBy(card) ? draft : undefined;

/** Her picks as the phone keeps them, without the words for secret questions. The recommended one is picked up front. */
const keptPicks = (card: Card, draft: Draft | undefined): Picks => Object.fromEntries(questionsOf(card).map(({ id, options }) =>
  [id, begunOn(card, draft)?.picks?.[id] ?? { options: options.filter(({ isRecommended }) => isRecommended).map((option) => option.id) }]));

/** Her answers so far, by question. */
export const picksOf = (card: Card, draft: Draft | undefined): Picks => {
  const secrets = begunOn(card, draft)?.secrets;
  return Object.fromEntries(Object.entries(keptPicks(card, draft)).map(([id, pick]) => [id, { ...pick, ...secrets?.[id] }]));
};

/** The draft with one of its answers changed. Her words for a secret question stand apart from what is written on the phone. */
export const withPick = (card: Card, draft: Draft | undefined, { id, isSecret }: Question, change: Partial<Pick>): Partial<Draft> => {
  const picks = keptPicks(card, draft);
  const secrets = begunOn(card, draft)?.secrets;
  const { own = secrets?.[id]?.own, note = secrets?.[id]?.note, ...rest } = change;
  return {
    offered: offeredBy(card),
    picks: { ...picks, [id]: { ...picks[id]!, ...(isSecret ? rest : change) } },
    secrets: isSecret ? { ...secrets, [id]: { own, note } } : secrets
  };
};

/** Whether a question is answered in her own words: picked, or without options the only way. */
export const isInOwnWords = ({ options }: Question, pick: Pick): boolean => options.length === 0 || pick.isOwn === true;

/** "Write your own answer" is picked, and nothing is written: she has not finished. */
export const isUnwritten = ({ options }: Question, pick: Pick): boolean => options.length > 0 && pick.isOwn === true && !pick.own?.trim();

export const isAnswered = (question: Question, pick: Pick): boolean =>
  pick.options.length > 0 || (isInOwnWords(question, pick) && Boolean(pick.own?.trim()));

/** A note goes with an answer, never alone. */
export const takesNote = (question: Question, pick: Pick): boolean => isAnswered(question, pick) || pick.isOwn === true;

/** What Submit sends; undefined while nothing is answered, or an answer is not finished. */
export const givenBy = (card: Card, picks: Picks): CardAnswer | undefined => {
  const isChoice = card.kind === "choice";
  // A CLI takes no longer words with its questions; a choice takes them whole.
  const wordsOf = (text = ""): string | undefined => (isChoice ? text.trim() : text.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS)) || undefined;
  const questions = questionsOf(card);
  if (questions.some((question) => isUnwritten(question, picks[question.id]!))) return undefined;
  const answers = questions.filter((question) => isAnswered(question, picks[question.id]!)).map((question) => {
    const pick = picks[question.id]!;
    const own = isInOwnWords(question, pick) ? wordsOf(pick.own) : undefined;
    const note = wordsOf(pick.note);
    return {
      id: question.id,
      selected: question.options.map(({ id }) => id).filter((id) => pick.options.includes(id)),
      ...(own ? { other: own } : {}),
      ...(note ? { note } : {})
    };
  });
  const [first] = answers;
  if (!first) return undefined;
  if (isChoice) {
    const { selected, other, note } = first;
    return { ...(other ? { custom: other } : { option: selected[0]! }), ...(note ? { note } : {}) };
  }
  const questionAnswers: ChatUserQuestionAnswers = Object.fromEntries(answers.map(({ id, ...answer }) => [id, answer]));
  return { questionAnswers };
};
