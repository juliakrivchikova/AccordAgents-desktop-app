import { NotePencilIcon } from "@phosphor-icons/react";
import { useRef } from "react";
import type { Draft, Pick } from "../data/drafts";
import { Button, IconButton } from "../kit/button";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import type { Card } from "../protocol/cards";
import { isAnswered, isInOwnWords, isUnwritten, picksOf, questionsOf, takesNote, withPick, type Question } from "../view/picks";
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
        <Group key={question.id} question={question} pick={picks[question.id]!} isChoice={card.kind === "choice"} isBegun={isBegun}
          onChange={(change) => onChange(withPick(card, draft, question, change))} />
      ))}
    </>
  );
};

interface GroupProps {
  question: Question;
  pick: Pick;
  /** The only question of its card: the sheet's title asks it, and its note opens from the buttons below. */
  isChoice: boolean;
  /** Some question of the card is answered: the others may stay empty. */
  isBegun: boolean;
  onChange: (change: Partial<Pick>) => void;
}

const Group = ({ question: asked, pick, isChoice, isBegun, onChange }: GroupProps): JSX.Element => {
  const { header, question, many, options, takesOwn, isSecret } = asked;
  const tapped = useRef(false);
  /** A field that a tap brings out comes into view; one that was there stays where it is. */
  const reveal = (field: HTMLDivElement | null): void => {
    if (field && tapped.current) field.scrollIntoView({ block: "nearest" });
    if (field) tapped.current = false;
  };
  const byTap = (change: Partial<Pick>) => (): void => {
    tapped.current = true;
    onChange(change);
  };
  const toggled = (id: string): string[] => pick.options.includes(id) ? pick.options.filter((one) => one !== id) : [...pick.options, id];
  const isOwn = isInOwnWords(asked, pick);
  const canNote = takesNote(asked, pick);
  // Under the pick it belongs to; of several, under them all.
  const note = canNote && pick.hasNoteOpen && (
    <div ref={reveal} className="px-2 pb-2"><Field kind={isSecret ? "secret" : "lines"} label="Note" value={pick.note ?? ""} onChange={(text) => onChange({ note: text })} /></div>
  );
  const hint = !pick.own?.trim() && (isUnwritten(asked, pick) || !isBegun ? "Type your answer to send it." : "Optional");
  return (
    <section className={isChoice ? undefined : "border-ui-border not-first:border-t not-first:pt-2.5"}>
      {!isChoice && (
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1 py-2">
            {header && <p className="text-caption text-quiet">{header}</p>}
            <h3 className="text-row whitespace-pre-wrap">{question}</h3>
            {many && <p className="text-caption text-quiet">Select all that apply</p>}
          </div>
          <IconButton icon={NotePencilIcon} label={`Note: ${question}`} weight={pick.note ? "fill" : "regular"} className="-me-3" disabled={!canNote}
            aria-expanded={canNote && pick.hasNoteOpen === true} onClick={byTap({ hasNoteOpen: !pick.hasNoteOpen })} />
        </div>
      )}
      <Options label={question} many={many}>
        {options.map(({ id, label, description, isRecommended }, index) => (
          <div key={id}>
            <Option title={<><span className="text-quiet">{index + 1}.</span> {label}</>} note={description} badge={isRecommended ? "Recommended" : undefined} checked={pick.options.includes(id)}
              onSelect={byTap(many ? { options: toggled(id) } : { options: [id], isOwn: false })} />
            {!many && pick.options.includes(id) && note}
          </div>
        ))}
        {takesOwn && options.length > 0 && (
          <Option title="Write your own answer" checked={pick.isOwn === true} onSelect={byTap(many ? { isOwn: !pick.isOwn } : { isOwn: true, options: [] })} />
        )}
        {takesOwn && isOwn && (
          <div ref={reveal} className="px-2 pb-2">
            <Field kind={isSecret ? "secret" : "lines"} label="Your answer" placeholder={isSecret ? "Hidden as you type" : undefined} value={pick.own ?? ""}
              onChange={(own) => onChange({ own })} help={hint || undefined} />
          </div>
        )}
        {(many || isOwn) && note}
      </Options>
    </section>
  );
};

/** Opens the note under the pick of a choice. Its words stay when it is closed. */
export const NoteButton = ({ card, draft, onChange }: PicksProps): JSX.Element => {
  const question = questionsOf(card)[0]!;
  const pick = picksOf(card, draft)[question.id]!;
  return (
    <Button variant="text" className="flex-none! text-label" aria-expanded={pick.hasNoteOpen === true} disabled={!takesNote(question, pick)}
      onClick={() => onChange(withPick(card, draft, question, { hasNoteOpen: !pick.hasNoteOpen }))}>
      {pick.hasNoteOpen ? "Hide note" : pick.note ? "Edit note" : "Add note"}
    </Button>
  );
};
