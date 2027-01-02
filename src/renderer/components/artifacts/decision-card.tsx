import { useContext, useId, useMemo, useRef, useState } from "react";
import { PencilLineIcon } from "@phosphor-icons/react";

import { Markdown, type MarkdownParts } from "@/components/content/markdown";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { DOCUMENT_INLINE } from "../../../shared/documentText";
import { pictureNamed } from "../../../shared/paperFiles";
import type { DecisionCard } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { OptionThumb, useOptionPictures, type OptionPictures } from "../chat/option-pictures";
import { useSendSpoken } from "../chat/speaking-field";
import { PictureActionsContext } from "../comments/commentable-picture";
import { useDrawnPlace } from "../comments/drawn-places";
import { useMarkdownParts } from "../content/markdown-text";
import { CARD_STOP, CHANGE_STOP } from "./artifact-changes";
import { AnswerField, answerKey, MadeAnswer, useCardAnswer, useUnfolded } from "./card-answer";
import { MissingPicture, PaperFilesContext, PaperPicture } from "./paper-picture";

/** An option of a question: its number, its name and what it means. */
const OptionWords = ({ card: { options, recommended }, index }: { card: DecisionCard; index: number }): JSX.Element => {
  const { label, description } = options[index]!;
  return (
    <>
      <span className="chat-choice-num" aria-hidden="true">{index + 1}.</span>
      <span className="chat-choice-option-body">
        <span className="chat-choice-option-title">
          <strong>{label}</strong>
          {recommended === index && <small className="chat-choice-recommended-chip">{t("Recommended")}</small>}
        </span>
        {description && <span className="chat-choice-option-description">{description}</span>}
      </span>
    </>
  );
};

/** The options of a question that are pictures of its paper. */
function useCardPictures({ question, options, recommended }: DecisionCard, chosen: string | undefined, onPick?: (index: number) => void): OptionPictures {
  const paper = useContext(PaperFilesContext);
  return useOptionPictures({
    conversationId: paper?.conversationId ?? "", question, onPick,
    options: options.map(({ label, description, picture }, index) => ({
      label, description, isRecommended: recommended === index, isChosen: label === chosen,
      ...(picture ? { picture: pictureNamed(paper?.files, picture) ?? <MissingPicture name={picture} /> } : {})
    }))
  });
}

/** A question as it is only read, with what the User chose and a word on how it stands: one that a change takes out or brings. */
export const ReadQuestion = ({ card, chosen, state }: { card: DecisionCard; chosen?: string; state?: string }): JSX.Element => {
  const pictures = useCardPictures(card, chosen);
  return (
    <section className="chat-choice-card decision-card" aria-label={card.question}>
      <div className="decision-card-head">
        <h5>{card.question}</h5>
        {state && <small>{state}</small>}
      </div>
      <div className="chat-choice-options decision-card-body" {...pictures.list}>
        {card.options.map(({ label }, index) => pictures.tile(index, (
          <div key={label} className={`chat-choice-option is-read${label === chosen ? " selected" : ""}`}><OptionWords card={card} index={index} /></div>
        )))}
      </div>
    </section>
  );
};

/**
 * A question to the User under the text it is about: the chat's question
 * card, amber until something is chosen. Choosing puts the answer into the
 * batch at once; Submit, where there is one, sends it alone. A decision she made is one line,
 * which opens to the options: only she changes it, the same way, and the line
 * stays over them, so nothing moves under the pointer. A change of locked text
 * is asked another way (lock-request.tsx).
 */
