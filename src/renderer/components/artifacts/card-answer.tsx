import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CaretDownIcon, type Icon } from "@phosphor-icons/react";

import { decisionKey } from "../../../shared/chatComments";
import { answerText, type AnswerWords } from "../../../shared/decisionCards";
import { answerOnCard } from "../../../shared/lockedChange";
import type { DecisionAnswer, DecisionCard } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatTime } from "../chat/chat-time";
import { DictatedField } from "../chat/dictated-field";
import { dropSpeaking } from "../chat/speaking-field";
import { ArtifactDecisionsContext, type ArtifactDecisions } from "./artifact-decisions";

/** How one question of a paper stands for the User, and what she does with it. */
export interface CardAnswerState {
  /** Absent where it is only read. */
  answering: ArtifactDecisions["answering"];
  isNew: boolean;
  /** What she had answered before, where that is marked as changed. */
  before?: string;
  asks: boolean;
  made?: DecisionAnswer;
  /** What is picked now, her decision when that is nothing else. */
  chosen?: AnswerWords;
  /** What she has answered: what goes with the batch, else what she sent. A row that is only picked is no answer. */
  said?: AnswerWords;
  /** Her own words, while they are what is picked. */
  typed?: string;
  isBatched: boolean;
  isReady: boolean;
  isApplying: boolean;
  isSending: boolean;
  problem?: string;
  /** Its field was asked for just now, and only then: one with words begun earlier takes no focus as the paper opens. */
  starts: boolean;
  setStarts: (starts: boolean) => void;
  /** Runs one change; a failure is told on the card. */
  act: (change: () => Promise<void>) => Promise<void>;
  /** A row: one of the options, or (none) words of her own. */
  pick: (option?: DecisionCard["options"][number]) => void;
  /** What is picked goes into the batch, or out of it. */
  toggle: () => void;
  /** And at once, alone. */
  apply: () => void;
}

/** What she dictates into the field of a question belongs to it, and to its paper. */
export const answerKey = (batch: string, { id: decisionId }: DecisionCard): string => decisionKey({ artifactId: batch, decisionId });

export function useCardAnswer(card: DecisionCard): CardAnswerState {
  const decisions = useContext(ArtifactDecisionsContext);
  const answering = decisions?.answering;
  const { asks, made, chosen, isBatched = false, isReady = false, isApplying = false, isGoing = false } = decisions?.answerOf(card) ?? {};
  const [problem, setProblem] = useState<string>();
  const [starts, setStarts] = useState(false);
  const [isPressed, setPressed] = useState(false);

  const act = async (change: () => Promise<void>): Promise<void> => {
    setProblem(undefined);
    try {
      await change();
    } catch (cause) {
      setProblem(cleanIpcError(cause));
    }
  };
  const said = isBatched ? chosen : made && answerOnCard(card, made);
  const had = decisions?.marks?.answers.get(card.id);
  return {
    answering, isNew: decisions?.marks?.questions.has(card.id) ?? false, before: had && said && answerText(had) !== answerText(said) ? had.option ?? had.words : undefined,
    asks: Boolean(answering && asks), made, chosen, said, typed: chosen && chosen.option === undefined ? chosen.words ?? "" : undefined,
    isBatched, isReady, isApplying, isSending: isPressed || isGoing, problem, starts, setStarts, act,
    pick: (option) => {
      // Its field goes with an answer of her own.
      if (option) dropSpeaking(answerKey(answering!.batch, card));
      setStarts(option === undefined);
      void act(() => (option ? answering!.pick(card, option) : answering!.own(card)));
    },
    toggle: () => void act(() => (isBatched ? answering!.takeOut(card) : answering!.add(card))),
    apply: () => {
      setPressed(true);
      void act(() => answering!.send(card)).then(() => setPressed(false));
    }
  };
}

/** What she writes on a question, kept as every draft is (use-comment-drafts.ts): closing the panel loses nothing. */
export const AnswerField = ({ card, answer: { answering, typed, isBatched, starts, setStarts, act, toggle } }: { card: DecisionCard; answer: CardAnswerState }): JSX.Element | null => {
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
    if (isBatched) keep();
    else toggle();
  };
  return (
    <DictatedField ref={field} className="min-h-14" aria-label={t("Your answer")} placeholder={t("Your answer")} rows={2} value={typed} data-kept=""
      names={[answerKey(answering.batch, card), answering.batch]} onSpoken={keep} onLate={(add) => void act(() => answering.late(card, typed, add))}
      onValueChange={(text) => answering.write(card, text)} onKeyDown={onKeyDown} onBlur={keep} />
  );
};

/** Whether the answer is opened over its line. Sent just now, here or on another device, it folds to that. */
export function useUnfolded({ made, isBatched }: CardAnswerState): [boolean, (unfolded: boolean) => void] {
  const [unfolded, setUnfolded] = useState(isBatched);
  const [madeAt, setMadeAt] = useState(made?.at);
  if (made?.at !== madeAt) {
    setMadeAt(made?.at);
    setUnfolded(false);
  }
  return [unfolded, setUnfolded];
}

/** How a card stands, as its first row says it: it waits for her, she has decided it, or she left locked text as it is. Without one it is only read. */
export type CardTone = "asks" | "decided" | "kept";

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
  <span className="card-heading" data-tone={tone}>
    <Icon size={16} weight="fill" aria-hidden />
    <span>{title}</span>
    {counts}
    <span className="card-heading-end">{children}</span>
  </span>
);

interface MadeAnswerProps extends Omit<CardHeadingProps, "children"> {
  /** What was asked: the question, or why a change is. */
  asked?: string;
  /** What she answered. */
  words?: string;
  before?: string;
  /** The option she picked, when it is a picture. */
  thumb?: ReactNode;
  at: string;
  isBatched: boolean;
  isNew?: boolean;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

/** A decision she made: one line, which opens to what was asked. */
export const MadeAnswer = ({ asked, words, before, thumb, at, isBatched, isNew, isOpen, onOpenChange, ...heading }: MadeAnswerProps): JSX.Element => {
  useLocale();
  return (
    <button type="button" className="decision-card-made" aria-expanded={isOpen} onClick={() => onOpenChange(!isOpen)}>
      <CardHeading {...heading}>
        {isBatched || isNew ? <small>{t(isBatched ? "Not sent" : "New question")}</small> : <ChatTime at={at} />}
        <CaretDownIcon size={14} aria-hidden className="decision-card-caret" />
      </CardHeading>
      <span className="decision-card-said">
        <span>
          {asked && <small>{asked}</small>}
          <strong>{before === undefined ? words : <><del className="is-answer">{before}</del> <ins>{words}</ins></>}</strong>
        </span>
        {thumb}
      </span>
    </button>
  );
};
