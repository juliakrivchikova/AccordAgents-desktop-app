import { NotePencilIcon } from "@phosphor-icons/react";
import { useRef } from "react";
import type { Draft, Pick } from "../data/drafts";
import { Button, IconButton } from "../kit/button";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import type { Card } from "../protocol/cards";
import { offeredBy, picksOf, questionsOf, type Question } from "../view/picks";

type Change = (change: Partial<Draft>) => void;

interface PicksProps {
  card: Card;
  draft: Draft | undefined;
  onChange: Change;
}

/** The draft with one of its answers changed. A secret one's words stay out of what is written on the phone. */
const changed = (card: Card, draft: Draft | undefined, { id, isSecret }: Question, change: Partial<Pick>): Partial<Draft> => {
  const picks = picksOf(card, draft);
  const { own, ...pick } = { ...picks[id]!, ...change };
  return {
    offered: offeredBy(card),
    picks: { ...picks, [id]: isSecret ? pick : { ...pick, own } },
    ...(isSecret ? { secrets: { ...draft?.secrets, [id]: own ?? "" } } : {})
  };
};

/** Her answers to a choice, or to each question of a card. Picking sends nothing. */
export const Picks = ({ card, draft, onChange }: PicksProps): JSX.Element => {
  const picks = picksOf(card, draft);
  const isChoice = card.kind === "choice";
  return (
    <>
      {questionsOf(card).map((question) => (
        <Group key={question.id} question={question} pick={picks[question.id]!} isChoice={isChoice}
          onChange={(change) => onChange(changed(card, draft, question, change))} />
      ))}
    </>
  );
};

interface GroupProps {
  question: Question;
  pick: Pick;
  /** The only question of its card: the sheet's title asks it, and its note opens from the buttons below. */
  isChoice: boolean;
  onChange: (change: Partial<Pick>) => void;
}

const Group = ({ question: { question, many, options, takesOwn, isSecret }, pick, isChoice, onChange }: GroupProps): JSX.Element => {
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
  const isOwnOpen = pick.isOwn || options.length === 0;
  const note = pick.hasNoteOpen && (
    <div ref={reveal} className="px-2 pb-2"><Field kind="lines" label="Note" hideLabel placeholder="Add a note" value={pick.note ?? ""} onChange={(text) => onChange({ note: text })} /></div>
  );
  return (
    <section className={isChoice ? undefined : "border-ui-border not-first:border-t not-first:pt-2.5"}>
      {!isChoice && (
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1 py-2">
            <h3 className="text-row">{question}</h3>
            {many && <p className="text-caption text-quiet">Select all that apply</p>}
          </div>
          {!isSecret && <IconButton icon={NotePencilIcon} label={`Note: ${question}`} weight={pick.note ? "fill" : "regular"} className="-me-3" aria-expanded={pick.hasNoteOpen === true} onClick={byTap({ hasNoteOpen: !pick.hasNoteOpen })} />}
        </div>
      )}
      <Options label={question} many={many}>
        {options.map(({ id, label, description, isRecommended }) => (
          <div key={id}>
            <Option title={label} note={description} badge={isRecommended ? "Recommended" : undefined} checked={pick.options.includes(id)}
              onSelect={byTap(many ? { options: toggled(id) } : { options: [id], isOwn: false })} />
            {isChoice && pick.options.includes(id) && note}
          </div>
        ))}
        {takesOwn && options.length > 0 && (
          <Option title="Write your own answer" checked={pick.isOwn === true} onSelect={byTap(many ? { isOwn: !pick.isOwn } : { isOwn: true, options: [] })} />
        )}
        {takesOwn && isOwnOpen && (
          <div ref={reveal} className="px-2 pb-2">
            <Field kind={isSecret ? "secret" : "lines"} label="Your answer" hideLabel placeholder={isSecret ? "Hidden as you type" : "Your answer"} value={pick.own ?? ""}
              onChange={(own) => onChange({ own })} help={pick.own?.trim() ? undefined : "Type your answer to send it."} />
          </div>
        )}
        {isChoice ? pick.isOwn && note : note}
      </Options>
    </section>
  );
};

/** Opens the note under the pick of a choice. Its words stay when it is closed. */
export const NoteButton = ({ card, draft, onChange }: PicksProps): JSX.Element => {
  const question = questionsOf(card)[0]!;
  const pick = picksOf(card, draft)[question.id]!;
  return (
    <Button variant="text" className="flex-none! text-label" aria-expanded={pick.hasNoteOpen === true} disabled={!pick.isOwn && pick.options.length === 0}
      onClick={() => onChange(changed(card, draft, question, { hasNoteOpen: !pick.hasNoteOpen }))}>
      {pick.hasNoteOpen ? "Hide note" : pick.note ? "Edit note" : "Add note"}
    </Button>
  );
};
