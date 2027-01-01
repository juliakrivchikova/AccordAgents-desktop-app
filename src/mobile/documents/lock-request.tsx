import { CheckIcon } from "@phosphor-icons/react";
import { useContext, useEffect, useState } from "react";
import { DocumentComparisonView, type ComparisonWords } from "@/components/content/document-comparison";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { asksWhy } from "../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT, WHY_KEPT } from "../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../shared/requestedChange";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { useTextParts } from "../chat/message-text";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Sheet } from "../kit/sheet";
import type { Decision } from "../view/decisions";
import { DecidedCard, useReveal } from "./decision-card";
import { drawPicture } from "./document-files";
import { DecidingContext, type Deciding } from "./use-deciding";

export const COMPARISON_WORDS: ComparisonWords = {
  before: "Before", after: "After", open: "Open full comparison",
  unchanged: (lines) => `${lines} unchanged ${lines === 1 ? "line" : "lines"}`,
  removed: (lines) => `${lines} removed ${lines === 1 ? "line" : "lines"}`
};

interface LockRequestProps {
  request: LockRequest;
  chatId: string;
}

/**
 * A member's request to change locked text, in the place of that text, amber
 * while nothing is picked. Picking sends nothing, and the text stays where it
 * is. Once she has answered, the paper's own text is back and the answer is
 * one line under it.
 */
export const LockRequestView = (props: LockRequestProps): JSX.Element => {
  const { kind, additions, deletions } = props.request.comparison;
  const { decision, change } = useRequestAnswer(props.request);
  const title = REQUEST_TITLES[kind];
  const body = (
    <>
      <Compared {...props} />
      {change && <div className="flex flex-col gap-3 p-3" {...(decision.isApplying ? { inert: "" } : {})}><div className="flex flex-wrap gap-2 *:flex-auto"><Answers decision={decision} change={change} /></div><WhyKept decision={decision} change={change} /></div>}
    </>
  );
  if (decision.made && !decision.isApplying) return <DecidedCard question={title} decision={decision} canChange={change !== undefined}>{body}</DecidedCard>;
  return (
    <section aria-label={title} className={cn("lock-request overflow-clip rounded-ui-12 border", change && !decision.given && !decision.made ? "border-ui-warning/50" : "border-ui-border")}>
      <div className="lock-request-head flex items-baseline gap-3 px-3 pt-2.5">
        <h3 className="text-row">{title}</h3>
        <span className="flex gap-1.5 text-note tabular-nums" aria-label={`${additions} lines added, ${deletions} removed`}>
          {additions > 0 && <span className="text-ui-success">+{additions}</span>}
          {deletions > 0 && <span className="text-ui-danger">−{deletions}</span>}
        </span>
        <RequestState decision={decision} />
      </div>
      {body}
    </section>
  );
};

/** Beside what a request asks: that her answer is not sent, or is on its way; then that the change she let through is being made. */
const RequestState = ({ decision: { given, isApplying, isOnItsWay } }: { decision: Decision }): JSX.Element | null => {
  const isSlow = useDelayedFlag(isApplying === true);
  if (isSlow && !isOnItsWay) return <Spinner size={14} className="ms-auto self-center" label="Applying the change" />;
  return given || isSlow ? <span className="ms-auto text-note text-quiet">{given ? "Not sent" : "On its way"}</span> : null;
};

interface AnswerProps {
  decision: Decision;
  change: NonNullable<Deciding["change"]>;
}

const useRequestAnswer = ({ card }: LockRequest): { decision: Decision; change: Deciding["change"] } => {
  const { of, change } = useContext(DecidingContext) ?? {};
  return { decision: of?.(card) ?? { card, pick: { options: [] } }, change };
};

const Why = ({ request }: Pick<LockRequestProps, "request">): JSX.Element | null => {
  const { why } = request.card.lock.asked;
  return why ? <p dir="auto" className="whitespace-pre-wrap text-note text-ui-text-2 wrap-anywhere">{why}</p> : null;
};

