import { useContext, useMemo, useRef } from "react";
import { CheckCircleIcon, QuestionIcon } from "@phosphor-icons/react";

import { Markdown, type MarkdownParts } from "@/components/content/markdown";
import { Fold } from "@/components/ui/fold";
import { answerText } from "../../../shared/decisionCards";
import { DOCUMENT_INLINE } from "../../../shared/documentText";
import { pictureNamed } from "../../../shared/paperFiles";
import type { DecisionAnswer, DecisionCard } from "../../../shared/types";
import { t, useLocale } from "../../lib/i18n";
import { OptionThumb, useOptionPictures, type OptionPictures } from "../chat/option-pictures";
import { PictureActionsContext } from "../comments/commentable-picture";
import { useDrawnPlace } from "../comments/drawn-places";
import { useMarkdownParts } from "../content/markdown-text";
import { CARD_STOP, CHANGE_STOP } from "./artifact-changes";
import { CardHeading, MadeAnswer, useCardAnswer, useUnfolded } from "./card-answer";
import { CardAnswering, OptionWords } from "./card-answering";
import { MissingPicture, PaperFilesContext, PaperPicture } from "./paper-picture";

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

/** How a question stands, in its first row: "Decision needed", or that she has decided. In amber while it waits for her here. */
const questionHeading = (isDecided: boolean, isAsked: boolean) => ({
  icon: isDecided ? CheckCircleIcon : QuestionIcon, title: t(isDecided ? "Decided" : "Decision needed"), tone: isDecided ? "decided" as const : isAsked ? "asks" as const : undefined
});

/** A question as it is only read, with what the User answered: in a version beside another, where it cannot be answered. */
export const ReadQuestion = ({ card, answer, isNew }: { card: DecisionCard; answer?: DecisionAnswer; isNew?: boolean }): JSX.Element => {
  const chosen = answer?.option;
  const pictures = useCardPictures(card, chosen);
  const state = isNew ? t("New question") : answer && t("You chose «{answer}»", { answer: answerText(answer) });
  return (
    <section className="chat-choice-card decision-card" aria-label={card.question}>
      <div className="decision-card-head">
        <CardHeading {...questionHeading(answer !== undefined, false)}>{state && <small>{state}</small>}</CardHeading>
        <h5>{card.question}</h5>
      </div>
      <div className="decision-card-body card-answering">
        <div className="chat-choice-options" {...pictures.list}>
          {card.options.map(({ label }, index) => pictures.tile(index, (
            <div key={label} className={`chat-choice-option is-read${label === chosen ? " selected" : ""}`}><OptionWords card={card} index={index} /></div>
          )))}
        </div>
      </div>
    </section>
  );
};

/**
 * A question to the User under the text it is about, amber until she has
 * answered it: a row she has only picked is no answer yet (card-answering.tsx).
 * A decision she made is one line, which opens to the options: only she changes
 * it, the same way, and the line stays over them, so nothing moves under the
 * pointer. A change of locked text is asked with the same rows and buttons
 * (lock-request.tsx).
 */
export const DecisionCardView = ({ card }: { card: DecisionCard }): JSX.Element => {
  useLocale();
  const answer = useCardAnswer(card);
  const { answering, isNew, before, asks, made, chosen, said, isBatched, isSending, pick } = answer;
  const [unfolded, setUnfolded] = useUnfolded(answer);
  const section = useRef<HTMLElement>(null);
  useDrawnPlace(card.id, { find: () => section.current });
  const pictures = useCardPictures(card, chosen?.option, answering && !isSending ? (index) => pick(card.options[index]!) : undefined);
  const paper = useContext(PaperFilesContext);
  const saidPicture = pictureNamed(paper?.files, card.options.find(({ label }) => label === said?.option)?.picture ?? "");
  const heading = questionHeading(said !== undefined, Boolean(answering));

  return (
    <section
      ref={section}
      className="chat-choice-card decision-card"
      aria-label={card.question}
      data-testid="decision-card"
      data-state={made ? "decided" : answering && !isBatched ? "open" : undefined}
      data-mark={asks ? `${CARD_STOP}${card.id}` : undefined}
    >
      <div data-mark={isNew || before !== undefined ? `${CHANGE_STOP}question-${card.id}` : undefined}>
        {made && said ? (
          <MadeAnswer {...heading} asked={card.question} words={said.option ?? said.words} before={before} at={made.at} isBatched={isBatched} isNew={isNew}
            thumb={saidPicture && <OptionThumb conversationId={paper!.conversationId} pictureId={saidPicture.id} />} isOpen={unfolded} onOpenChange={setUnfolded} />
        ) : (
          <div className="decision-card-head">
            <CardHeading {...heading}>{(isBatched || isNew) && <small>{t(isBatched ? "Not sent" : "New question")}</small>}</CardHeading>
            <h5>{card.question}</h5>
          </div>
        )}
      </div>
      <Fold open={!made || unfolded} className="decision-card-body"><CardAnswering card={card} answer={answer} label={card.question} pictures={pictures} /></Fold>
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
