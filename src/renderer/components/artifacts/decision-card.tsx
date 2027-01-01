import { useContext, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CaretDownIcon, CheckIcon, PencilLineIcon } from "@phosphor-icons/react";

import { Markdown, type MarkdownParts } from "@/components/content/markdown";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { Textarea } from "@/components/ui/textarea";
import { answerText, answerWords, type AnswerWords } from "../../../shared/decisionCards";
import { DOCUMENT_INLINE } from "../../../shared/documentText";
import { asksWhy, offeredAnswer } from "../../../shared/lockedChange";
import { WHY_KEPT } from "../../../shared/lockedChangeWords";
import type { DecisionCard } from "../../../shared/types";
import { appSentence, t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { ChatTime } from "../chat/chat-time";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { useMarkdownParts } from "../content/markdown-text";
import { STOP_ID } from "./artifact-changes";
import { ArtifactDecisionsContext, type CardAnswer } from "./artifact-decisions";
import { PaperPicture } from "./paper-picture";

/** What she is writing. */
function drafted({ text, place }: NonNullable<CardAnswer["draft"]>): AnswerWords {
  const option = place.kind === "decision" ? place.option?.label : undefined;
  return option !== undefined && option === text.trim() ? { option } : { words: text };
}

/** What is chosen on the card: what she is writing, else what waits, else what she decided. */
function chosenOf(card: DecisionCard, { draft, waiting, made }: CardAnswer): AnswerWords | undefined {
  const given = draft ? drafted(draft) : waiting ? answerWords(waiting) : made;
  return given && offeredAnswer(card, given);
}

/**
 * A question to the User under the text it is about: the chat's question
 * card, amber until something is chosen. Choosing puts the answer into the
 * batch at once; Send now sends it alone. A decision she made is one line,
 * which opens to the options: only she changes it, the same way, and the line
 * stays over them, so nothing moves under the pointer. `children`: what is
 * asked, where the question alone does not say it.
 */
export const DecisionCardView = ({ card, children }: { card: DecisionCard; children?: ReactNode }): JSX.Element => {
  useLocale();
  const decisions = useContext(ArtifactDecisionsContext);
  const answering = decisions?.answering;
  const answer = decisions?.answerOf(card) ?? {};
  const { made, waiting, draft } = answer;
  const answered = chosenOf(card, answer);
  const written = draft && answered && answerText(answered).trim();
  const notSent = Boolean(waiting || (written && written !== (made && answerText(offeredAnswer(card, made)))));
  const [unfolded, setUnfolded] = useState(notSent);
  // Pressed and on its way to the batch.
  const [pressed, setPressed] = useState<string>();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const name = useId();
  // To let locked text change the app itself asks: in the User's language. The rest is its author's words.
  const say = (text: string): string => (card.lock ? t(appSentence(text)) : text);
  const field = useRef<HTMLTextAreaElement>(null);

  // She may write what is wrong with a change before the press on its option is in the batch.
  const chosen: AnswerWords | undefined = pressed === undefined || (draft && asksWhy(card, pressed)) ? answered : { option: pressed };
  const isOpen = Boolean(answering) && !made;
  // On its line: the change while it is not sent, the decision once she took the words of a change out.
  const said = (draft || waiting || pressed !== undefined) && chosen && (chosen.option || chosen.words?.trim()) ? chosen : made;
  // What she writes: an answer of her own, or what is wrong with the change under "Keep as it is".
  const typed = asksWhy(card, chosen?.option) ? chosen?.why ?? "" : chosen?.words;
  const typedLabel = t(card.lock ? WHY_KEPT : "Your answer");

  // Chosen just now, and only then: a card with words begun earlier takes no focus as the artifact opens.
  const [starts, setStarts] = useState(false);
  useLayoutEffect(() => {
    if (!starts) return;
    field.current?.focus({ preventScroll: true });
    setStarts(false);
  }, [starts]);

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
  const pick = async (option: DecisionCard["options"][number]): Promise<void> => {
    setPressed(option.label);
    setStarts(asksWhy(card, option.label));
    await act(() => answering!.pick(card, option));
    setPressed(undefined);
  };
  const send = async (): Promise<void> => {
    setSending(true);
    if (await act(() => answering!.send(card))) setUnfolded(false);
    setSending(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // As in a comment: into the batch.
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void act(() => answering!.keep(card));
  };

  return (
    <section
      className="chat-choice-card decision-card"
      aria-label={say(card.question)}
      data-testid="decision-card"
      data-state={made ? "decided" : isOpen && !chosen ? "open" : undefined}
      data-mark={isOpen ? `${STOP_ID}card ${card.id}` : undefined}
    >
      {made && said ? (
        <button type="button" className="decision-card-made" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
          <CheckIcon size={16} aria-hidden data-sent={!notSent || undefined} />
          <span>
            <small>{say(card.question)}</small>
            <strong>{said.option === undefined ? said.words : say(said.option)}</strong>
            {said.why && !(unfolded && answering) && <span>{said.why}</span>}
          </span>
          {notSent ? <small>{t("Not sent")}</small> : <ChatTime at={made.at} />}
          <CaretDownIcon size={14} aria-hidden className="decision-card-caret" />
        </button>
      ) : (
        <div className="decision-card-head">
          <h5>{say(card.question)}</h5>
          {notSent && <small>{t("Not sent")}</small>}
        </div>
      )}
      <Fold open={!made || unfolded} className="decision-card-body">
        {children}
        <div className="chat-choice-options" role="radiogroup" aria-label={say(card.question)}>
          {card.options.map((option, index) => (
            <label key={option.label} className={`chat-choice-option ${chosen?.option === option.label ? "selected" : ""}`}>
              <input type="radio" name={name} checked={chosen?.option === option.label} disabled={!answering || sending} onChange={() => void pick(option)} />
              <span className="chat-choice-num" aria-hidden="true">{index + 1}.</span>
              <span className="chat-choice-option-body">
                <span className="chat-choice-option-title">
                  <strong>{say(option.label)}</strong>
                  {card.recommended === index && <small className="chat-choice-recommended-chip">{t("Recommended")}</small>}
                </span>
                {option.description && <span className="chat-choice-option-description">{say(option.description)}</span>}
              </span>
            </label>
          ))}
          {answering && !card.lock && (
            <label className={`chat-choice-option custom-answer-option ${typed !== undefined ? "selected" : ""}`}>
              <input type="radio" name={name} checked={typed !== undefined} disabled={sending} onChange={() => { setStarts(true); void act(() => answering.own(card)); }} />
              <span className="chat-choice-num chat-choice-custom-icon" aria-hidden="true"><PencilLineIcon size={14} /></span>
              <span className="chat-choice-option-body"><span className="chat-choice-option-title"><strong>{t("Write your own answer")}</strong></span></span>
            </label>
          )}
        </div>
        {answering && typed !== undefined && (
          <Textarea
            ref={field}
            className="min-h-14"
            aria-label={typedLabel}
            placeholder={typedLabel}
            rows={2}
            value={typed}
            readOnly={sending}
            // Kept as every draft is (use-comment-drafts.ts): closing the panel loses nothing.
            data-kept=""
            onChange={(event) => answering.write(card, event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={() => void act(() => answering.keep(card))}
          />
        )}
        {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
        {answering && (
          <div className="chat-choice-actions">
            <Button type="button" variant="outline" size="sm" disabled={!notSent || sending} onClick={() => void send()}>{t("Send now")}</Button>
          </div>
        )}
      </Fold>
    </section>
  );
};

/** A question is answered, not commented on: nor are the pictures in it. */
const drawCard = (card: DecisionCard): JSX.Element => <PictureCommentsContext.Provider value={undefined}><DecisionCardView card={card} /></PictureCommentsContext.Provider>;

/** How a paper is drawn: as a message is, with its questions as cards and its pictures in their places. */
export const usePaperParts = (): MarkdownParts => {
  const parts = useMarkdownParts();
  return useMemo(() => ({
    ...parts,
    card: drawCard,
    inline: { ...parts.inline, ...DOCUMENT_INLINE },
    piece: (piece) => (piece.type === "picture" ? <PaperPicture name={piece.name} label={piece.label} /> : parts.piece(piece))
  }), [parts]);
};

/** A paper as it only reads: a draft, a text being edited. */
export const PaperText = ({ content }: { content: string }): JSX.Element => <Markdown content={content} parts={usePaperParts()} />;