export const DecisionCardView = ({ card }: { card: DecisionCard }): JSX.Element => {
  useLocale();
  const answer = useCardAnswer(card);
  const { answering, isNew, before, asks, made, chosen, said, typed, notSent, problem, act, pick, setStarts } = answer;
  const [unfolded, setUnfolded] = useUnfolded(answer);
  const [sending, setSending] = useState(false);
  const name = useId();
  const section = useRef<HTMLElement>(null);
  useDrawnPlace(card.id, { find: () => section.current });
  const isOpen = Boolean(answering) && !made;
  const pictures = useCardPictures(card, chosen?.option, answering && !sending ? (index) => void pick(card.options[index]!) : undefined);
  const paper = useContext(PaperFilesContext);
  const saidPicture = pictureNamed(paper?.files, card.options.find(({ label }) => label === said?.option)?.picture ?? "");
  const send = async (): Promise<void> => {
    setSending(true);
    if (await act(() => answering!.send!(card))) setUnfolded(false);
    setSending(false);
  };
  const submit = useSendSpoken(answerKey(answering?.batch ?? "", card), () => { if (notSent) void send(); });

  return (
    <section
      ref={section}
      className="chat-choice-card decision-card"
      aria-label={card.question}
      data-testid="decision-card"
      data-state={made ? "decided" : isOpen && !chosen ? "open" : undefined}
      data-mark={asks ? `${CARD_STOP}${card.id}` : undefined}
    >
      <div data-mark={isNew || before !== undefined ? `${CHANGE_STOP}question-${card.id}` : undefined}>
        {made && said ? (
          <MadeAnswer question={card.question} words={said.option ?? said.words} before={before} at={made.at} notSent={notSent} isNew={isNew}
            thumb={saidPicture && <OptionThumb conversationId={paper!.conversationId} pictureId={saidPicture.id} />} isOpen={unfolded} onOpenChange={setUnfolded} />
        ) : (
          <div className="decision-card-head">
            <h5>{card.question}</h5>
            {(notSent || isNew) && <small>{t(notSent ? "Not sent" : "New question")}</small>}
          </div>
        )}
      </div>
      <Fold open={!made || unfolded} className="decision-card-body">
        <div className="chat-choice-options" role="radiogroup" aria-label={card.question} {...pictures.list}>
          {card.options.map((option, index) => pictures.tile(index, (
            <label key={option.label} className={`chat-choice-option ${chosen?.option === option.label ? "selected" : ""}`}>
              <input type="radio" name={name} checked={chosen?.option === option.label} disabled={!answering || sending} onChange={() => void pick(option)} />
              <OptionWords card={card} index={index} />
            </label>
          )))}
          {answering && (
            <label className={`chat-choice-option custom-answer-option ${typed !== undefined ? "selected" : ""}`}>
              <input type="radio" name={name} checked={typed !== undefined} disabled={sending} onChange={() => { setStarts(true); void act(() => answering.own(card)); }} />
              <span className="chat-choice-num chat-choice-custom-icon" aria-hidden="true"><PencilLineIcon size={14} /></span>
              <span className="chat-choice-option-body"><span className="chat-choice-option-title"><strong>{t("Write your own answer")}</strong></span></span>
            </label>
          )}
        </div>
        <AnswerField card={card} answer={answer} label={t("Your answer")} readOnly={sending} />
        {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
        {answering?.send && (
          <div className="chat-choice-actions">
            <Button type="button" variant="outline" size="sm" disabled={!(notSent || submit.isSpeaking) || sending} onClick={submit.send}>{t("Submit")}</Button>
          </div>
        )}
      </Fold>
    </section>
  );
};

/** A question is answered, not commented on or locked: nor are the pictures in it. */
const drawCard = (card: DecisionCard): JSX.Element => <PictureActionsContext.Provider value={undefined}><DecisionCardView card={card} /></PictureActionsContext.Provider>;

/** How a paper is drawn: as a message is, with its questions as cards and its pictures in their places. */
export const usePaperParts = (): MarkdownParts => {
  const parts = useMarkdownParts();
  return useMemo(() => ({
    ...parts,
    card: drawCard,
    inline: { ...parts.inline, ...DOCUMENT_INLINE },
    piece: (piece, place) => (piece.type === "picture" ? <PaperPicture name={piece.name} label={piece.label} place={place} /> : parts.piece(piece))
  }), [parts]);
};

/** A paper as it only reads: a draft, a text being edited. */
export const PaperText = ({ content }: { content: string }): JSX.Element => <Markdown content={content} parts={usePaperParts()} />;
