import { CheckIcon, type Icon } from "@phosphor-icons/react";
import { useCallback, useContext, useEffect, useRef, type ReactNode } from "react";
import { useDelayedFlag } from "@/components/ui/delayed";
import { cn } from "@/lib/utils";
import { ADD_TO_BATCH, APPLY_NOW } from "../../shared/lockedChangeWords";
import type { DecisionCard } from "../../shared/types";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Option } from "../kit/option";
import type { Decision } from "../view/decisions";
import { CardOptions } from "./card-options";
import { DecidingContext, type Deciding } from "./use-deciding";

/** How a card stands: it waits for her, she has decided it, or she left locked text as it is. Without one it is only read. */
export type CardTone = "asks" | "decided" | "kept";

const INKS: Record<CardTone, string> = { asks: "text-ui-warning", decided: "text-ui-success", kept: "text-ui-text-2" };

interface CardHeadingProps {
  icon: Icon;
  tone?: CardTone;
  title: string;
  /** Right after the title. */
  counts?: ReactNode;
  /** At the end of the row. */
  children?: ReactNode;
}

/** The first row of a card in a paper, the same for a question and a request about locked text (the User, 2027-01-02). */
export const CardHeading = ({ icon: Icon, tone, title, counts, children }: CardHeadingProps): JSX.Element => (
  <span className={cn("flex flex-wrap items-center gap-x-1.5 text-small leading-5", tone ? INKS[tone] : "text-quiet")}>
    <Icon size={16} weight="fill" aria-hidden className="shrink-0" />
    <span className="min-w-0">{title}</span>
    {counts}
    {children && <span className="ml-auto font-normal text-quiet">{children}</span>}
  </span>
);

/** For what a tap brings out: it comes into view; what was there as the document opened stays where it is. */
const useReveal = (): ((element: HTMLElement | null) => void) => {
  const isShown = useRef(false);
  useEffect(() => { isShown.current = true; }, []);
  return useCallback((element) => {
    if (isShown.current) element?.scrollIntoView({ block: "nearest" });
  }, []);
};

/** How a card of the document on screen stands, and what she can do with it. */
export interface CardAnswer extends Omit<Deciding, "of" | "sending"> {
  decision: Decision;
  /** Her answer is going, or the change she accepted is not in the paper yet. */
  isBusy: boolean;
}

export const useCardAnswer = (card: DecisionCard): CardAnswer => {
  const { of, sending, ...does } = useContext(DecidingContext) ?? {};
  const decision = of?.(card) ?? { card, pick: { options: [] } };
  return { ...does, decision, isBusy: sending?.card.id === card.id || decision.isApplying === true };
};

interface CardAnsweringProps {
  answer: CardAnswer;
  nameOf?: (label: string) => string;
  /** What the batch does with it, told under the buttons once it is there. */
  hint?: string;
  /** What is picked went into the batch. */
  onBatched?: () => void;
}

/**
 * Where she answers a card of a paper, the same under a question and under a
 * request about locked text (the User, 2027-01-02). She picks a row, then says
 * what becomes of it: Add to batch has it wait for the button under the paper,
 * Apply now sends it at once. Until then the card still asks her.
 */
export const CardAnswering = ({ answer: { decision, change, batch, send, isBusy }, nameOf, hint, onBatched }: CardAnsweringProps): JSX.Element => {
  const { card, pick, given, isBatched = false } = decision;
  const reveal = useReveal();
  const isSlow = useDelayedFlag(isBusy);
  return (
    // On its way: it is not answered another way now.
    <div className="flex flex-col gap-2.5" {...(isBusy ? { inert: "" } : {})}>
      <CardOptions card={card} nameOf={nameOf} chosen={pick.options} disabled={!change} onPick={(label) => change?.(decision, { options: [label], isOwn: false })}>
        {change && <Option title="Write your own answer" checked={pick.isOwn === true} onSelect={() => change(decision, { options: [], isOwn: true })} />}
      </CardOptions>
      {change && pick.isOwn && <div ref={reveal}><Field kind="lines" label="Your answer" value={pick.own ?? ""} onChange={(own) => change(decision, { own })} /></div>}
      {change && (
        <div className="flex flex-wrap justify-end gap-2">
          {/* Picked, it is another button: the second tap of a double one does nothing, wherever it lands (useDoubleTap). As wide with its check as without. */}
          <Button key={`batch ${isBatched}`} variant="outline" aria-pressed={isBatched} disabled={!given} className={isBatched ? "border-transparent bg-ui-row-active text-ui-select-fg" : "px-6.5"} onClick={() => {
            batch?.(decision);
            if (!isBatched) onBatched?.();
          }}>{isBatched && <CheckIcon aria-hidden />}{ADD_TO_BATCH}</Button>
          <Button variant={given ? "primary" : "outline"} busy={isSlow} disabled={!given || isBusy} onClick={() => send?.(decision)}>{APPLY_NOW}</Button>
          {isBatched && hint && <p className="w-full text-note text-quiet">{hint}</p>}
        </div>
      )}
    </div>
  );
};
