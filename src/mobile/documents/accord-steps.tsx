import { CheckCircleIcon, CircleHalfIcon, CircleIcon } from "@phosphor-icons/react";
import { accordProgressNoteHead, accordProgressStages, type AccordStepState } from "../../shared/accordProgress";
import { sessionsMentionText } from "../../shared/sessionsViewText";
import { useNav } from "../app/nav";
import { useNames } from "../app/use-names";
import { Button } from "../kit/button";
import type { Chat } from "../protocol/chats";
import type { Accord } from "../view/documents";
import { nameIn, wordsIn } from "../view/names";
import { Contributors } from "./contributors";

const STEPS: Record<AccordStepState, JSX.Element> = {
  done: <CheckCircleIcon size={16} weight="fill" role="img" aria-label="Done" className="h-lh shrink-0 text-ui-success" />,
  active: <CircleHalfIcon size={16} weight="fill" role="img" aria-label="Now" className="h-lh shrink-0 text-ui-link" />,
  todo: <CircleIcon size={16} role="img" aria-label="Later" className="h-lh shrink-0 text-quiet" />
};

/** "Accord, led by @taylor with @drew, @gera", without the main session, which nothing names. */
export const AccordPeople = ({ chat, card: { facilitator, members } }: { chat: Chat; card: Accord["card"] }): JSX.Element => {
  const names = useNames();
  const lead = nameIn(chat, names, facilitator);
  const others = members.map((handle) => nameIn(chat, names, handle)).filter(Boolean).join(", ");
  return <p className="min-w-0 text-caption text-quiet wrap-anywhere">{`Accord${lead && `, led by ${lead}`}${others && `${lead ? "" : ","} with ${others}`}`}</p>;
};

/** Where an Accord stands: its steps with whom each waits for, or once it is reached what was agreed; and its document. */
export const AccordSteps = ({ accord: { card, progress }, chat }: { accord: Accord; chat: Chat }): JSX.Element => {
  const nav = useNav();
  const names = useNames();
  const { version, reached, artifactId } = progress;
  const stages = accordProgressStages(progress).filter(({ key }) => !reached || key === "reached" || key === "signatures");
  return (
    <div className="flex flex-col gap-3">
      <AccordPeople chat={chat} card={card} />
      <ol aria-label="Accord progress" className="flex flex-col gap-2.5">
        {(reached ? stages.reverse() : stages).map(({ key, state, label, detail, members }) => (
          <li key={key} className="flex gap-2 text-label">
            {STEPS[state]}
            <div className="min-w-0 flex-1">
              <p>{key === "reached" && version && reached ? `${label}, v${version.number}` : label}</p>
              {detail && <p className="text-note text-ui-text-2 wrap-anywhere">{wordsIn(names, detail)}</p>}
              {members.length > 0 && <div className="pt-1"><Contributors chat={chat} members={members} label={key === "drafts" ? "Proposal in" : "Signed"} complete={state === "done"} /></div>}
            </div>
          </li>
        ))}
      </ol>
      {version && (
        <div className="border-t border-ui-border-subtle pt-3">
          <p className="text-caption text-quiet wrap-anywhere">{wordsIn(names, accordProgressNoteHead(version))}</p>
          {version.note && <p dir="auto" className="whitespace-pre-wrap text-note wrap-anywhere">{sessionsMentionText(version.note, names)}</p>}
        </div>
      )}
      {artifactId && <Button className="self-start" onClick={() => nav.go({ kind: "document", chatId: chat.id, documentId: artifactId })}>Open paper</Button>}
    </div>
  );
};
