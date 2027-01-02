import { NotePencilIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef } from "react";
import { WHAT_INSTEAD } from "../../shared/lockedChangeWords";
import { OptionPicture, standInPairs, type PicturedOption } from "../chat/option-picture";
import type { Draft, Pick } from "../data/drafts";
import { LinkedText } from "../documents/linked-text";
import { Button, IconButton } from "../kit/button";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import type { Card } from "../protocol/cards";
import { isAnswered, isInOwnWords, picksOf, questionsOf, takesNote, withPick, type Question } from "../view/picks";
import type { ChangeDraft } from "./use-card-draft";

interface PicksProps {
  card: Card;
  draft: Draft | undefined;
  onChange: ChangeDraft;
}

/** Her answers to a choice, or to each question of a card. Picking sends nothing. */
export const Picks = ({ card, draft, onChange }: PicksProps): JSX.Element => {
  const picks = picksOf(card, draft);
  const questions = questionsOf(card);
  const isBegun = questions.some((question) => isAnswered(question, picks[question.id]!));
  return (
    <>
      {questions.map((question) => (
        <Group key={question.id} chatId={card.conversationId} place={card.id} question={question} pick={picks[question.id]!} isChoice={card.kind === "choice"} isBegun={isBegun}
          onChange={(change) => onChange(withPick(card, draft, question, change))} />
      ))}
    </>
  );
};

interface GroupProps {
  /** The chat that keeps the pictures of its options. */
  chatId: string;
  /** As OptionPicture's. */
  place: string;
  question: Question;
  pick: Pick;
  /** The only question of its card: the sheet's title asks it, and its note opens from the buttons below. */
  isChoice: boolean;
  /** Some question of the card is answered: the others may stay empty. */
  isBegun: boolean;
  onChange: (change: Partial<Pick>) => void;
}

const Group = ({ chatId, place, question: asked, pick, isChoice, isBegun, onChange }: GroupProps): JSX.Element => {
  const { header, question, linked, many, options, takesOwn, isSecret, asksWhy } = asked;
  const isShown = useRef(false);
  useEffect(() => { isShown.current = true; }, []);
  /** A field that a tap brings out comes into view; one that was there as the request opened stays where it is. */
  const reveal = useCallback((field: HTMLDivElement | null): void => {
    if (isShown.current) field?.scrollIntoView({ block: "nearest" });
  }, []);
  const toggled = (id: string): string[] => pick.options.includes(id) ? pick.options.filter((one) => one !== id) : [...pick.options, id];
  const isOwn = isInOwnWords(asked, pick);
  const canNote = isChoice ? pick.options.length > 0 : takesNote(asked, pick);
  // Under the pick it belongs to; of several, or of pictures, under them all.
  const note = canNote && (asksWhy || pick.hasNoteOpen) && (
    <div ref={reveal} className="px-2 pb-2"><Field kind={isSecret ? "secret" : "lines"} label={asksWhy ? WHAT_INSTEAD : "Note"} value={pick.note ?? ""} onChange={(text) => onChange({ note: text })} /></div>
  );
  const choose = (id: string): void => onChange(many ? { options: toggled(id) } : { options: [id], isOwn: false });
  const pictured = options.flatMap(({ picture, ...option }): PicturedOption[] => (picture ? [{ ...option, file: picture, isChosen: pick.options.includes(option.id) }] : []));
  const isUnderAll = many || pictured.length > 0;
  const hint = !pick.own?.trim() && (isBegun ? "Optional" : "Type your answer to send it.");
  return (
    <section className={isChoice ? undefined : "border-ui-border not-first:border-t not-first:pt-2.5"}>
      {!isChoice && (
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1 py-2">
            {header && <p className="text-caption text-quiet">{header}</p>}
            <h3 className="text-row whitespace-pre-wrap">{linked ? <LinkedText text={linked} chatId={chatId} /> : question}</h3>
            {many && <p className="text-caption text-quiet">Select all that apply</p>}
          </div>
          {!asksWhy && <IconButton icon={NotePencilIcon} label={`Note: ${question}`} weight={pick.note ? "fill" : "regular"} className="-me-3" disabled={!canNote}
            aria-expanded={canNote && pick.hasNoteOpen === true} onClick={() => onChange({ hasNoteOpen: !pick.hasNoteOpen })} />}
        </div>
      )}
      <Options label={question} many={many} pairs={standInPairs(pictured)}>
        {options.map(({ id, label, description, isRecommended }, index) => {
          const shown = pictured.find((option) => option.id === id);
          return (
            <div key={id} data-picture={shown && ""}>
              <Option title={<><span className="text-quiet">{index + 1}.</span> {label}</>} note={description} badge={isRecommended ? "Recommended" : undefined} checked={pick.options.includes(id)}
                picture={shown && <OptionPicture chatId={chatId} place={place} question={question} options={pictured} option={shown} many={many} onPick={choose} />} onSelect={() => choose(id)} />
              {!isUnderAll && pick.options.includes(id) && note}
            </div>
          );
        })}
        {takesOwn && options.length > 0 && (
          <Option title="Write your own answer" checked={pick.isOwn === true} onSelect={() => onChange(many ? { isOwn: !pick.isOwn } : { isOwn: true, options: [] })} />
        )}
        {takesOwn && isOwn && (
          <div ref={reveal} className="px-2 pb-2">
            <Field kind={isSecret ? "secret" : "lines"} label="Your answer" placeholder={isSecret ? "Hidden as you type" : undefined} value={pick.own ?? ""}
              onChange={(own) => onChange({ own })} help={hint || undefined} />
          </div>
        )}
        {(isUnderAll || isOwn) && note}
      </Options>
    </section>
  );
};

/** Opens the note under the pick of a choice. Its words stay when it is closed. */
export const NoteButton = ({ card, draft, onChange }: PicksProps): JSX.Element => {
  const question = questionsOf(card)[0]!;
  const pick = picksOf(card, draft)[question.id]!;
  const canNote = pick.options.length > 0;
  return (
    <Button variant="text" className="flex-none! text-label" aria-expanded={canNote && pick.hasNoteOpen === true} disabled={!canNote}
      onClick={() => onChange(withPick(card, draft, question, { hasNoteOpen: !pick.hasNoteOpen }))}>
      {canNote && pick.hasNoteOpen ? "Hide note" : pick.note ? "Edit note" : "Add note"}
    </Button>
  );
};
