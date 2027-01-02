import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";

import { decisionKey } from "../../../shared/chatComments";
import { answerText, type AnswerWords } from "../../../shared/decisionCards";
import { asksWhy, offeredAnswer } from "../../../shared/lockedChange";
import type { DecisionAnswer, DecisionCard } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatTime } from "../chat/chat-time";
import { DictatedField } from "../chat/dictated-field";
import { dropSpeaking } from "../chat/speaking-field";
import { ArtifactDecisionsContext, chosenOf, type ArtifactDecisions } from "./artifact-decisions";

/** How one question of a paper stands for the User, and what she does with it. */
export interface CardAnswerState {
  /** Absent where it is only read. */
  answering: ArtifactDecisions["answering"];
  isNew: boolean;
  /** What she had answered before, where that is marked as changed. */
  before?: string;
  asks: boolean;
  made?: DecisionAnswer;
  /** What is picked now: in the batch, being written, or pressed a moment ago. */
  chosen?: AnswerWords;
  /** On the line of a decision: the change while it is not sent, the decision once she took the words of a change out. */
  said?: AnswerWords;
  /** What she writes: an answer of her own, or under Decline what she would change instead. */
  typed?: string;
  /** It differs from the decision that stands. */
  notSent: boolean;
  isApplying: boolean;
  problem?: string;
  /** Its field was asked for just now, and only then: one with words begun earlier takes no focus as the paper opens. */
  starts: boolean;
  setStarts: (starts: boolean) => void;
  /** Runs one change; a failure is told on the card. */
  act: (change: () => Promise<void>) => Promise<boolean>;
  /** The same for what sends the answer alone. */
  send: (change: () => Promise<void>) => Promise<boolean>;
  isSending: boolean;
  pick: (option: DecisionCard["options"][number]) => Promise<void>;
  /** Takes the pick back: nothing is chosen, as before. */
  unpick: () => Promise<void>;
}

/** What she dictates into the field of a question belongs to it, and to its paper. */
export const answerKey = (batch: string, { id: decisionId }: DecisionCard): string => decisionKey({ artifactId: batch, decisionId });

export function useCardAnswer(card: DecisionCard): CardAnswerState {
  const decisions = useContext(ArtifactDecisionsContext);
  const answering = decisions?.answering;
  const answer = decisions?.answerOf(card) ?? {};
  const { made, waiting, draft, isApplying = false, isGoing = false } = answer;
  const answered = chosenOf(card, answer);
  const written = draft && answered && answerText(answered).trim();
  // Pressed and on its way to the batch.
  const [pressed, setPressed] = useState<AnswerWords>();
  const [problem, setProblem] = useState<string>();
  const [starts, setStarts] = useState(false);
  const [isSendPressed, setSendPressed] = useState(false);

  // She may write what she would change before the press on its option is in the batch.
  const chosen = pressed === undefined || (draft && asksWhy(card, pressed.option)) ? answered : pressed;
  const saying = pressed ? chosen && answerText(chosen) : written;
  const act = async (change: () => Promise<void>): Promise<boolean> => {
    setProblem(undefined);
    try {
      await change();
      return true;
    } catch (cause) {
      setProblem(cleanIpcError(cause));
      return false;
    }
  };
  const said = (draft || waiting || pressed !== undefined) && chosen && (chosen.option || chosen.words?.trim()) ? chosen : made;
  const had = decisions?.marks?.answers.get(card.id);
  return {
    answering, isNew: decisions?.marks?.questions.has(card.id) ?? false, before: had && said && answerText(had) !== answerText(said) ? had.option ?? had.words : undefined, asks: Boolean(answering && answer.asks), made, chosen, problem, starts, setStarts, act, isApplying, isSending: isSendPressed || isGoing,
    send: async (change) => {
      setSendPressed(true);
      const isDone = await act(change);
      setSendPressed(false);
      return isDone;
    },
    said,
    typed: asksWhy(card, chosen?.option) ? chosen?.why ?? "" : chosen?.words,
    notSent: Boolean(waiting || (saying && saying !== (made && answerText(offeredAnswer(card, made))))),
    unpick: async () => { await act(() => answering!.unpick(card)); },
    pick: async (option) => {
      const press = answering!.picked(card, option);
      // Its field goes with an answer of her own.
      if (!asksWhy(card, option.label)) dropSpeaking(answerKey(answering!.batch, card));
      setPressed(press);
      setStarts(asksWhy(card, option.label));
      await act(() => answering!.pick(card, option));
      // She may have pressed another meanwhile.
      setPressed((last) => (last === press ? undefined : last));
    }
  };
}

interface AnswerFieldProps {
  card: DecisionCard;
  answer: CardAnswerState;
  label: string;
  readOnly?: boolean;
}

/** What she writes on a question, kept as every draft is (use-comment-drafts.ts): closing the panel loses nothing. */
export const AnswerField = ({ card, answer: { answering, typed, starts, setStarts, act }, label, readOnly }: AnswerFieldProps): JSX.Element | null => {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!starts) return;
    field.current?.focus({ preventScroll: true });
    setStarts(false);
  }, [starts, setStarts]);
  if (!answering || typed === undefined) return null;
  const keep = (): void => void act(() => answering.keep(card));
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // As in a comment: into the batch.
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    keep();
  };
  return (
    <DictatedField ref={field} className="min-h-14" aria-label={label} placeholder={label} rows={2} value={typed} readOnly={readOnly} data-kept=""
      names={[answerKey(answering.batch, card), answering.batch]} onSpoken={keep} onLate={(add) => void act(() => answering.late(card, typed, add))}
      onValueChange={(text) => answering.write(card, text)} onKeyDown={onKeyDown} onBlur={keep} />
  );
};

/** Whether the answer is opened over its line. Sent just now, here or on another device, it folds to that. */
export function useUnfolded({ made, notSent }: CardAnswerState): [boolean, (unfolded: boolean) => void] {
  const [unfolded, setUnfolded] = useState(notSent);
  const [madeAt, setMadeAt] = useState(made?.at);
  if (made?.at !== madeAt) {
    setMadeAt(made?.at);
    setUnfolded(false);
  }
  return [unfolded, setUnfolded];
}

interface MadeAnswerProps {
  question: string;
  /** What she decided, and what she wrote with it while the line alone says it. */
  words?: string;
  before?: string;
  why?: string;
  /** The option she picked, when it is a picture. */
  thumb?: ReactNode;
  at: string;
  notSent: boolean;
  isNew?: boolean;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

/** A decision she made: one line, which opens to what was asked. */
export const MadeAnswer = ({ question, words, before, why, thumb, at, notSent, isNew, isOpen, onOpenChange }: MadeAnswerProps): JSX.Element => {
  useLocale();
  return (
    <button type="button" className="decision-card-made" aria-expanded={isOpen} onClick={() => onOpenChange(!isOpen)}>
      <CheckIcon size={16} aria-hidden data-sent={!notSent || undefined} />
      <span>
        <small>{question}</small>
        <strong>{before === undefined ? words : <><del className="is-answer">{before}</del> <ins>{words}</ins></>}</strong>
        {why && <span>{why}</span>}
      </span>
      {thumb}
      {notSent || isNew ? <small>{t(notSent ? "Not sent" : "New question")}</small> : <ChatTime at={at} />}
      <CaretDownIcon size={14} aria-hidden className="decision-card-caret" />
    </button>
  );
};
