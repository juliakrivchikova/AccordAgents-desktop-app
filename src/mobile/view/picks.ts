import { shownRequestAnswer } from "../../shared/lockedChangeWords";
import { linkedQuestion } from "../../shared/signedPaperWords";
import type { ChatImageAttachment, ChatUserQuestionAnswers } from "../../shared/types";
import { USER_QUESTION_ANSWER_MAX_CHARS } from "../../shared/userQuestions";
import type { Draft, Pick } from "../data/drafts";
import type { Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";
import type { PendingFile } from "../queue/entry";

/** One question of a card: a choice is a single one, a CLI's card has several. */
export interface Question {
  id: string;
  /** A word or two on what it is about, from the CLI. */
  header?: string;
  question: string;
  /** The same, with the paper it names as a link to it. */
  linked?: string;
  many: boolean;
  options: { id: string; label: string; description?: string; picture?: ChatImageAttachment; isRecommended?: boolean }[];
  takesOwn: boolean;
  isSecret?: boolean;
  /** Its answer takes files: not a secret one, nor one that a paper keeps. */
  takesFiles?: boolean;
  /** With this option alone it takes a note: what she would change instead of a change of locked text. */
  asksWhy?: string;
}

type Picks = Readonly<Record<string, Pick>>;

export const questionsOf = (card: Card): Question[] => {
  if (card.kind === "choice") {
    const options = card.options.map((option) => ({ ...option, isRecommended: option.id === card.recommendedOptionId }));
    return [{ id: card.id, question: card.summary || card.title, many: false, options, takesOwn: card.allowsCustomAnswer, takesFiles: true }];
  }
  // To a change of locked text she says yes or no, whatever a server from before 2027 offers too.
  const allows = card.blocksTask?.lockedChange?.option;
  return (card.questions ?? []).map(({ id, header, question, paper, multiSelect, options, allowsOther, secret }) => ({
    // A CLI knows its options by their words.
    id, header, question, linked: linkedQuestion({ question, paper }), many: multiSelect, options: options.map((option) => ({ ...option, id: option.label, ...(allows ? { label: shownRequestAnswer(option.label) } : {}) })),
    // Without options there is nothing else to answer with.
    takesOwn: (allowsOther && !allows) || options.length === 0,
    ...(allows ? { asksWhy: options.find(({ label }) => label !== allows)?.label } : {}),
    ...(secret ? { isSecret: true } : {}),
    takesFiles: !secret && !paper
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
export const isInOwnWords = ({ options, takesOwn }: Question, pick: Pick): boolean => options.length === 0 || (takesOwn && pick.isOwn === true);

/** `files`: what she attached to the card's answers. */
export const isAnswered = (question: Question, pick: Pick, files: readonly PendingFile[] = []): boolean =>
  pick.options.length > 0 || (isInOwnWords(question, pick) && (Boolean(pick.own?.trim()) || files.some((file) => file.for === question.id)));

/** A note goes with an answer, never alone. */
export const takesNote = (question: Question, pick: Pick): boolean =>
  question.asksWhy === undefined ? isAnswered(question, pick) || pick.isOwn === true : pick.options.includes(question.asksWhy);

/** Whether its note stands open: what is attached is not out of sight either, unless she closed it. */
export const isNoteOpen = ({ hasNoteOpen }: Pick, hasFiles: boolean): boolean => hasNoteOpen ?? hasFiles;

/** What Submit sends, without the questions she left; undefined while nothing is answered. */
export const givenBy = (card: Card, picks: Picks, files: readonly PendingFile[] = []): CardAnswer | undefined => {
  const isChoice = card.kind === "choice";
  // A CLI takes no longer words with its questions; a choice takes them whole.
  const wordsOf = (text = ""): string | undefined => (isChoice ? text.trim() : text.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS)) || undefined;
  const answers = questionsOf(card).filter((question) => isAnswered(question, picks[question.id]!, files)).map((question) => {
    const pick = picks[question.id]!;
    const own = isInOwnWords(question, pick) ? wordsOf(pick.own) : undefined;
    const note = takesNote(question, pick) ? wordsOf(pick.note) : undefined;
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
    // A note belongs to an option: her own words say it all.
    return selected.length === 0 ? { custom: other ?? "" } : { option: selected[0]!, ...(note ? { note } : {}) };
  }
  const questionAnswers: ChatUserQuestionAnswers = Object.fromEntries(answers.map(({ id, ...answer }) => [id, answer]));
  return { questionAnswers };
};

/** Those of her files that go with an answer: not what she attached to one she left since. */
export const sentFiles = (given: CardAnswer, files: readonly PendingFile[]): PendingFile[] =>
  "questionAnswers" in given ? files.filter((file) => file.for !== undefined && file.for in given.questionAnswers) : "custom" in given ? [...files] : [];
