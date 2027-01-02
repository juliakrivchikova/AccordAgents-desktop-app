import { CheckCircleIcon, QuestionIcon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { answerOnCard } from "../../shared/lockedChange";
import type { DecisionCard } from "../../shared/types";
import { Disclosure } from "../kit/disclosure";
import type { Decision } from "../view/decisions";
import { clockOf } from "../view/time";
import { CardAnswering, CardHeading, useCardAnswer } from "./card-answering";

/** How a question stands, in its first row: "Decision needed", or that she has decided. In amber while it waits for her here. */
export const questionHeading = (isDecided: boolean, isAsked: boolean) => ({
  icon: isDecided ? CheckCircleIcon : QuestionIcon, title: isDecided ? "Decided" : "Decision needed", tone: isDecided ? "decided" as const : isAsked ? "asks" as const : undefined
});

/**
 * A question to her under the text it is about, amber until she has answered
 * it: a row she has only picked is no answer yet (card-answering.tsx). A change
 * of locked text is asked with the same rows and buttons (lock-request.tsx).
 */
const DecisionCardView = ({ card }: { card: DecisionCard }): JSX.Element => {
  const answer = useCardAnswer(card);
  const { decision, change } = answer;
  const { made, isBatched } = decision;
  const heading = questionHeading(Boolean(made || isBatched), change !== undefined);
  const answering = <CardAnswering answer={answer} />;
  if (made) return <DecidedCard heading={heading} asked={card.question} decision={decision}><div className="px-3 pb-2.5">{answering}</div></DecidedCard>;
  return (
    <section aria-label={card.question} className={cn("rounded-ui-12 border px-3 py-2.5", change && !isBatched ? "border-ui-warning/50" : "border-ui-border")}>
      <CardHeading {...heading}>{isBatched && "Not sent"}</CardHeading>
      <h3 dir="auto" className="pt-0.5 pb-2 text-row whitespace-pre-wrap wrap-anywhere">{card.question}</h3>
      {answering}
    </section>
  );
};

interface DecidedCardProps {
  heading: Omit<Parameters<typeof CardHeading>[0], "children">;
  /** What was asked: the question, or why a change is. */
  asked?: string;
  decision: Decision;
  /** An option as it is shown, where its label is not. */
  nameOf?: (label: string) => string;
  children: ReactNode;
}

/** An answer she sent: what was asked and what she said, which opens to all of it. */
export const DecidedCard = ({ heading, asked, decision: { card, made, isOnItsWay, given, isBatched = false }, nameOf = (label) => label, children }: DecidedCardProps): JSX.Element => {
  const [isOpen, setOpen] = useState<boolean>(isBatched);
  const [madeAt, setMadeAt] = useState(made?.at);
  // Decided again just now, here or on another device: it folds to its line.
  if (made?.at !== madeAt) {
    setMadeAt(made?.at);
    setOpen(false);
  }
  // Open, the line keeps the decision that stands: with another one it could grow, and move the options under her finger.
  const said = isBatched && !isOpen ? given : made;
  const { option, words } = said ? answerOnCard(card, said) : {};
  return (
    <section aria-label={heading.title} className="overflow-clip rounded-ui-12 border border-ui-border">
      <Disclosure open={isOpen} onToggle={() => setOpen(!isOpen)} className="items-start px-3 py-2.5 [&>svg]:mt-0.5" label={
        <span className="min-w-0 flex-1">
          <CardHeading {...heading}>{isBatched ? "Not sent" : isOnItsWay ? "On its way" : made && clockOf(made.at)}</CardHeading>
          {asked && <span dir="auto" className="block pt-0.5 text-note font-normal whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{asked}</span>}
          <span dir="auto" className="block text-row whitespace-pre-wrap text-ui-text wrap-anywhere">{option === undefined ? words : nameOf(option)}</span>
        </span>
      }>
        {children}
      </Disclosure>
    </section>
  );
};

/** For the parts of a document's text. By its own name: it stays the same one when a new version moves it. */
export const drawDecision = (card: DecisionCard): JSX.Element => <DecisionCardView key={card.id} card={card} />;
