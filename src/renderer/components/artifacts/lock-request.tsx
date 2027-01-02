import { useRef, useState, type ReactNode } from "react";
import { CheckCircleIcon, LockIcon, XCircleIcon } from "@phosphor-icons/react";

import type { OwnMarks } from "@/components/content/comparison-cell";
import { DocumentComparisonView } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Fold } from "@/components/ui/fold";
import { ALLOW_LOCKED_CHANGE, shownRequestAnswer, WITH_SEND_ALL } from "../../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../../shared/requestedChange";
import { appSentence, t, useLocale } from "../../lib/i18n";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { useDrawnPlace } from "../comments/drawn-places";
import { FileChangeCounts } from "../files/file-change-parts";
import { CARD_STOP } from "./artifact-changes";
import { CardHeading, MadeAnswer, useCardAnswer, useUnfolded, type CardAnswerState } from "./card-answer";
import { CardAnswering } from "./card-answering";
import { ComparisonWindow, comparisonWords } from "./comparison-window";

interface LockRequestProps {
  request: LockRequest;
  /** How the paper on screen is drawn. */
  parts: MarkdownParts;
  paperName: string;
  /** What is marked on the words it stands for: what is new in them, what is commented on. */
  own?: OwnMarks;
}

/** An answer to a request as it is shown: Accept, Decline. */
const nameOf = (label: string): string => t(appSentence(shownRequestAnswer(label)));

/**
 * A member's request to change locked text. It stands in the place of the text
 * it is about, inside the lock, amber until she has answered it: a row she has
 * only picked is no answer yet (card-answering.tsx); the text stays where it is.
 * Once sent, the paper's own text is back in its place, the new one where she
 * accepted, and a refusal is one line under it. `lockMark`: the lock of a text
 * in a line, whose sign went with the words this stands for.
 */
export const LockRequestView = ({ lockMark, ...props }: LockRequestProps & { lockMark?: ReactNode }): JSX.Element => {
  useLocale();
  const { card, comparison } = props.request;
  const answer = useCardAnswer(card);
  const { answering, asks, made, said, isBatched, isApplying } = answer;
  const [unfolded, setUnfolded] = useUnfolded(answer);
  const section = useRef<HTMLElement>(null);
  useDrawnPlace(card.id, { find: () => section.current });
  const isAccepted = said?.option === ALLOW_LOCKED_CHANGE;
  const isSent = made !== undefined && !isBatched;
  const title = t(REQUEST_TITLES[comparison.kind][isSent && !isAccepted ? "declined" : "asked"]);
  const heading = {
    icon: isAccepted ? CheckCircleIcon : isSent ? XCircleIcon : LockIcon, title,
    tone: isAccepted ? "decided" as const : said ? "kept" as const : answering ? "asks" as const : undefined,
    counts: isSent ? undefined : <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />
  };
  if (made && said && !isApplying) {
    return (
      <section ref={section} className="chat-choice-card decision-card lock-answer" aria-label={title} data-testid="decision-card" data-state="decided">
        <MadeAnswer {...heading} asked={card.lock.asked.why} words={said.option === undefined ? said.words : nameOf(said.option)} at={made.at} isBatched={isBatched} isOpen={unfolded} onOpenChange={setUnfolded} />
        <Fold open={unfolded}><RequestBody {...props} answer={answer} title={title} isOpened /></Fold>
      </section>
    );
  }
  return (
    <section ref={section} className="lock-request" aria-label={title} data-testid="decision-card" data-state={answering && !said ? "open" : undefined} data-mark={asks ? `${CARD_STOP}${card.id}` : undefined}>
      <div className="lock-request-head">
        <CardHeading {...heading}>{isBatched && <small>{t("Not sent")}</small>}{lockMark}</CardHeading>
      </div>
      <RequestBody {...props} answer={answer} title={title} />
    </section>
  );
};

interface RequestBodyProps extends LockRequestProps {
  answer: CardAnswerState;
  title: string;
  /** Under the line of her answer, which says why it was asked. */
  isOpened?: boolean;
}

/** Why, what changes, and the answer: in the paper, and again over a comparison opened whole. */
const RequestBody = ({ request: { card, change, comparison }, parts, paperName, own, answer, title, isOpened }: RequestBodyProps): JSX.Element => {
  const [isWhole, setWhole] = useState(false);
  const { why } = card.lock.asked;
  const answers = (onBatched?: () => void): ReactNode => answer.answering && (
    <CardAnswering card={card} answer={answer} label={title} nameOf={nameOf} onBatched={onBatched}
      hint={answer.chosen && answer.chosen.option !== ALLOW_LOCKED_CHANGE ? undefined : t(WITH_SEND_ALL)} />
  );
  return (
    <>
      {why && !isOpened && <p className="lock-request-why">{why}</p>}
      {/* They are compared, not commented on. */}
      <PictureCommentsContext.Provider value={undefined}>
        {comparison.places.length > 0 && <DocumentComparisonView comparison={comparison} parts={parts} words={comparisonWords()} own={own} onOpen={() => setWhole(true)} />}
        <ComparisonWindow open={isWhole} onClose={() => setWhole(false)} title={title} paperName={paperName} why={why} change={change} parts={parts} state={answer.isBatched && <small className="lock-request-state">{t("Not sent")}</small>}>
          {answers(() => setWhole(false))}
        </ComparisonWindow>
      </PictureCommentsContext.Provider>
      {!isWhole && answers()}
    </>
  );
};
