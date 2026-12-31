import { useMemo } from "react";
import type { MarkdownNotes } from "@/components/content/markdown-notes";
import { askedChange, lockedChangeCards, type AskedLock } from "../../shared/lockedChange";
import type { ArtifactLock } from "../../shared/types";
import { MessageText } from "../chat/message-text";
import { PRESENCE_NAME } from "../data/presence";
import { DecisionCardView, drawDecision } from "./decision-card";
import { drawPicture } from "./document-files";

/** The text of a document, its questions to her as cards. `locks`: with its current version, for the changes of locked text that are asked for. */
export const DocumentText = ({ text, chatId, locks }: { text: string; chatId: string; locks?: readonly ArtifactLock[] }): JSX.Element => {
  const notes = useMemo((): MarkdownNotes => {
    const cards = lockedChangeCards(locks, PRESENCE_NAME);
    return {
      marks: [], boxes: [], removed: [],
      under: cards.map(({ id, lock }) => ({ id, at: lock!.passage.to })),
      drawUnder: (under) => cards.filter(({ id }) => id === under).map((card) => (
        <DecisionCardView key={card.id} card={card}><AskedChange text={text} lock={card.lock!} /></DecisionCardView>
      )),
      drawIn: () => null
    };
  }, [text, locks]);
  return <div className="text-reading"><MessageText asWritten text={text} chatId={chatId} card={drawDecision} picture={drawPicture} notes={notes} /></div>;
};

/** Why locked text should change, and what of it does. */
const AskedChange = ({ text, lock }: { text: string; lock: AskedLock }): JSX.Element => (
  <div className="flex flex-col gap-1.5 pb-2 text-note">
    {lock.asked.why && <p dir="auto" className="whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{lock.asked.why}</p>}
    <p dir="auto" className="whitespace-pre-wrap text-ui-text wrap-anywhere">
      {askedChange(text, lock).map(({ kind, text: words }, index, all) =>
        kind === "added" ? <ins key={index} className="rounded-ui-4 bg-ui-success/20 no-underline">{words}</ins>
          : kind === "removed" ? <span key={index}><del className="rounded-ui-4 bg-ui-danger/15 text-quiet">{words}</del>{all[index + 1]?.kind === "added" && " "}</span>
            : words)}
    </p>
  </div>
);
