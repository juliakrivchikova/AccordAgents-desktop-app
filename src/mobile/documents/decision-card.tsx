import { CheckIcon } from "@phosphor-icons/react";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { asksWhy } from "../../shared/lockedChange";
import { WHY_KEPT } from "../../shared/lockedChangeWords";
import type { DecisionCard } from "../../shared/types";
import { Disclosure } from "../kit/disclosure";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import type { Decision } from "../view/decisions";
import { DecidingContext, type Deciding } from "./use-deciding";

/**
 * A question to her under the text it is about, amber while nothing is
 * picked. Picking sends nothing: one button under the document sends all she
 * picked. A decision she made is one line, which opens to the options.
 * `children`: what is asked, where the question alone does not say it.
 */
export const DecisionCardView = ({ card, children }: { card: DecisionCard; children?: ReactNode }): JSX.Element => {
  const { of, change } = useContext(DecidingContext) ?? {};
  const decision = of?.(card) ?? { card, pick: { options: [] } };
  const { made, isOnItsWay, given } = decision;
  const [isOpen, setOpen] = useState(given !== undefined);
  const [madeAt, setMadeAt] = useState(made?.at);
  // Decided just now, here or on another device: it folds to its line.
  if (made?.at !== madeAt) {
    setMadeAt(made?.at);
    setOpen(false);
  }
  const picks = <Picks decision={decision} change={change} />;
  if (!made) {
    return (
      <section aria-label={card.question} className={cn("rounded-ui-12 border px-3 pt-2.5 pb-1.5", change && !given ? "border-ui-warning/50" : "border-ui-border")}>
        <h3 dir="auto" className="pb-1.5 text-row whitespace-pre-wrap wrap-anywhere">{card.question}</h3>
        {children}
        {picks}
      </section>
    );
  }
  // Open, the line keeps the decision that stands: with another one it could grow, and move the options under her finger.
  const said = isOpen ? made : given ?? made;
  const mark = said !== made ? "Not sent" : isOnItsWay ? "On its way" : "Decided";
  return (
    <section aria-label={card.question} className="overflow-clip rounded-ui-12 border border-ui-border">
      <Disclosure open={isOpen} onToggle={() => setOpen(!isOpen)} className="px-3 py-2.5" label={
        <>
          <CheckIcon size={20} role="img" aria-label={mark} className={cn("shrink-0", mark === "Decided" ? "text-ui-success" : "text-quiet")} />
          <span className="min-w-0 flex-1">
            <span dir="auto" className="block text-note font-normal wrap-anywhere">{card.question}</span>
            <span dir="auto" className="block text-row whitespace-pre-wrap text-ui-text wrap-anywhere">{said.option ?? said.words}</span>
            {said.why && !(isOpen && change) && <span dir="auto" className="block text-note font-normal whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{said.why}</span>}
          </span>
        </>
      }>
        <div className="px-3 pb-1.5">{children}{picks}</div>
      </Disclosure>
    </section>
  );
};

const Picks = ({ decision, change }: { decision: Decision; change: Deciding["change"] }): JSX.Element => {
  const { card, pick } = decision;
  const isShown = useRef(false);
  useEffect(() => { isShown.current = true; }, []);
  /** A field that a tap brings out comes into view; one that was there as the document opened stays where it is. */
  const reveal = useCallback((field: HTMLDivElement | null): void => {
    if (isShown.current) field?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <Options label={card.question}>
      {card.options.map(({ label, description }, index) => (
        <Option key={label} title={label} note={description} badge={index === card.recommended ? "Recommended" : undefined} checked={pick.options.includes(label)}
          disabled={!change} onSelect={() => change?.(decision, { options: [label], isOwn: false })} />
      ))}
      {change && !card.lock && <Option title="Write your own answer" checked={pick.isOwn === true} onSelect={() => change(decision, { options: [], isOwn: true })} />}
      {change && (pick.isOwn || asksWhy(card, pick.options[0])) && (
        <div ref={reveal} className="px-2 pb-2">
          <Field kind="lines" label={card.lock ? WHY_KEPT : "Your answer"} value={pick.own ?? ""} onChange={(own) => change(decision, { own })} />
        </div>
      )}
    </Options>
  );
};

/** For the parts of a document's text. By its own name: it stays the same one when a new version moves it. */
export const drawDecision = (card: DecisionCard): JSX.Element => <DecisionCardView key={card.id} card={card} />;
