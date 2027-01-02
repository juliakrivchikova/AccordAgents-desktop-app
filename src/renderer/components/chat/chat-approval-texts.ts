import { appSentence, t, tMessage } from "@/renderer/lib/i18n";
import { isConnectorSignInRequest, newServerCardHint } from "../../../shared/connectorSignIn";
import { isMemberCliApproval } from "../../../shared/memberApprovalChoices";
import type { ChatAppToolApproval } from "../../../shared/types";
import type { UsedCardView } from "../../../shared/usedCards";
import { usedApprovalView } from "../../../shared/usedCardView";
import { chatUserQuestionSet } from "../../../shared/userQuestions";
import { chatParticipantReference } from "../conversation/conversation-display";
import { shownQuestionSet } from "./question-words";

/** What a card is about, in the language of the app only where the app wrote
 *  it: a member's CLI words its own requests (a command, a step's
 *  description), and a server has its own name. */
export function approvalPreviewText(approval: ChatAppToolApproval, preview: string, appText: (text: string) => string): string {
  if (isConnectorSignInRequest(approval.request)) return preview;
  return appText(isMemberCliApproval(approval) ? tMessage(preview) : t(appSentence(preview)));
}

/** An approval card no longer asking, opened (usedApprovalView), its app's own words in the language of the app. */
export function usedApprovalShown(approval: ChatAppToolApproval, appText: (text: string) => string): UsedCardView {
  const card = usedApprovalView(approval, t);
  const { request } = approval;
  const summary = isConnectorSignInRequest(request)
    ? request.action === "add"
      ? [request.reason, t(newServerCardHint(chatParticipantReference(approval.requesterHandle), request, Boolean(approval.homeMachineId)))].filter(Boolean).join(" ")
      : card.summary
    : card.summary && approvalPreviewText(approval, card.summary, appText);
  const asked = chatUserQuestionSet(request);
  const shown = asked && shownQuestionSet(approval, asked).questions;
  return {
    ...card,
    ...(summary ? { summary } : {}),
    ...(shown ? { questions: card.questions?.map((question, index) => ({
      ...question,
      question: shown[index]!.question,
      options: question.options.map((option, at) => ({ ...option, ...shown[index]!.options[at] }))
    })) } : {}),
    // Codex's choices are kept as its card named them.
    ...(card.questions ? {} : { options: card.options?.map((option) => ({ ...option, label: tMessage(option.label), description: option.description && tMessage(option.description) })) })
  };
}
