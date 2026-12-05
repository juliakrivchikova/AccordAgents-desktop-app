import type { ChatCodexApprovalOption } from "../../../shared/types";
import { CODEX_USER_INPUT_METHOD, GROK_USER_QUESTION_METHOD } from "../../../shared/codexApproval";
import {
  CODEX_USER_INPUT_UNANSWERED, GROK_ASK_USER_QUESTION_CANCELLED, codexUserInputResponse, codexUserQuestionFromParams,
  grokAskUserQuestionResponse, grokUserQuestionFromParams
} from "../../../shared/userQuestions";
import { MAX_DISPLAY_PATH } from "./constants";
import { displayString } from "./display";
import { record } from "./fields";
import { commonV2Fields, prepared } from "./preparedApproval";
import type { PreparedCodexApproval } from "./types";

/** A question card's rows: her answers, which go back as the CLI's own
 *  response, or Cancel. Only Cancel has a fixed response. */
export const USER_QUESTION_SUBMIT_OPTION_ID = "submit";
export const USER_QUESTION_CANCEL_OPTION_ID = "cancel";

function questionOptions(cancelResponse: unknown): Array<{ option: ChatCodexApprovalOption; response: unknown }> {
  return [
    { option: { id: USER_QUESTION_SUBMIT_OPTION_ID, label: "Submit answers", outcome: "approve" }, response: undefined },
    { option: { id: USER_QUESTION_CANCEL_OPTION_ID, label: "Cancel", outcome: "cancel" }, response: cancelResponse }
  ];
}

function withoutSubmit(prepared: PreparedCodexApproval): PreparedCodexApproval {
  const responses = new Map(prepared.responseByOptionId);
  responses.delete(USER_QUESTION_SUBMIT_OPTION_ID);
  return { ...prepared, responseByOptionId: responses };
}

/** Codex's request_user_input (app-server `item/tool/requestUserInput`) as a
 *  question card. Its Esc interrupts the turn: Cancel answers nothing and
 *  the app stops the turn (CodexApprovals). */
export function prepareCodexUserInputQuestion(id: string | number, value: unknown): PreparedCodexApproval {
  const params = record(value) ?? {};
  const userQuestion = codexUserQuestionFromParams(params);
  const options = questionOptions(CODEX_USER_INPUT_UNANSWERED);
  return {
    ...withoutSubmit(prepared({
      kind: "codexApproval",
      method: CODEX_USER_INPUT_METHOD,
      requestId: id,
      ...commonV2Fields(params),
      action: "question",
      userQuestion,
      options: options.map((item) => item.option)
    }, options)),
    responseForAnswers: (answers) => codexUserInputResponse(userQuestion, answers)
  };
}

/** Grok's ask_user_question (ACP `_x.ai/ask_user_question`) as a question
 *  card; Cancel is its own cancelled outcome. */
export function prepareGrokUserQuestion(id: string | number, value: unknown): PreparedCodexApproval {
  const params = record(value) ?? {};
  const userQuestion = grokUserQuestionFromParams(params);
  const options = questionOptions(GROK_ASK_USER_QUESTION_CANCELLED);
  return {
    ...withoutSubmit(prepared({
      kind: "codexApproval",
      method: GROK_USER_QUESTION_METHOD,
      requestId: id,
      itemId: displayString(params.toolCallId ?? record(params.params)?.toolCallId, MAX_DISPLAY_PATH),
      action: "question",
      userQuestion,
      options: options.map((item) => item.option)
    }, options)),
    responseForAnswers: (answers) => grokAskUserQuestionResponse(params, userQuestion, answers)
  };
}
