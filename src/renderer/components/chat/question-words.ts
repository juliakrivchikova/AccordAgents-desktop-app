import { isLockedChange } from "../../../shared/lockedChange";
import { ACCEPT_CHANGE, DECLINE_CHANGE, shownRequestAnswer } from "../../../shared/lockedChangeWords";
import { EVERY_CHANGE, linkedQuestion, NO_CHANGES, ONLY_LOCKED_CHANGES } from "../../../shared/signedPaperWords";
import { TASK_CONTINUE_BUTTON, TASK_STEP_BUTTON, TASK_STEP_DECLINE, taskBlockOf, taskCardKind, type TaskCardKind } from "../../../shared/taskCards";
import { RECOMMENDED } from "../../../shared/taskPapers";
import type { ChatAppToolApproval, ChatUserQuestion, ChatUserQuestionSet, DecisionPlace } from "../../../shared/types";
import { appSentence, t, tOwn } from "../../lib/i18n";

/** A card on a task, by its block in the chat or as the task keeps it, or one that holds no work (ChatUserQuestionSet). */
interface AskedOn {
  keepsWorking?: true;
  paper?: DecisionPlace;
  failure?: true;
  kind?: TaskCardKind;
}

/** What to do after a failure, whether locked text of a paper may change, and
 *  which changes of a signed one need her approval, the app itself asks, not a
 *  member. */
const isAppsQuestion = (card: AskedOn | undefined): boolean =>
  card?.keepsWorking === true || card?.failure === true || card?.kind === "failure" || (card?.paper !== undefined && isLockedChange(card.paper));

const labelSaid = (text: string, say: (name: string) => string): string =>
  text.endsWith(RECOMMENDED) ? t("{name} (Recommended)", { name: say(text.slice(0, -RECOMMENDED.length)) }) : say(text);

/** A question as its task's card shows it: what the app wrote in
 *  it is in the User's language, the rest as its author wrote it. The options
 *  keep their order: an answer goes back with the label the card came with. */
export function shownQuestionSet(approval: ChatAppToolApproval, set: ChatUserQuestionSet): ChatUserQuestionSet {
  const block = taskBlockOf(approval);
  const apps = isAppsQuestion(block ?? set);
  const step = block && taskCardKind(set, block) === "step";
  if (!block?.paper && !apps && !step) return set;
  const say = (text: string): string => (apps ? t(appSentence(shownRequestAnswer(text))) : text);
  const label = (text: string): string =>
    step ? tOwn(text, TASK_STEP_BUTTON, TASK_STEP_DECLINE) : labelSaid(text, say);
  return {
    ...set,
    questions: set.questions.map((question) => ({
      ...question,
      question: say(question.question),
      options: question.options.map((option) => ({ ...option, label: label(option.label), ...(option.description ? { description: say(option.description) } : {}) }))
    }))
  };
}

/** A question of the app's that names a paper, with a link in the name's place (LinkedText); undefined for any other. */
export function shownLinkedQuestion(question: ChatUserQuestion): string | undefined {
  const linked = linkedQuestion(question);
  return linked && t(appSentence(linked));
}

/** Its question in one line, and its answer. */
export const shownQuestionLine = (card: AskedOn, line: string): string => (isAppsQuestion(card) ? t(appSentence(line)) : line);
export const shownAnswer = (card: AskedOn | undefined, answer: string): string =>
  (isAppsQuestion(card)
    ? labelSaid(answer, (own) => tOwn(shownRequestAnswer(own), ACCEPT_CHANGE, DECLINE_CHANGE, TASK_CONTINUE_BUTTON, ONLY_LOCKED_CHANGES, EVERY_CHANGE, NO_CHANGES))
    : answer);
