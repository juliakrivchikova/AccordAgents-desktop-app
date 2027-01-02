import { useId, type MouseEventHandler, type ReactNode } from "react";
import { CheckIcon, PencilLineIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ADD_TO_BATCH, APPLY_NOW } from "../../../shared/lockedChangeWords";
import type { DecisionCard } from "../../../shared/types";
import { t, tMessage } from "../../lib/i18n";
import { WORDS_ONLY, type OptionPictures } from "../chat/option-pictures";
import { useSendSpoken } from "../chat/speaking-field";
import { ButtonWords } from "../primitives";
import { AnswerField, answerKey, type CardAnswerState } from "./card-answer";

/** An option of a card: its number, its name and what it means. */
export const OptionWords = ({ card: { options, recommended }, index, name = options[index]!.label }: { card: DecisionCard; index: number; /** As it is shown, where the label is not. */ name?: string }): JSX.Element => {
  const { description } = options[index]!;
  return (
    <>
      <span className="chat-choice-num" aria-hidden="true">{index + 1}.</span>
      <span className="chat-choice-option-body">
        <span className="chat-choice-option-title">
          <strong>{name}</strong>
          {recommended === index && <small className="chat-choice-recommended-chip">{t("Recommended")}</small>}
        </span>
        {description && <span className="chat-choice-option-description">{description}</span>}
      </span>
    </>
  );
};

interface CardAnsweringProps {
  card: DecisionCard;
  answer: CardAnswerState;
  /** What is asked, for a screen reader. */
  label: string;
  /** An option as it is shown, where its label is not. */
  nameOf?: (label: string) => string;
  pictures?: Pick<OptionPictures, "list" | "tile">;
  /** What the batch does with it, told over Add to batch. */
  hint?: string;
  /** What is picked went into the batch. */
  onBatched?: () => void;
}

/** In a low window the buttons stand over the place of an error (decisions.css). */
const comeIntoSight = (error: HTMLElement | null): void => error?.scrollIntoView?.({ block: "nearest" });

/**
 * Where she answers a card of a paper, the same under a question and under a
 * request about locked text (the User, 2027-01-02, paper "Заголовок у карточки
 * решения"). She picks a row, then says what becomes of it: Add to batch has it
 * wait for Send all, Apply now sends it at once. Until then the card still asks
 * her. An error stands last: it goes as she presses, and would move the buttons
 * from under the pointer.
 */
export const CardAnswering = ({ card, answer, label, nameOf = (name) => name, pictures: { list, tile } = WORDS_ONLY, hint, onBatched }: CardAnsweringProps): JSX.Element => {
  const { answering, chosen, typed, problem, pick, isSending, isApplying } = answer;
  const name = useId();
  const row = (isPicked: boolean, onPick: () => void, words: ReactNode, key: string, className = ""): JSX.Element => (
    <label key={key} className={`chat-choice-option ${className} ${isPicked ? "selected" : ""}`}>
      <input type="radio" name={name} checked={isPicked} disabled={!answering} onChange={onPick} />
      {words}
    </label>
  );
  return (
    // On its way: it is not answered another way now.
    <div className="card-answering" {...(isSending || isApplying ? { inert: "" } : {})}>
      <div className="chat-choice-options" role="radiogroup" aria-label={label} {...list}>
        {card.options.map((option, index) => tile(index, row(
          chosen?.option === option.label, () => pick(option), <OptionWords card={card} index={index} name={nameOf(option.label)} />, option.label
        )))}
        {answering && row(typed !== undefined, () => pick(), (
          <>
            <span className="chat-choice-num chat-choice-custom-icon" aria-hidden="true"><PencilLineIcon size={14} /></span>
            <span className="chat-choice-option-body"><span className="chat-choice-option-title"><strong>{t("Write your own answer")}</strong></span></span>
          </>
        ), "", "custom-answer-option")}
      </div>
      <AnswerField card={card} answer={answer} />
      {answering && <CardButtons name={answerKey(answering.batch, card)} answer={answer} hint={hint} onBatched={onBatched} />}
      {problem && <p ref={comeIntoSight} className="comment-box-error" role="alert">{tMessage(problem)}</p>}
    </div>
  );
};

/** A press of a button; the second one of a double click is none: what it does may have moved another button under the pointer. */
const onPress = (press: () => void): MouseEventHandler => ({ detail }) => { if (detail < 2) press(); };

/** `name`: of the field whose words go with a press (speaking-field.ts). */
const CardButtons = ({ name, answer: { isBatched, isReady, isSending, isApplying, toggle, apply }, hint, onBatched }: { name: string; answer: CardAnswerState } & Pick<CardAnsweringProps, "hint" | "onBatched">): JSX.Element => {
  const batch = useSendSpoken(name, () => {
    toggle();
    if (!isBatched) onBatched?.();
  }, { isAnyway: isBatched });
  const send = useSendSpoken(name, apply);
  const canSend = isReady || send.isSpeaking;
  // As wide with its check as without, where half of that and its gap stand on either side.
  const add = (
    <Button type="button" size="sm" variant="outline" aria-pressed={isBatched} disabled={!canSend && !isBatched} onClick={onPress(batch.send)}
      className={isBatched ? "border-transparent bg-ui-row-active text-ui-select-fg hover:bg-ui-row-active" : "px-5"}>
      {isBatched && <CheckIcon aria-hidden />}{t(ADD_TO_BATCH)}
    </Button>
  );
  return (
    <div className="card-buttons">
      {hint ? <Tooltip><TooltipTrigger asChild><span className="inline-flex">{add}</span></TooltipTrigger><TooltipContent>{hint}</TooltipContent></Tooltip> : add}
      <Button type="button" size="sm" variant={canSend ? "default" : "outline"} className="relative" disabled={!canSend} onClick={onPress(send.send)}><ButtonWords isWaiting={isSending || isApplying}>{t(APPLY_NOW)}</ButtonWords></Button>
    </div>
  );
};
