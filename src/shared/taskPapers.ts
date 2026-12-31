import { askedCards, askedChange, askedLockOf, isLockedChange } from "./lockedChange";
import { TASK_CARD_QUESTION_ID } from "./taskCards";
import type { ArtifactLock, ChatTaskBlock, ChatUserQuestionAnswer, ChatUserQuestionAnswers, ChatUserQuestionSet, DecisionAnswer, DecisionCard, DecisionComment, DecisionPlace } from "./types";

/**
 * Papers attached to a task (the User, 2026-12-30: «к таске должно быть можно
 * приаттачить артефакт, тогда десиженс из артефакта отображаются в задаче»).
 * While a task is open and somebody works on it, each open question of its
 * papers is one of the ordinary cards that block it (taskCards.ts): the
 * server raises them, and closes them once the question is answered in the
 * paper, reworded or gone, or the paper is taken off. Answered on the task, a
 * question is answered in its paper too, by the User alone.
 */
export const TASK_PAPERS_MAX = 20;

/** A paper of a task, as it is now. */
export interface TaskPaper {
  artifactId: string;
  /** The chat it was written in. */
  conversationId: string;
  name: string;
  version: number;
  /** Questions of it that wait for the User. */
  openDecisions?: number;
}

const RECOMMENDED = " (Recommended)";

/** An option as question cards show the one that is recommended. */
const shownLabel = ({ options, recommended }: DecisionCard, index: number): string => {
  const { label } = options[index]!;
  const marked = `${label}${RECOMMENDED}`;
  return index === recommended && !label.endsWith(RECOMMENDED) && !options.some((other) => other.label === marked) ? marked : label;
};

const lockedChangeQuestion = (name: string, now: string, next: string, why: string | undefined): string =>
  [`Change locked text in “${name}”?`, `Now: ${now}`, `New: ${next}`, ...(why ? [why] : [])].join("\n");

/** What a paper asks, as the card of a task asks it. `content`: the paper's text, for a question about locked text. */
export function paperQuestionSet(card: DecisionCard, name: string, content: string): ChatUserQuestionSet {
  const pieces = card.lock ? askedChange(content, card.lock) : [];
  const side = (without: "added" | "removed", whole: string): string => pieces.filter(({ kind }) => kind !== without).map(({ text }) => text).join("").trim() || whole;
  return {
    questions: [{
      id: TASK_CARD_QUESTION_ID,
      question: card.lock ? lockedChangeQuestion(name, side("added", card.lock.passage.quote), side("removed", card.lock.asked.to), card.lock.asked.why) : card.question,
      options: card.options.map(({ description }, index) => ({ label: shownLabel(card, index), ...(description ? { description } : {}) })),
      multiSelect: false, allowsOther: true
    }]
  };
}

/** Where such a question stands. */
export const paperQuestionPlace = (card: DecisionCard, paper: Pick<TaskPaper, "artifactId" | "name" | "version">): DecisionPlace => ({
  kind: "decision", artifactId: paper.artifactId, name: paper.name, version: paper.version, decisionId: card.id, question: card.question,
  ...(card.lock ? { wording: card.lock.asked.to } : {})
});

/** The User's answer to the card, as an answer to the paper's question; none
 *  when the paper does not ask it so any more. */
export function paperAnswer(
  place: DecisionPlace, given: ChatUserQuestionAnswer | undefined, paper: { content: string; locks?: readonly ArtifactLock[] }, comment: Pick<DecisionComment, "id" | "to" | "createdAt" | "confirmation">
): DecisionComment | undefined {
  const card = askedCards(paper.content, paper.locks).find(({ id }) => id === place.decisionId);
  if (!card || card.question !== place.question || (card.lock && askedLockOf(paper.locks, place)?.asked.to !== place.wording)) return undefined;
  const picked = given?.selected[0];
  if (picked === undefined) return given?.other ? { ...comment, place, text: given.other } : undefined;
  const option = card.options.find((_option, index) => shownLabel(card, index) === picked);
  return option && { ...comment, place: { ...place, option }, text: option.label };
}

/** An answer given in the paper, as the card of the task keeps it. */
export function answeredInPaper({ questions: [question] }: ChatUserQuestionSet, { option, words }: Pick<DecisionAnswer, "option" | "words">): ChatUserQuestionAnswers {
  const picked = option === undefined ? undefined : question!.options.find(({ label }) => label === option || label === `${option}${RECOMMENDED}`);
  return { [question!.id]: picked ? { selected: [picked.label] } : { selected: [], other: words ?? option ?? "" } };
}

/** The User's answers to a task's card, when it asks to change locked text of a paper: one that allows it is confirmed as it is in the paper. */
export function lockedChangeAnswered(block: Pick<ChatTaskBlock, "paper"> | undefined, answers: ChatUserQuestionAnswers | undefined): DecisionPlace | undefined {
  if (!block?.paper || !isLockedChange(block.paper)) return undefined;
  const label = answers?.[TASK_CARD_QUESTION_ID]?.selected[0];
  return { ...block.paper, ...(label === undefined ? {} : { option: { label } }) };
}
