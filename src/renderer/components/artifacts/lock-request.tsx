import { useRef, useState, type MouseEventHandler, type ReactNode } from "react";
import { CheckCircleIcon, CheckIcon, QuestionIcon } from "@phosphor-icons/react";

import type { OwnMarks } from "@/components/content/comparison-cell";
import { DocumentComparisonView } from "@/components/content/document-comparison";
import type { MarkdownParts } from "@/components/content/markdown";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { asksWhy } from "../../../shared/lockedChange";
import { ADD_TO_BATCH, ALLOW_LOCKED_CHANGE, APPLY_CHANGE, DECLINE_CHANGE, KEEP_LOCKED_TEXT, shownRequestAnswer, WHAT_INSTEAD, WITH_SEND_ALL } from "../../../shared/lockedChangeWords";
import { REQUEST_TITLES, type LockRequest } from "../../../shared/requestedChange";
import type { DecisionCard } from "../../../shared/types";
import { appSentence, t, tMessage, useLocale } from "../../lib/i18n";
import { dropSpeaking, useSendSpoken } from "../chat/speaking-field";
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
 * it is about, inside the lock, amber until something is chosen; the text stays
 * where it is. Once answered, the paper's own text is back in its place and the
 * answer is one line under it. `lockMark`: the lock of a text in a line, whose
 * sign went with the words this stands for.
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
  const Icon = chosen ? CheckCircleIcon : QuestionIcon;
  return (
    <section ref={section} className="lock-request" aria-label={title} data-testid="decision-card" data-state={isOpen && !chosen ? "open" : undefined} data-mark={asks ? `${CARD_STOP}${card.id}` : undefined}>
      <div className="lock-request-head">
        <h5 data-chosen={chosen ? "" : undefined}><Icon size={16} weight="fill" aria-hidden />{title}</h5>
        <FileChangeCounts additions={comparison.additions} deletions={comparison.deletions} isBrief />
        <RequestState answer={answer} />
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

/** Beside what a request asks: that her answer is not sent. */
const RequestState = ({ answer: { notSent } }: Pick<AnsweredProps, "answer">): JSX.Element | null => (notSent ? <small className="lock-request-state">{t("Not sent")}</small> : null);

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
        <ComparisonWindow open={isWhole} onClose={() => setWhole(false)} title={title} paperName={paperName} why={why} change={change} parts={parts} state={<RequestState answer={answer} />}>
          <RequestAnswer card={card} answer={answer} onPicked={() => setWhole(false)} />
        </ComparisonWindow>
      </PictureCommentsContext.Provider>
      {!isWhole && <RequestAnswer card={card} answer={answer} />}
    </>
  );
};

/** A press of a button; the second one of a double click is none: what it does may have moved another button under the pointer. */
const onPress = (press: () => void): MouseEventHandler => ({ detail }) => { if (detail < 2) press(); };

/**
 * The three answers (the User, 2027-01-02). Apply this change asks for her
 * finger and puts the change in at once. Add to batch and Decline are picked,
 * with a check, and wait for Send all; pressed again, they are not. Under
 * Decline stands the field for what she would change instead, and a Send of its
 * own. No button moves as one is picked. An error stands last: it goes as she
 * presses, and would move the buttons from under the pointer.
 */
const RequestAnswer = ({ card, answer, onPicked }: AnsweredProps & { onPicked?: () => void }): JSX.Element | null => {
  const { answering, made, chosen, problem, notSent, pick, unpick, isApplying, isSending, send } = answer;
  const [isApplyPressed, setApplyPressed] = useState(false);
  const isRefused = asksWhy(card, chosen?.option);
  const isBatched = notSent && chosen?.option === ALLOW_LOCKED_CHANGE;
  const isBusy = isSending || isApplying;
  const isApplyGoing = isApplyPressed || isApplying || (isSending && !isRefused);
  // She has let it through, and its member has yet to make it.
  const isApplied = made?.option === ALLOW_LOCKED_CHANGE && !isApplying;
  const said = answerKey(answering?.batch ?? "", card);
  const toggle = (label: string): void => {
    if (chosen?.option === label && notSent) void unpick();
    else void pick(card.options.find((option) => option.label === label)!);
  };
  // What she is saying under Decline is put into its field first, and is there again when she declines after all.
  const decline = useSendSpoken(said, () => toggle(KEEP_LOCKED_TEXT), true);
  const batch = useSendSpoken(said, () => {
    toggle(ALLOW_LOCKED_CHANGE);
    if (!isBatched) onPicked?.();
  }, true);
  const refuse = useSendSpoken(said, () => void send(() => answering!.sendRequest(card, chosen!)));
  if (!answering) return null;
  const apply = async (): Promise<void> => {
    dropSpeaking(said);
    setApplyPressed(true);
    await send(() => answering.sendRequest(card, { option: ALLOW_LOCKED_CHANGE }));
    setApplyPressed(false);
  };
  return (
    // On its way: it is not answered another way now.
    <div className="lock-request-answer" {...(isBusy ? { inert: "" } : {})}>
      <div className="lock-request-buttons">
        <PickButton isPicked={isRefused} onPress={decline.send}>{t(DECLINE_CHANGE)}</PickButton>
        <Tooltip>
          <TooltipTrigger asChild><span className="inline-flex"><PickButton isPicked={isBatched} disabled={isApplied} onPress={batch.send}>{t(ADD_TO_BATCH)}</PickButton></span></TooltipTrigger>
          <TooltipContent>{t(WITH_SEND_ALL)}</TooltipContent>
        </Tooltip>
        <Button type="button" size="sm" variant={isRefused ? "outline" : "default"} className="relative" disabled={isBusy || isApplied} onClick={onPress(() => void apply())}>
          <ButtonWords isWaiting={isApplyGoing}>{t(APPLY_CHANGE)}</ButtonWords>
        </Button>
      </div>
      <AnswerField card={card} answer={answer} label={t(WHAT_INSTEAD)} />
      {isRefused && (notSent || isBusy) && (
        <div className="lock-request-buttons">
          <Button type="button" size="sm" className="relative min-w-14" disabled={isBusy} onClick={onPress(refuse.send)}><ButtonWords isWaiting={isBusy && !isApplyGoing}>{t("Send")}</ButtonWords></Button>
        </div>
      )}
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
    </div>
  );
};

/** An answer that is picked; as wide with its check as before, where half of that and its gap stand on either side. */
const PickButton = ({ isPicked, disabled, onPress: press, children }: { isPicked: boolean; disabled?: boolean; onPress: () => void; children: string }): JSX.Element => (
  <Button type="button" size="sm" variant="outline" aria-pressed={isPicked} disabled={disabled} onClick={onPress(press)}
    className={isPicked ? "border-transparent bg-ui-row-active text-ui-select-fg hover:bg-ui-row-active" : "px-5"}>
    {isPicked && <CheckIcon aria-hidden />}{children}
  </Button>
);
