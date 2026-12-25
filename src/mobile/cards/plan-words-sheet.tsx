import { useNav } from "../app/nav";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Sheet } from "../kit/sheet";
import type { Card } from "../protocol/cards";
import { useCardDraft } from "./use-card-draft";
import type { Give } from "./use-requests";

interface PlanWordsSheetProps {
  card: Card;
  plan: NonNullable<Card["plan"]>;
  give: Give;
}

/** What to change in a plan she sends back, over the plan: Back returns to where she read. */
export const PlanWordsSheet = ({ card, plan, give }: PlanWordsSheetProps): JSX.Element => {
  const nav = useNav();
  const { draft, change } = useCardDraft(card.id, card.conversationId);
  const words = draft?.text ?? "";
  const send = (): void => {
    give(card, { option: plan.feedbackOptionId, feedback: words });
    nav.back();
  };
  return (
    <Sheet title={card.options.find(({ id }) => id === plan.feedbackOptionId)?.label}
      footer={<Button variant="primary" className="text-answer" onClick={send}>{words.trim() ? "Send" : "Send without feedback"}</Button>}>
      <Field kind="lines" label="What to change" hideLabel placeholder={plan.feedbackPlaceholder} value={words} onChange={(text) => change({ text })} />
    </Sheet>
  );
};
