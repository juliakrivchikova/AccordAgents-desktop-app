import { CheckCircleIcon, CheckIcon, QuestionIcon } from "@phosphor-icons/react";
import { useContext, useEffect, useState } from "react";
import { DocumentComparisonView, type ComparisonWords } from "@/components/content/document-comparison";
import { useDelayedFlag } from "@/components/ui/delayed";
import { cn } from "@/lib/utils";
import { asksWhy } from "../../shared/lockedChange";
import { ADD_TO_BATCH, ALLOW_LOCKED_CHANGE, APPLY_CHANGE, DECLINE_CHANGE, KEEP_LOCKED_TEXT, WHAT_INSTEAD, WITH_SEND_ALL } from "../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../shared/requestedChange";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { useTextParts } from "../chat/message-text";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";
import { applyingNow, type Decision } from "../view/decisions";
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
 * while nothing is picked; the text stays where it is. Once she has answered,
 * the paper's own text is back and the answer is one line under it.
 */
export const LockRequestView = (props: LockRequestProps): JSX.Element => {
  const { kind, additions, deletions } = props.request.comparison;
  const answer = useRequestAnswer(props.request);
  const { decision, change, isBusy, waits } = answer;
  const { given, made, isApplying, isOnItsWay } = decision;
  const title = REQUEST_TITLES[kind];
  const isChosen = given !== undefined || made !== undefined;
  const Icon = isChosen ? CheckCircleIcon : QuestionIcon;
  const state = given ? "Not sent" : isOnItsWay && waits ? "On its way" : undefined;
  const body = (
    <>
      <Compared {...props} />
      {change && <div className="flex flex-col gap-3 p-3" {...(isBusy ? { inert: "" } : {})}>
        <Answers {...answer} change={change} />
        <WhyKept decision={decision} change={change} />
        <SendRefusal {...answer} />
      </div>}
    </>
  );
  if (made && !isApplying) return <DecidedCard question={title} decision={decision} canChange={change !== undefined}>{body}</DecidedCard>;
  return (
    <section aria-label={title} className={cn("lock-request overflow-clip rounded-ui-12 border", change && !isChosen ? "border-ui-warning/50" : "border-ui-border")}>
      <div className="lock-request-head flex flex-wrap items-center gap-x-3 px-3 pt-2.5">
        <h3 className={cn("flex items-center gap-1.5 text-row", isChosen ? "text-ui-success" : change && "text-ui-warning")}><Icon size={18} weight="fill" aria-hidden />{title}</h3>
        <span className="flex gap-1.5 text-note tabular-nums" aria-label={`${additions} lines added, ${deletions} removed`}>
          {additions > 0 && <span className="text-ui-success">+{additions}</span>}
          {deletions > 0 && <span className="text-ui-danger">−{deletions}</span>}
        </span>
        {state && <span className="ml-auto text-note text-quiet">{state}</span>}
      </div>
      {body}
    </section>
  );
};

interface RequestAnswer extends Pick<Deciding, "change" | "send" | "problem"> {
  decision: Decision;
  /** Her answer is going, or the change she applied is not in the paper yet, whichever button sent that. */
  isBusy: boolean;
  /** That lasts: the button that says so. */
  waits?: "apply" | "send";
}

interface AnswerProps {
  decision: Decision;
  change: NonNullable<Deciding["change"]>;
}

const useRequestAnswer = ({ card }: LockRequest): RequestAnswer => {
  const { of, change, send, sending, problem } = useContext(DecidingContext) ?? {};
  const decision = of?.(card) ?? { card, pick: { options: [] } };
  const going = sending?.card.id === card.id ? sending : undefined;
  const isBusy = going !== undefined || decision.isApplying === true;
  const isSlow = useDelayedFlag(isBusy);
  return { decision, change, send, problem, isBusy, waits: isSlow ? (asksWhy(card, going?.given?.option) ? "send" : "apply") : undefined };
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
  const answer = useRequestAnswer(request);
  const { decision, change, isBusy, problem } = answer;
  // On its way: it is not answered another way now.
  const held = isBusy ? { inert: "" } : {};
  return (
    <Sheet title={REQUEST_TITLES[request.comparison.kind]} fill footer={change && <div className="flex flex-col gap-3" {...held}>
      {problem && <StatusLine tone="danger">{problem}</StatusLine>}
      <Answers {...answer} change={change} onPicked={nav.close} />
    </div>}>
      <div className="flex flex-col gap-3">
        <Why request={request} />
        <div className="-mx-4"><DocumentComparisonView comparison={request.comparison} parts={parts} words={COMPARISON_WORDS} /></div>
        {change && <div className="flex flex-col gap-3" {...held}><WhyKept decision={decision} change={change} /><SendRefusal {...answer} /></div>}
      </div>
    </Sheet>
  );
};

/**
 * The three answers (the User, 2027-01-02). Apply this change asks for her face
 * and puts the change in at once. Decline and Add to batch are picked, with a
 * check, and wait for Send all; tapped again, they are not.
 */
const Answers = ({ decision, change, send, isBusy, waits, onPicked }: RequestAnswer & AnswerProps & { onPicked?: () => void }): JSX.Element => {
  const { given, made, isApplying, pick: { options: [picked] } } = decision;
  // She has let it through, and its member has yet to make it.
  const isApplied = made?.option === ALLOW_LOCKED_CHANGE && !isApplying;
  const isRefused = asksWhy(decision.card, picked);
  const isBatched = given?.option === ALLOW_LOCKED_CHANGE;
  const toggle = (label: string): void => change(decision, { options: given?.option === label ? [] : [label], isOwn: false });
  /** Picked, it is another button: the second tap of a double one does nothing, wherever it lands (useDoubleTap). */
  const button = (words: string, isPicked: boolean, onClick: () => void, disabled = false): JSX.Element => (
    <Button key={`${words} ${isPicked}`} variant="outline" aria-pressed={isPicked} disabled={disabled} className={cn("flex-auto", isPicked && "border-transparent bg-ui-row-active text-ui-select-fg")} onClick={onClick}>
      {isPicked && <CheckIcon aria-hidden />}{words}
    </Button>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {button(DECLINE_CHANGE, isRefused, () => toggle(KEEP_LOCKED_TEXT))}
      {button(ADD_TO_BATCH, isBatched, () => {
        toggle(ALLOW_LOCKED_CHANGE);
        if (!isBatched) onPicked?.();
      }, isApplied)}
      <Button variant={isRefused ? "outline" : "primary"} className="w-full" busy={waits === "apply"} disabled={isBusy || isApplied} onClick={() => send?.(applyingNow(decision))}>{APPLY_CHANGE}</Button>
      {isBatched && <p className="w-full text-note text-quiet">{WITH_SEND_ALL}</p>}
    </div>
  );
};

/** Under Decline: what she would change instead. */
const WhyKept = ({ decision, change }: AnswerProps): JSX.Element | null => {
  const reveal = useReveal();
  if (!asksWhy(decision.card, decision.pick.options[0])) return null;
  return <div ref={reveal}><Field kind="lines" label={WHAT_INSTEAD} value={decision.pick.own ?? ""} onChange={(own) => change(decision, { own })} /></div>;
};

/** Sends a refusal alone; otherwise it goes with Send all. */
const SendRefusal = ({ decision, send, isBusy, waits }: RequestAnswer): JSX.Element | null => (decision.given && asksWhy(decision.card, decision.given.option)
  ? <Button className="min-w-24 self-end" variant="primary" busy={waits === "send"} disabled={isBusy} onClick={() => send?.(decision)}>Send</Button> : null);
