import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Sheet } from "../kit/sheet";
import type { Card } from "../protocol/cards";
import type { Give } from "./use-requests";

/** What to change in a plan she sends back, over the plan: Back returns to where she read. */
export const PlanWordsSheet = ({ card, give }: { card: Card; give: Give }): JSX.Element => {
  const nav = useNav();
  const { drafts } = usePhone();
  const words = useStore(drafts.all)[`card:${card.id}`]?.text ?? "";
  const plan = card.plan!;
  const option = card.options.find(({ id }) => id === plan.feedbackOptionId);
  const send = (): void => {
    give(card, { option: plan.feedbackOptionId, feedback: words });
    nav.back();
  };
  return (
    <Sheet title={option?.label} footer={<Button variant="primary" className="text-answer" onClick={send}>{words.trim() ? "Send" : "Send without feedback"}</Button>}>
      <Field kind="lines" label="What to change" hideLabel placeholder={plan.feedbackPlaceholder} value={words} onChange={(text) => drafts.change(`card:${card.id}`, { text })} />
    </Sheet>
  );
};
