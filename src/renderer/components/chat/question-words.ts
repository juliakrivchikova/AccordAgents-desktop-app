import { isLockedChange } from "../../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "../../../shared/lockedChangeWords";
import { TASK_CONTINUE_BUTTON, TASK_STEP_BUTTON, TASK_STEP_DECLINE, taskBlockOf, taskCardKind, type TaskCardKind } from "../../../shared/taskCards";
import { RECOMMENDED } from "../../../shared/taskPapers";
import type { ChatAppToolApproval, ChatUserQuestionSet, DecisionPlace } from "../../../shared/types";
import { appSentence, t, tOwn } from "../../lib/i18n";

/** A card on a task, by its block in the chat or as the task keeps it. */
interface AskedOn {
  paper?: DecisionPlace;
  failure?: true;
  kind?: TaskCardKind;
}

/** What to do after a failure, and whether locked text of a paper may change,
 *  the app itself asks, not a member. */
const isAppsQuestion = (card: AskedOn | undefined): boolean =>
  card?.failure === true || card?.kind === "failure" || (card?.paper !== undefined && isLockedChange(card.paper));

/** A question as its task's card shows it: what the app wrote in
 *  it is in the User's language, the rest as its author wrote it. The options
 *  keep their order: an answer goes back with the label the card came with. */
export function shownQuestionSet(approval: ChatAppToolApproval, set: ChatUserQuestionSet): ChatUserQuestionSet {
  const block = taskBlockOf(approval);
  const apps = isAppsQuestion(block);
  const step = block && taskCardKind(set, block) === "step";
  if (!block?.paper && !apps && !step) return set;
  const say = (text: string): string => (apps ? t(appSentence(text)) : text);
  const label = (text: string): string =>
    step ? tOwn(text, TASK_STEP_BUTTON, TASK_STEP_DECLINE)
      : text.endsWith(RECOMMENDED) ? t("{name} (Recommended)", { name: text.slice(0, -RECOMMENDED.length) }) : say(text);
  return {
    ...set,
    questions: set.questions.map((question) => ({
      ...question,
      question: say(question.question),
      options: question.options.map((option) => ({ ...option, label: label(option.label), ...(option.description ? { description: say(option.description) } : {}) }))
    }))
  };
}

/** Its question in one line, and its answer. */
export const shownQuestionLine = (card: AskedOn, line: string): string => (isAppsQuestion(card) ? t(appSentence(line)) : line);
export const shownAnswer = (card: AskedOn | undefined, answer: string): string =>
  (isAppsQuestion(card) ? tOwn(answer, ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT, TASK_CONTINUE_BUTTON) : answer);
