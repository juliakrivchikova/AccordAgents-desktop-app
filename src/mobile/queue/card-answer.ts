import { compactionAnswerForChat } from "../../shared/compactionCard";
import type { MobileLockedChange } from "../../shared/mobileControlCards";
import { CHAT_CUSTOM_CHOICE_OPTION_ID, type ChatUserQuestionAnswers } from "../../shared/types";
import { userQuestionAnswerLine } from "../../shared/userQuestions";
import type { Card } from "../protocol/cards";
import type { Payloads } from "./entry";

/** What she did on a card. */
export type CardAnswer =
  | {
    option: string;
    note?: string;
    /** Her words for a plan she sends back. */
    feedback?: string;
    /** The card's box "for the rest of the chat" is ticked. */
    chatScope?: boolean;
    /** Where a sign-in she finished on this phone landed. */
    signInCallbackUrl?: string;
  }
  | { custom: string; note?: string }
  | { questionAnswers: ChatUserQuestionAnswers }
  | { cancel: true };

type OptionAnswer = Extract<CardAnswer, { option: string }>;

/** Her answer as the server takes it, and how it reads on the folded card and in the send log. */
export const answerOf = (card: Card, given: CardAnswer): Required<Pick<Payloads["card.answer"], "answer" | "label">> =>
  ({ answer: card.kind === "choice" ? choiceAnswer(given) : permissionAnswer(card, given), label: labelOf(card, given) });

/** The change of locked text this answer lets through: the phone first makes sure that it is she. */
export const allowedBy = ({ blocksTask }: Card, given: CardAnswer): MobileLockedChange | undefined => {
  const change = blocksTask?.lockedChange;
  return change && "questionAnswers" in given && Object.values(given.questionAnswers).some(({ selected }) => selected.includes(change.option)) ? change : undefined;
};

const choiceAnswer = (given: CardAnswer): Record<string, unknown> => {
  if ("cancel" in given) return { cancel: true };
  if ("questionAnswers" in given) throw new Error("A choice has no questions to answer.");
  const picked = "option" in given ? { selectedOptionId: given.option } : { selectedOptionId: CHAT_CUSTOM_CHOICE_OPTION_ID, customAnswer: given.custom };
  return { ...picked, ...(given.note === undefined ? {} : { note: given.note }) };
};

const permissionAnswer = (card: Card, given: CardAnswer): Record<string, unknown> => {
  if ("cancel" in given) return { approve: false };
  if ("questionAnswers" in given) return { approve: true, questionAnswers: given.questionAnswers };
  if ("custom" in given) throw new Error("A permission takes no answer in her own words.");
  if (card.plan) return planAnswer(card.plan, given);
  // One of a CLI's own choices goes back as that CLI put it.
  const own = card.optionAnswers?.[given.option];
  if (own) return { ...own };
  const approve = given.option === "allow";
  return {
    approve,
    ...(card.chatScopeLabel ? { scope: given.chatScope ? "chat" : "once" } : {}),
    ...(card.draftOverride ? { draftOverride: card.draftOverride } : {}),
    ...(approve && given.signInCallbackUrl ? { signInCallbackUrl: given.signInCallbackUrl } : {})
  };
};

const planAnswer = (plan: NonNullable<Card["plan"]>, { option, feedback }: OptionAnswer): Record<string, unknown> => {
  const sendsBack = option === plan.feedbackOptionId;
  const words = sendsBack ? feedback?.trim() : undefined;
  return { approve: !sendsBack, planDecision: { optionId: option, ...(words ? { feedback: words } : {}) } };
};

const labelOf = (card: Card, given: CardAnswer): string => {
  if ("cancel" in given) return "Cancelled";
  // Of a secret answer nothing is said.
  if ("questionAnswers" in given) return userQuestionAnswerLine({ questions: (card.questions ?? []).filter(({ secret }) => !secret) }, given.questionAnswers) || "Answered";
  if ("custom" in given) return given.custom;
  const said = card.options.find((option) => option.id === given.option)?.label || given.option;
  return given.chatScope && card.chatScopeLabel ? compactionAnswerForChat(said) : said;
};
