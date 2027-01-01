import { APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REQUEST_SIGNATURE_TOOL } from "../../../../shared/appMcpToolContracts";
import type { ChatUserQuestionAnswers, ChatUserQuestionSet } from "../../../../shared/types";
import { asRecord } from "../../../../shared/stableJson";

const QUESTION_ID = "q1";
const ONLY_LOCKED = "Only locked text and new decisions (Recommended)";
const EVERY_CHANGE = "Every change";
const NONE = "None";

/** What a paper's author asks once the User signed it (scenario 8 of papers'
 *  statuses, 2027-01-01), in the words she approved: the app keeps them, for
 *  the cheaper models translated them or left a line out. Its member works on
 *  meanwhile, as the card says. */
const SIGNED_PAPER_QUESTION: ChatUserQuestionSet = {
  questions: [{
    id: QUESTION_ID,
    question: "If the signed paper has to change, which changes need your approval first?\n\nWhile you decide, I keep working on everything else.",
    options: [
      { label: ONLY_LOCKED, description: "I make other changes and keep working. You sign them once, at the end." },
      { label: EVERY_CHANGE, description: "I publish a new version and do that part after you sign." },
      { label: NONE, description: "I go on with what I propose and redo it if you disagree." }
    ],
    multiSelect: false,
    allowsOther: true
  }],
  keepsWorking: true
};

/** The card an app_chat_ask_user call asks for with signedPaperChanges, alone; undefined for any other call. */
export function signedPaperQuestion(raw: unknown): ChatUserQuestionSet | undefined {
  const asked = asRecord(raw);
  if (asked?.signedPaperChanges !== true) return undefined;
  if (asked.questions !== undefined || asked.proposal !== undefined) throw new Error("Pass signedPaperChanges alone: the app writes this card. Ask anything else in a call of its own.");
  return SIGNED_PAPER_QUESTION;
}

export const SIGNED_PAPER_ASKED = "User has the card, and it holds nothing: go on with your work now, in this turn, by its first option until she answers. Her answer comes as a message whenever she gives it, and the card stays when she writes to you about something else: do not ask it again.";
export const SIGNED_PAPER_ASKS_ALREADY = "Your card about this still waits for User. Go on with your work by its first option until she answers.";

const LOCKED = `locked text with \`${APP_ARTIFACT_REQUEST_CHANGE_TOOL}\`, a new decision with a decision block in the paper`;
/** What each answer has its member do when the paper has to change: the table of the `papers` skill, at the
 *  moment it counts. Told only to follow the table, the cheaper models stopped and asked in the chat. */
const DO_NOW: Readonly<Record<string, string>> = {
  [ONLY_LOCKED]: `text that is not locked you edit, publish and sign at once, and go on. About the rest you ask in the paper (${LOCKED}) and wait for her answer with what depends on it.`,
  [EVERY_CHANGE]: `text that is not locked you edit, publish and sign, and ask her to sign it with \`${APP_ARTIFACT_REQUEST_SIGNATURE_TOOL}\`; you do that part after she signs. About the rest you ask in the paper (${LOCKED}) and wait for her answer with what depends on it.`,
  [NONE]: `you do that part at once the way you propose, and the paper says so: text that is not locked you edit, publish and sign; about the rest you ask in the paper (${LOCKED}) and do not wait for the answer. If she answers otherwise, you redo it.`
};

/** Said with her answer. */
export function signedPaperAnswered(answers: ChatUserQuestionAnswers): string {
  const now = DO_NOW[answers[QUESTION_ID]?.selected[0] ?? ""];
  return "Follow this from now on, also where you have asked her or done something else meanwhile. " +
    (now ? `When a step cannot be done as the signed paper says, or the paper has to change for another reason: ${now}` : "The table under \"A signed paper has to change\" in the `papers` skill has the ways to do it.") +
    " You do not stop to ask her about it in the chat.";
}
