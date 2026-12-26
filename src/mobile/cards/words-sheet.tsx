import { USER_QUESTION_ANSWER_MAX_CHARS } from "../../shared/userQuestions";
import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Sheet } from "../kit/sheet";
import type { Card } from "../protocol/cards";
import type { CardAnswer } from "../queue/card-answer";
import { proposalOf } from "../view/cards";
import { useCardDraft } from "./use-card-draft";
import type { Give } from "./use-requests";

/** How a request takes her own words. */
export interface OwnWords {
  title?: string;
  label: string;
  placeholder?: string;
  button: (words: string) => string;
  /** Undefined: these words are no answer. */
  answer: (words: string) => CardAnswer | undefined;
}

/** What to change in a plan she sends back, or her own answer to a proposal. */
export const ownWordsOf = (card: Card): OwnWords | undefined => {
  const { plan } = card;
  if (plan) {
    return {
      title: card.options.find(({ id }) => id === plan.feedbackOptionId)?.label,
      label: "What to change",
      placeholder: plan.feedbackPlaceholder,
      button: (words) => words.trim() ? "Send" : "Send without feedback",
      answer: (words) => ({ option: plan.feedbackOptionId, feedback: words })
    };
  }
  const question = proposalOf(card)?.question;
  if (!question?.allowsOther) return undefined;
  return {
    title: OWN_ANSWER,
    label: "Your answer",
    placeholder: "Your answer",
    button: () => "Submit",
    answer: (words) => {
      const other = words.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS);
      return other ? { questionAnswers: { [question.id]: { selected: [], other } } } : undefined;
    }
  };
};

export const OWN_ANSWER = "Own answer";

interface WordsSheetProps {
  card: Card;
  words: OwnWords;
  give: Give;
}

/** Her own words, over the request they answer: Back returns to where she read. */
export const WordsSheet = ({ card, words: { title, label, placeholder, button, answer }, give }: WordsSheetProps): JSX.Element => {
  const nav = useNav();
  const { draft, change } = useCardDraft(card.id, card.conversationId);
  const words = draft?.text ?? "";
  const given = answer(words);
  const send = (): void => {
    if (given) give(card, given);
    nav.back();
  };
  return (
    <Sheet title={title} footer={<Button variant="primary" className="text-answer" disabled={!given} onClick={send}>{button(words)}</Button>}>
      <Field kind="lines" label={label} hideLabel placeholder={placeholder} value={words} onChange={(text) => change({ text })} />
    </Sheet>
  );
};
