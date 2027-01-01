import { useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "@phosphor-icons/react";

import { DocumentComparisonView, type ComparisonWords, type OwnMarks } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Fold } from "@/components/ui/fold";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT, WHY_KEPT } from "../../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../../shared/requestedChange";
import type { DecisionCard } from "../../../shared/types";
import { appSentence, t, tMessage, useLocale } from "../../lib/i18n";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { useDrawnPlace } from "../comments/drawn-places";
import { FileChangeCounts } from "../files/file-change-parts";
import { CARD_STOP } from "./artifact-changes";
import { AnswerField, MadeAnswer, useCardAnswer, type CardAnswerState } from "./card-answer";
import { LockRequestWindow } from "./lock-request-window";

interface LockRequestProps {
  request: LockRequest;
  /** How the paper on screen is drawn. */
  parts: MarkdownParts;
  paperName: string;
  /** What is marked on the words it stands for: what is new in them, what is commented on. */
  own?: OwnMarks;
}

const comparisonWords = (): ComparisonWords => ({
  before: t("Before"), after: t("After"), open: t("Open full comparison"),
  unchanged: (count) => t(count === 1 ? "{count} unchanged line" : "{count} unchanged lines", { count }),
  removed: (count) => t(count === 1 ? "{count} removed line" : "{count} removed lines", { count })
});

/**
 * A member's request to change locked text. It stands in the place of the text
 * it is about, inside the lock, amber until something is chosen. Choosing puts
 * the answer into the batch and sends nothing; the text stays where it is.
 * Once sent, the paper's own text is back in its place and the answer is one
 * line under it. `lockMark`: the lock of a text in a line, whose sign went
 * with the words this stands for.
 */
export const LockRequestView = ({ lockMark, ...props }: LockRequestProps & { lockMark?: ReactNode }): JSX.Element => {
  useLocale();
  const { card, comparison } = props.request;
  const answer = useCardAnswer(card);
  const { answering, made, said, chosen, notSent, isApplying } = answer;
  const [unfolded, setUnfolded] = useState(notSent);
  const [madeAt, setMadeAt] = useState(made?.at);
  // Answered just now, here or on another device: it folds to its line.
  if (made?.at !== madeAt) {
    setMadeAt(made?.at);
    setUnfolded(false);
  }
  const section = useRef<HTMLElement>(null);
  useDrawnPlace(card.id, { find: () => section.current });
  const title = t(REQUEST_TITLES[comparison.kind]);
  if (made && said && !isApplying) {
    return (
      <section ref={section} className="chat-choice-card decision-card lock-answer" aria-label={title} data-testid="decision-card" data-state="decided">
        <MadeAnswer question={title} words={said.option === undefined ? said.words : t(appSentence(said.option))} why={unfolded && answering ? undefined : said.why}
          at={made.at} notSent={notSent} isOpen={unfolded} onOpenChange={setUnfolded} />
        <Fold open={unfolded}><RequestBody {...props} answer={answer} title={title} /></Fold>
      </section>
    );
  }
  const isOpen = Boolean(answering);
  return (
    <section ref={section} className="lock-request" aria-label={title} data-testid="decision-card" data-state={isOpen && !chosen ? "open" : undefined} data-mark={isOpen && !made ? `${CARD_STOP}${card.id}` : undefined}>
      <div className="lock-request-head">
        <h5>{title}</h5>
        <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />
        <RequestState answer={answer} />
        {lockMark}
      </div>
      <RequestBody {...props} answer={answer} title={title} />
    </section>
  );
};

/** Beside what a request asks: that her answer is not sent, then that the change she let through is being made. */
export const RequestState = ({ answer: { notSent, isApplying } }: { answer: CardAnswerState }): JSX.Element | null => {
  const isSlow = useDelayedFlag(isApplying);
  if (isSlow) return <small><Spinner size={14} label={t("Applying…")} /></small>;
  return notSent ? <small>{t("Not sent")}</small> : null;
};

interface RequestBodyProps extends LockRequestProps {
  answer: CardAnswerState;
  title: string;
}

/** Why, what changes, and the answer: in the paper, and again over a comparison opened whole. */
const RequestBody = ({ request: { card, change, comparison }, parts, paperName, own, answer, title }: RequestBodyProps): JSX.Element => {
  const [isWhole, setWhole] = useState(false);
  const { why } = card.lock.asked;
  return (
    <>
      {why && <p className="lock-request-why">{why}</p>}
      {/* They are compared, not commented on. */}
      <PictureCommentsContext.Provider value={undefined}>
        {comparison.places.length > 0 && <DocumentComparisonView comparison={comparison} parts={parts} words={comparisonWords()} own={own} onOpen={() => setWhole(true)} />}
        <LockRequestWindow open={isWhole} onClose={() => setWhole(false)} title={title} paperName={paperName} why={why} change={change} parts={parts} words={comparisonWords()} state={<RequestState answer={answer} />}>
          <RequestAnswer card={card} answer={answer} onAllow={() => setWhole(false)} />
        </LockRequestWindow>
      </PictureCommentsContext.Provider>
      {!isWhole && <RequestAnswer card={card} answer={answer} />}
    </>
  );
};

/** Two buttons, and under "Keep as it is" a field for what is wrong with the change. */
const RequestAnswer = ({ card, answer, onAllow }: { card: DecisionCard; answer: CardAnswerState; onAllow?: () => void }): JSX.Element | null => {
  const { answering, chosen, problem, pick, isApplying } = answer;
  if (!answering) return null;
  const button = (label: typeof ALLOW_LOCKED_CHANGE | typeof KEEP_LOCKED_TEXT): JSX.Element => {
    const isChosen = chosen?.option === label;
    const option = card.options.find((one) => one.label === label)!;
    return (
      <Button type="button" size="sm" variant={!chosen && label === ALLOW_LOCKED_CHANGE ? "default" : "outline"} aria-pressed={isChosen}
        className={cn(isChosen && "border-transparent bg-ui-row-active text-ui-select-fg hover:bg-ui-row-active")}
        onClick={() => { void pick(option); if (label === ALLOW_LOCKED_CHANGE) onAllow?.(); }}>
        {isChosen && <CheckIcon aria-hidden />}{t(label)}
      </Button>
    );
  };
  return (
    // On its way: it is not answered another way now.
    <div className="lock-request-answer" {...(isApplying ? { inert: "" } : {})}>
      <div className="lock-request-buttons">{button(KEEP_LOCKED_TEXT)}{button(ALLOW_LOCKED_CHANGE)}</div>
      <AnswerField card={card} answer={answer} label={t(WHY_KEPT)} />
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
    </div>
  );
};