/** Why, and what changes; a long one opens whole in a sheet. */
const Compared = ({ request, chatId }: LockRequestProps): JSX.Element => {
  const nav = useNav();
  const parts = useTextParts(chatId, false, true, undefined, drawPicture);
  const { card, comparison } = request;
  return (
    <>
      {card.lock.asked.why && <div className="px-3 pb-2.5"><Why request={request} /></div>}
      {comparison.places.length > 0 && <DocumentComparisonView comparison={comparison} parts={parts} words={COMPARISON_WORDS} onOpen={() => nav.show({ name: "locked-change", id: card.id })} />}
    </>
  );
};

/** The sheets of the requests in one document, over its screen. */
export const LockRequestSheets = ({ requests, chatId }: { requests: readonly LockRequest[]; chatId: string }): JSX.Element => (
  <Layer name="locked-change">{({ id }) => <RequestSheet request={requests.find(({ card }) => card.id === id)} chatId={chatId} />}</Layer>
);

/** A request with its comparison whole and the same answer. One that is taken back or settled elsewhere closes it. */
const RequestSheet = ({ request, chatId }: { request: LockRequest | undefined; chatId: string }): JSX.Element | null => {
  const nav = useNav();
  const [shown, setShown] = useState(request);
  if (request && request !== shown) setShown(request);
  const { of } = useContext(DecidingContext) ?? {};
  const madeAt = request && of?.(request.card)?.made?.at;
  const [madeBefore] = useState(madeAt);
  const isGone = request === undefined || madeAt !== madeBefore;
  useEffect(() => { if (isGone) nav.close(); }, [isGone, nav]);
  return shown ? <WholeRequest request={shown} chatId={chatId} /> : null;
};

const WholeRequest = ({ request, chatId }: LockRequestProps): JSX.Element => {
  const nav = useNav();
  const parts = useTextParts(chatId, false, true, undefined, drawPicture);
  const { decision, change } = useRequestAnswer(request);
  return (
    <Sheet title={REQUEST_TITLES[request.comparison.kind]} fill footer={change && !decision.isApplying && <Answers decision={decision} change={change} onAllow={nav.close} />}>
      <div className="flex flex-col gap-3">
        <Why request={request} />
        <div className="-mx-4"><DocumentComparisonView comparison={request.comparison} parts={parts} words={COMPARISON_WORDS} /></div>
        {change && <WhyKept decision={decision} change={change} />}
      </div>
    </Sheet>
  );
};

const Answers = ({ decision, change, onAllow }: AnswerProps & { onAllow?: () => void }): JSX.Element => {
  const [chosen] = decision.pick.options;
  const button = (label: string): JSX.Element => {
    const isChosen = chosen === label;
    const isAllowed = label === ALLOW_LOCKED_CHANGE;
    return (
      <Button variant={isAllowed && chosen === undefined ? "primary" : "outline"} aria-pressed={isChosen} className={cn(isChosen && "border-transparent bg-ui-row-active text-ui-select-fg")}
        onClick={() => { change(decision, { options: [label], isOwn: false }); if (isAllowed) onAllow?.(); }}>
        {isChosen && <CheckIcon aria-hidden />}{label}
      </Button>
    );
  };
  return <>{button(KEEP_LOCKED_TEXT)}{button(ALLOW_LOCKED_CHANGE)}</>;
};

/** Under "Keep as it is": what is wrong with the change. */
const WhyKept = ({ decision, change }: AnswerProps): JSX.Element | null => {
  const reveal = useReveal();
  if (!asksWhy(decision.card, decision.pick.options[0])) return null;
  return <div ref={reveal}><Field kind="lines" label={WHY_KEPT} value={decision.pick.own ?? ""} onChange={(own) => change(decision, { own })} /></div>;
};
