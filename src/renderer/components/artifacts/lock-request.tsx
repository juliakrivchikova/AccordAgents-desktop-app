import { useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "@phosphor-icons/react";

import type { OwnMarks } from "@/components/content/comparison-cell";
import { DocumentComparisonView } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { cn } from "@/lib/utils";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT, shownRequestAnswer, WHAT_INSTEAD } from "../../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../../shared/requestedChange";
import type { DecisionCard } from "../../../shared/types";
import { appSentence, t, tMessage, useLocale } from "../../lib/i18n";
import { useSendSpoken } from "../chat/speaking-field";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { useDrawnPlace } from "../comments/drawn-places";
import { FileChangeCounts } from "../files/file-change-parts";
import { ButtonWords } from "../primitives";
import { CARD_STOP } from "./artifact-changes";
import { AnswerField, answerKey, MadeAnswer, useCardAnswer, useUnfolded, type CardAnswerState } from "./card-answer";
import { ComparisonWindow, comparisonWords } from "./comparison-window";

interface LockRequestProps {
  request: LockRequest;
  /** How the paper on screen is drawn. */
  parts: MarkdownParts;
  paperName: string;
  /** What is marked on the words it stands for: what is new in them, what is commented on. */
  own?: OwnMarks;
}

/**
 * A member's request to change locked text. It stands in the place of the text
 * it is about, inside the lock, amber until something is chosen. Choosing puts
 * the answer into the batch and sends nothing; the text stays where it is. Send
 * beside it sends this answer at once, and leaves the rest of the batch.
 * Once sent, the paper's own text is back in its place and the answer is one
 * line under it. `lockMark`: the lock of a text in a line, whose sign went
 * with the words this stands for.
 */
export const LockRequestView = ({ lockMark, ...props }: LockRequestProps & { lockMark?: ReactNode }): JSX.Element => {
  useLocale();
  const { card, comparison } = props.request;
  const answer = useCardAnswer(card);
  const { answering, asks, made, said, chosen, notSent, isApplying } = answer;
  const [unfolded, setUnfolded] = useUnfolded(answer);
  const section = useRef<HTMLElement>(null);
  useDrawnPlace(card.id, { find: () => section.current });
  const title = t(REQUEST_TITLES[comparison.kind]);
  if (made && said && !isApplying) {
    return (
      <section ref={section} className="chat-choice-card decision-card lock-answer" aria-label={title} data-testid="decision-card" data-state="decided">
        <MadeAnswer question={title} words={said.option === undefined ? said.words : t(appSentence(shownRequestAnswer(said.option)))} why={unfolded && answering ? undefined : said.why}
          at={made.at} notSent={notSent} isOpen={unfolded} onOpenChange={setUnfolded} />
        <Fold open={unfolded}><RequestBody {...props} answer={answer} title={title} /></Fold>
      </section>
    );
  }
  const isOpen = Boolean(answering);
  return (
    <section ref={section} className="lock-request" aria-label={title} data-testid="decision-card" data-state={isOpen && !chosen ? "open" : undefined} data-mark={asks ? `${CARD_STOP}${card.id}` : undefined}>
      <div className="lock-request-head">
        <h5>{title}</h5>
        <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />
        <RequestState card={card} answer={answer} />
        {lockMark}
      </div>
      <RequestBody {...props} answer={answer} title={title} />
    </section>
  );
};

interface AnsweredProps {
  card: DecisionCard;
  answer: CardAnswerState;
}

/** Sends this answer alone. It waits until the change she applied is in the paper, whichever button sent that. */
const RequestSend = ({ card, answer: { answering, chosen, notSent, isApplying, isSending, send } }: AnsweredProps): JSX.Element | null => {
  const isBusy = isSending || isApplying;
  const spoken = useSendSpoken(answerKey(answering?.batch ?? "", card), () => void send(() => answering!.sendRequest(card, chosen!)));
  if (!answering || !(notSent || isBusy)) return null;
  return (
    <Button type="button" size="xs" variant="outline" className="relative" disabled={isBusy} onClick={spoken.send}>
      <ButtonWords isWaiting={isBusy}>{t("Send")}</ButtonWords>
    </Button>
  );
};

/** Beside what a request asks: that her answer is not sent, and its Send. */
const RequestState = (props: AnsweredProps): JSX.Element => (
  <span className="lock-request-state">
    {props.answer.notSent && <small>{t("Not sent")}</small>}
    <RequestSend {...props} />
  </span>
);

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
        <ComparisonWindow open={isWhole} onClose={() => setWhole(false)} title={title} paperName={paperName} why={why} change={change} parts={parts} state={<RequestState card={card} answer={answer} />}>
          <RequestAnswer card={card} answer={answer} onAllow={() => setWhole(false)} />
        </ComparisonWindow>
      </PictureCommentsContext.Provider>
      {/* On the line of a decision its Send has no place beside "Not sent". */}
      {!isWhole && <RequestAnswer card={card} answer={answer} sends={answer.made !== undefined && !answer.isApplying} />}
    </>
  );
};

/** Two buttons, and under Decline a field for what she would change instead. */
const RequestAnswer = ({ card, answer, sends, onAllow }: AnsweredProps & { sends?: boolean; onAllow?: () => void }): JSX.Element | null => {
  const { answering, chosen, problem, pick, isApplying, isSending } = answer;
  if (!answering) return null;
  const button = (label: typeof ALLOW_LOCKED_CHANGE | typeof KEEP_LOCKED_TEXT): JSX.Element => {
    const isChosen = chosen?.option === label;
    const option = card.options.find((one) => one.label === label)!;
    return (
      <Button type="button" size="sm" variant={!chosen && label === ALLOW_LOCKED_CHANGE ? "default" : "outline"} aria-pressed={isChosen}
        className={cn(isChosen && "border-transparent bg-ui-row-active text-ui-select-fg hover:bg-ui-row-active")}
        onClick={() => { void pick(option); if (label === ALLOW_LOCKED_CHANGE) onAllow?.(); }}>
        {isChosen && <CheckIcon aria-hidden />}{t(appSentence(shownRequestAnswer(label)))}
      </Button>
    );
  };
  return (
    // On its way: it is not answered another way now.
    <div className="lock-request-answer" {...(isApplying || isSending ? { inert: "" } : {})}>
      <div className="lock-request-buttons">{button(KEEP_LOCKED_TEXT)}{button(ALLOW_LOCKED_CHANGE)}</div>
      <AnswerField card={card} answer={answer} label={t(WHAT_INSTEAD)} />
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
      {sends && answer.notSent && <div className="lock-request-buttons"><RequestSend card={card} answer={answer} /></div>}
    </div>
  );
};
