import { answerText, type AnswerWords } from "./decisionCards";
import { askedCards, askedWordings, askedLockOf, asksWhy, changeOfPlace, isLockedChange } from "./lockedChange";
import { TASK_CARD_QUESTION_ID } from "./taskCards";
import type { ArtifactLock, ChatTaskBlock, ChatUserQuestionAnswer, ChatUserQuestionAnswers, ChatUserQuestionSet, DecisionCard, DecisionComment, DecisionPlace, PaperSignRequest, PaperStatus } from "./types";

/**
 * Papers attached to a task (the User, 2026-12-30: «к таске должно быть можно
 * приаттачить артефакт, тогда десиженс из артефакта отображаются в задаче»).
 * While a task is open and somebody works on it, each open question of its
 * papers blocks it as its cards do (taskCards.ts): the server raises them, and
 * closes them once the question is answered in the paper, reworded or gone, or
 * the paper is taken off. She sees them as one row that opens the paper; an
 * older app shows each card, and answered there a question is answered in its
 * paper too, by the User alone.
 */
export const TASK_PAPERS_MAX = 20;

/** A paper of a task, as it is now. */
export interface TaskPaper {
  artifactId: string;
  /** The chat it was written in. */
  conversationId: string;
  name: string;
  version: number;
  /** Where it stands; absent from a server of before statuses. */
  status?: PaperStatus;
  /** Questions of it that wait for the User. */
  openDecisions?: number;
}

/** The papers a tool call names for a task, each once, or why they cannot be read. */
export function askedPapers(value: unknown): string[] | string {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id.trim())) return "papers is a list of papers' ids (artifactId).";
  const papers = [...new Set((value as string[]).map((id) => id.trim()))];
  return papers.length > TASK_PAPERS_MAX ? `A task keeps at most ${TASK_PAPERS_MAX} papers.` : papers;
}

/** What a member is told when the papers it attached did not get to the task. */
export const PAPERS_NOT_KEPT_NOTE = "The User's server is older than papers on tasks: the paper was not attached (the rest of the change was). It keeps them once it is updated.";
/** What a member is told when a paper's open questions hold the task it attached the paper to. */
export const PAPERS_ASK_NOTE = "The open questions of its papers are the task's cards now, and it is blocked until User answers them: do not repeat them in your reply or raise them again.";

/** What a member does once it wrote a paper with questions: on a task they are its cards. Conditional and last in the answer, it was passed over (Haiku, 2026-12-31). */
export const PAPER_NEXT_STEP = "Before you reply, put this paper on the task of the work it is about: addPapers in app_tasks_update, or, when that work has no task on the board yet, papers in app_tasks_create (assignee self when you will do it). There its questions block the task and User is asked them; until then the paper is on no task. Skip this only when it is about no work to be done.";

/** What a paper's question adds to the option its author advises, where a task asks it. */
export const RECOMMENDED = " (Recommended)";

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
  const change = card.lock && askedWordings(content, card.lock);
  return {
    questions: [{
      id: TASK_CARD_QUESTION_ID,
      question: change ? lockedChangeQuestion(name, change.now, change.next, card.lock?.asked.why) : card.question,
      options: card.options.map(({ description }, index) => ({ label: shownLabel(card, index), ...(description ? { description } : {}) })),
      // To a change of locked text she says yes or no; what is wrong with it is the answer's note.
      multiSelect: false, allowsOther: !card.lock
    }]
  };
}

/** Where such a question stands. */
export const paperQuestionPlace = (card: DecisionCard, paper: Pick<TaskPaper, "artifactId" | "name" | "version"> & Pick<DecisionPlace, "conversationId" | "draft">): DecisionPlace => ({
  kind: "decision", artifactId: paper.artifactId, name: paper.name, version: paper.version, ...(paper.draft ? { draft: true as const } : {}), decisionId: card.id, question: card.question,
  ...(card.lock ? changeOfPlace(card.lock) : {}), ...(paper.conversationId ? { conversationId: paper.conversationId } : {})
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
  return option && { ...comment, place: { ...place, option }, text: answerText({ option: option.label, ...(asksWhy(card, option.label) ? { why: given?.note } : {}) }) };
}

/** A request to sign a paper, as the card of a task asks it (the User, 2026-12-31). */
export const SIGN_OPTIONS = { sign: "Sign", notNow: "Not now" } as const;
export const signQuestionSet = (name: string, version: number): ChatUserQuestionSet => ({
  questions: [{ id: TASK_CARD_QUESTION_ID, question: `Sign “${name}” v${version}?`, options: [{ label: SIGN_OPTIONS.sign }, { label: SIGN_OPTIONS.notNow }], multiSelect: false, allowsOther: false }]
});
export const signQuestionPlace = (paper: Pick<TaskPaper, "artifactId" | "name"> & Pick<DecisionPlace, "conversationId">, { id, version, by }: PaperSignRequest): DecisionPlace => ({
  kind: "decision", artifactId: paper.artifactId, name: paper.name, version, decisionId: `sign ${id}`, question: `Sign “${paper.name}” v${version}?`, sign: { requestId: id, version, by },
  ...(paper.conversationId ? { conversationId: paper.conversationId } : {})
});
/** Whether her answer to such a card signs the paper. */
export const signAnswer = (given: ChatUserQuestionAnswer | undefined): boolean => given?.selected[0] === SIGN_OPTIONS.sign;

/** An answer given in the paper, as the card of the task keeps it. */
export function answeredInPaper({ questions: [question] }: ChatUserQuestionSet, { option, words, why }: AnswerWords): ChatUserQuestionAnswers {
  const picked = option === undefined ? undefined : question!.options.find(({ label }) => label === option || label === `${option}${RECOMMENDED}`);
  return { [question!.id]: picked ? { selected: [picked.label], ...(why ? { note: why } : {}) } : { selected: [], other: words ?? option ?? "" } };
}

/** The User's answers to a task's card, when it asks to change locked text of a paper: one that allows it is confirmed as it is in the paper. */
export function lockedChangeAnswered(block: Pick<ChatTaskBlock, "paper"> | undefined, answers: ChatUserQuestionAnswers | undefined): DecisionPlace | undefined {
  if (!block?.paper || !isLockedChange(block.paper)) return undefined;
  const label = answers?.[TASK_CARD_QUESTION_ID]?.selected[0];
  return { ...block.paper, ...(label === undefined ? {} : { option: { label } }) };
}
