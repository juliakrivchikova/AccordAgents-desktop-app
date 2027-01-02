import { CheckCircleIcon, CircleDashedIcon, FileTextIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { decisionsNeeded } from "../../shared/artifacts";
import { artifactNoteActorLabel, artifactNoteVerb } from "../../shared/artifactNoteCard";
import type { ArtifactNoteProgress } from "../../shared/artifactNoteProgress";
import { sessionsMentionText } from "../../shared/sessionsViewText";
import { useNav, usePhone } from "../app/nav";
import { useNames } from "../app/use-names";
import { useStore } from "../data/store";
import { Row as Line, Rows } from "../kit/row";
import type { Chat } from "../protocol/chats";
import { noteOf } from "../view/documents";
import { actorIn } from "../view/names";
import type { Row } from "../view/rows";
import { clockOf } from "../view/time";

/** The line of a document written or changed in this chat; it opens the document. */
export const DocumentNote = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const nav = useNav();
  const names = useNames();
  const { marks, open, isDraft } = useStore(usePhone().documents, (documents) => ({ marks: documents.marks[row.id], open: documents.open[row.id], isDraft: documents.drafts[row.id] }));
  const { actor, action, artifactId, label, details, note } = noteOf(row)!;
  const who = actorIn(names, artifactNoteActorLabel(actor));
  // "signed v2, 1/2 signed", but "renamed, was ...".
  const did = [artifactNoteVerb(action), ...details].join(", ").replace(/^(\w+), (?=v\d|Draft)/, "$1 ");
  return (
    <Rows>
      <Line
        start={<FileTextIcon size={20} role="img" aria-label="Paper" />}
        caption={<span className="wrap-anywhere">{who ? `${who} ${did}` : did.charAt(0).toUpperCase() + did.slice(1)}</span>}
        title={<span dir="auto" className="wrap-anywhere">{label}</span>}
        value={<span className="text-caption text-quiet">{clockOf(row.createdAt)}</span>}
        note={(marks || note || open || isDraft) && (
          <>
            {(isDraft || open) && <span className="block">{isDraft && "Draft"}{isDraft && open && " · "}{open && <span className="text-ui-warning">{decisionsNeeded(open)}</span>}</span>}
            {marks && <Marks progress={marks} />}
            {note && <span dir="auto" className="block whitespace-pre-wrap wrap-anywhere">{sessionsMentionText(note, names)}</span>}
          </>
        )}
        onClick={() => nav.go({ kind: "document", chatId: chat.id, documentId: artifactId })}
      />
    </Rows>
  );
};

/** One mark for each member the document waited for when the note was written. */
const Marks = ({ progress: { kind, done, total, complete } }: { progress: ArtifactNoteProgress }): JSX.Element => (
  <span role="img" aria-label={`${kind === "drafts" ? "Proposals" : "Signed"} ${done.length} of ${total}`} className="flex flex-wrap gap-1 py-1">
    {Array.from({ length: total }, (_, index) => index < done.length
      ? <CheckCircleIcon key={index} size={16} weight="fill" className={cn(complete && "text-ui-success")} />
      : <CircleDashedIcon key={index} size={16} className="text-quiet" />)}
  </span>
);
