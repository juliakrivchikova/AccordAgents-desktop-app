import type { Attached, ChatChoiceOption, ChatImageAttachment, ChatPendingChoice, ChatUserQuestionAnswers, ChatUserQuestionSet } from "./types";
import type { AppText } from "./i18n/appText";

// A used card is one line (the User, 2026-11-16): what was asked, then who
// asked and how it ended. The desktop and the phone say the same words.

export interface ChoiceOutcome {
  /** The option she picked, her own answer, or that nothing was sent. */
  text: string;
  /** The app's word for it, when nothing of hers says it. */
  own?: AppText;
  /** When it ended, for the clock beside the words. */
  at?: string;
}

/** How an answered, cancelled or expired choice ends; undefined while it asks. */
export function choiceOutcome(
  choice: Pick<ChatPendingChoice, "status" | "options" | "selectedOptionId" | "customAnswer" | "selectedAt" | "cancelledAt" | "expiredAt">
): ChoiceOutcome | undefined {
  if (choice.status === "cancelled") {
    // Closed by the app (she went on, or its member left) reads as expired.
    const own = choice.expiredAt ? "Expired" : "Cancelled";
    const at = choice.expiredAt ?? choice.cancelledAt;
    return { text: own, own, ...(at ? { at } : {}) };
  }
  if (choice.status !== "selected") return undefined;
  const option = choice.options?.find((item) => item.id === choice.selectedOptionId);
  const custom = typeof choice.customAnswer === "string" ? choice.customAnswer.replace(/\s+/g, " ").trim() : "";
  const hers = option?.label ?? custom;
  return { text: hers || "Answered", ...(hers ? {} : { own: "Answered" }), ...(choice.selectedAt ? { at: choice.selectedAt } : {}) };
}

/**
 * What an answered card shows once opened (the User, 2026-12-13: «чтобы
 * отвеченную карточку можно было открыть, увидеть что было с исходной, что
 * ты выбрал, что вписал в инпуты»): the card as it asked, read-only, with
 * what was picked marked and the words typed beside it, then who answered
 * and when. The desktop and the phone draw the same view.
 */

export interface UsedCardOption {
  id: string;
  label: string;
  description?: string;
  picture?: ChatImageAttachment;
  recommended?: true;
  picked?: true;
}

export interface UsedCardQuestion {
  id: string;
  header?: string;
  question: string;
  multiSelect: boolean;
  options: UsedCardOption[];
  /** Her own words for it ("Write your own answer"). */
  own?: string;
  /** A secret question answered in her own words: the words are not kept. */
  ownHidden?: true;
  note?: string;
  /** What she attached to it. */
  attached?: Attached;
}

export interface UsedCardView {
  /** What it asked, in the card's words. */
  summary?: string;
  /** What the card showed under it, one line each: a command, a path, files. */
  details?: string[];
  /** Claude Code's plan, as kept (cut past CLAUDE_PLAN_KEPT_CHARS). */
  plan?: { text?: string; cut?: true; path?: string };
  questions?: UsedCardQuestion[];
  /** The answers it offered, the one given marked. */
  options?: UsedCardOption[];
  /** Her words beside the pick: her own answer, a note, what to do instead. */
  words?: Array<{ label: AppText; text: string }>;
  /** What she attached to them. */
  attached?: Attached;
  /** Answered by the chat's main session, not by her; absent when nobody
   *  answered (it expired, its turn closed it). */
  by?: "you" | "main";
  /** When it ended. */
  at?: string;
  /** How it ended, said under the opened card where its line names the
   *  answer picked instead (a plan's "No, keep planning"): "Answered". */
  ended?: AppText;
  /** Its member's CLI never got the decision (ChatAppToolApproval
   *  decisionNotReceived): its line says so, and is never cut before it. */
  notReceived?: true;
}

/** How much of an answered plan is kept with its card (the User via @main,
 *  2026-12-13): the rest stays in the plan file. */
export const CLAUDE_PLAN_KEPT_CHARS = 64 * 1024;

/** A question card's questions with her answers marked (a secret one's
 *  words left out, as they are never kept). */
export function usedQuestions(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers | undefined): UsedCardQuestion[] {
  return set.questions.map((question) => {
    const answer = answers?.[question.id];
    const hidden = Boolean(answer?.hidden) || (question.secret === true && Boolean(answer && (answer.other || answer.note)));
    return {
      id: question.id,
      ...(question.header ? { header: question.header } : {}),
      question: question.question,
      multiSelect: question.multiSelect,
      options: question.options.map((option, index) => ({
        id: `${index}`,
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
        ...(option.picture ? { picture: option.picture } : {}),
        ...(answer?.selected.includes(option.label) ? { picked: true as const } : {})
      })),
      ...(hidden ? { ownHidden: true as const } : answer?.other ? { own: answer.other } : {}),
      ...(!hidden && answer?.note ? { note: answer.note } : {}),
      ...(answer?.attached ? { attached: answer.attached } : {})
    };
  });
}

/** An answered, cancelled or expired choice, opened. */
export function usedChoiceView(choice: Pick<ChatPendingChoice,
  "question" | "options" | "recommendedOptionId" | "status" | "selectedOptionId" | "customAnswer" | "note" | "attached" | "selectedAt" | "cancelledAt" | "expiredAt">): UsedCardView {
  const options = choice.options ?? [];
  const custom = choice.customAnswer?.trim();
  const note = choice.note?.trim();
  const answered = choice.status === "selected";
  return {
    ...(choice.question ? { summary: choice.question } : {}),
    options: options.map((option: ChatChoiceOption) => ({
      id: option.id,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      ...(option.id === choice.recommendedOptionId ? { recommended: true as const } : {}),
      ...(answered && option.id === choice.selectedOptionId ? { picked: true as const } : {})
    })),
    words: [
      ...(answered && custom ? [{ label: "Your answer" as const, text: custom }] : []),
      ...(answered && note ? [{ label: "Note" as const, text: note }] : [])
    ],
    ...(answered && choice.attached ? { attached: choice.attached } : {}),
    // A choice is the User's to answer; one the app closed has no answerer.
    ...(answered || (choice.status === "cancelled" && !choice.expiredAt) ? { by: "you" as const } : {}),
    ...(answered ? (choice.selectedAt ? { at: choice.selectedAt } : {}) : { ...(choice.expiredAt ?? choice.cancelledAt ? { at: choice.expiredAt ?? choice.cancelledAt } : {}) })
  };
}
