import { CheckCircleIcon, LockIcon, XCircleIcon } from "@phosphor-icons/react";
import { useContext, useEffect, useState } from "react";
import { DocumentComparisonView, type ComparisonWords } from "@/components/content/document-comparison";
import { cn } from "@/lib/utils";
import { ALLOW_LOCKED_CHANGE, shownRequestAnswer, WITH_SEND_ALL } from "../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../shared/requestedChange";
import { Layer } from "../app/layer";
import { useNav } from "../app/nav";
import { useTextParts } from "../chat/message-text";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";
import { CardAnswering, CardHeading, useCardAnswer, type CardAnswer } from "./card-answering";
import { DecidedCard } from "./decision-card";
import { drawPicture } from "./document-files";
import { DecidingContext } from "./use-deciding";

export const COMPARISON_WORDS: ComparisonWords = {
  before: "Before", after: "After", open: "Open full comparison",
  unchanged: (lines) => `${lines} unchanged ${lines === 1 ? "line" : "lines"}`,
  removed: (lines) => `${lines} removed ${lines === 1 ? "line" : "lines"}`
};

/** A refusal needs no confirmation. */
const batchHint = ({ decision: { given } }: CardAnswer): string | undefined => (given?.option === ALLOW_LOCKED_CHANGE ? WITH_SEND_ALL : undefined);

interface LockRequestProps {
  request: LockRequest;
  chatId: string;
}

/**
 * A member's request to change locked text, in the place of that text, amber
 * until she has answered it: a row she has only picked is no answer yet
 * (card-answering.tsx); the text stays where it is. Once sent, the paper's own
 * text is back, the new one where she accepted, and a refusal is one line
 * under it.
 */
export const LockRequestView = (props: LockRequestProps): JSX.Element => {
  const { card, comparison: { kind, additions, deletions } } = props.request;
  const answer = useCardAnswer(card);
  const { decision, change } = answer;
  const { given, made, isApplying, isBatched } = decision;
  const said = isBatched ? given : made;
  const isAccepted = said?.option === ALLOW_LOCKED_CHANGE;
  const isSent = made !== undefined && !isBatched;
  const title = REQUEST_TITLES[kind][isSent && !isAccepted ? "declined" : "asked"];
  const heading = {
    icon: isAccepted ? CheckCircleIcon : isSent ? XCircleIcon : LockIcon, title,
    tone: isAccepted ? "decided" as const : said ? "kept" as const : change ? "asks" as const : undefined,
    counts: !isSent && (
      <span className="ml-1 flex gap-1.5 tabular-nums" aria-label={`${additions} lines added, ${deletions} removed`}>
        {additions > 0 && <span className="text-ui-success">+{additions}</span>}
        {deletions > 0 && <span className="text-ui-danger">−{deletions}</span>}
      </span>
    )
  };
  const answering = change && <div className="p-3"><CardAnswering answer={answer} nameOf={shownRequestAnswer} hint={batchHint(answer)} /></div>;
  if (made && !isApplying) return <DecidedCard heading={heading} asked={card.lock.asked.why} decision={decision} nameOf={shownRequestAnswer}><Compared {...props} />{answering}</DecidedCard>;
  return (
    <section aria-label={title} className={cn("lock-request overflow-clip rounded-ui-12 border", change && !said ? "border-ui-warning/50" : "border-ui-border")}>
      <div className="lock-request-head"><CardHeading {...heading}>{isBatched && "Not sent"}</CardHeading></div>
      {card.lock.asked.why && <div className="px-3 pt-0.5 pb-2.5"><Why request={props.request} /></div>}
      <Compared {...props} />
      {answering}
    </section>
  );
};

const Why = ({ request }: Pick<LockRequestProps, "request">): JSX.Element | null => {
  const { why } = request.card.lock.asked;
  return why ? <p dir="auto" className="text-row whitespace-pre-wrap wrap-anywhere">{why}</p> : null;
};

/** What changes; a long one opens whole in a sheet. */
const Compared = ({ request: { card, comparison }, chatId }: LockRequestProps): JSX.Element | null => {
  const nav = useNav();
  const parts = useTextParts(chatId, false, true, undefined, drawPicture);
  return comparison.places.length > 0 ? <DocumentComparisonView comparison={comparison} parts={parts} words={COMPARISON_WORDS} onOpen={() => nav.show({ name: "locked-change", id: card.id })} /> : null;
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
  const answer = useCardAnswer(request.card);
  const { change, problem } = answer;
  return (
    <Sheet title={REQUEST_TITLES[request.comparison.kind].asked} fill footer={change && <div className="flex flex-col gap-3">
      {problem && <StatusLine tone="danger">{problem}</StatusLine>}
      <CardAnswering answer={answer} nameOf={shownRequestAnswer} hint={batchHint(answer)} onBatched={nav.close} />
    </div>}>
      <div className="flex flex-col gap-3">
        <Why request={request} />
        <div className="-mx-4"><DocumentComparisonView comparison={request.comparison} parts={parts} words={COMPARISON_WORDS} /></div>
      </div>
    </Sheet>
  );
};
