import type { Given, GivenAnswers, ChatUserQuestionAnswer, ChatUserQuestionSet } from "../../../shared/types";
import { USER_QUESTION_ANSWER_MAX_CHARS } from "../../../shared/userQuestions";
import { attachedInputsOf } from "./use-attached-files";
import type { PendingChatImage } from "./use-chat-composer-images";

/** What is picked, typed and attached for one question before Submit. */
export interface QuestionDraft {
  selected: string[];
  otherOn: boolean;
  other: string;
  note: string;
  files: PendingChatImage[];
}

export const EMPTY_QUESTION_DRAFT: QuestionDraft = { selected: [], otherOn: false, other: "", note: "", files: [] };

/** The answers the drafts make: only questions answered. None while a file of one of these is still read, or could not be attached. */
export function userQuestionDraftAnswers(set: ChatUserQuestionSet, drafts: Record<string, QuestionDraft>): GivenAnswers {
  const answers: GivenAnswers = {};
  for (const question of set.questions) {
    const draft = drafts[question.id] ?? EMPTY_QUESTION_DRAFT;
    const isOwn = draft.otherOn || question.options.length === 0;
    // Cut to what the member's device takes, as it cuts an answer it gets.
    const other = isOwn ? draft.other.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS) : "";
    const note = draft.note.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS);
    const selected = question.options.map((option) => option.label).filter((label) => draft.selected.includes(label));
    if (selected.length === 0 && !other && !(isOwn && draft.files.length > 0)) continue;
    if (!areRead(draft.files)) return {};
    const inputs = attachedInputsOf(draft.files);
    const answer: Given<ChatUserQuestionAnswer> = { selected, ...(other ? { other } : {}), ...(note ? { note } : {}), ...(inputs ? { inputs } : {}) };
    answers[question.id] = answer;
  }
  return answers;
}

export const areRead = (files: readonly PendingChatImage[]): boolean => files.every(({ status }) => status === "ready");
