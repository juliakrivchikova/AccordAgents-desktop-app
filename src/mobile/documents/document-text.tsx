import { useContext, useMemo } from "react";
import type { MarkdownNotes } from "@/components/content/markdown-notes";
import { cutBlocks, type InPlace } from "../../shared/documentRows";
import { documentText } from "../../shared/documentText";
import { lockRequests } from "../../shared/requestedChange";
import type { ArtifactLock } from "../../shared/types";
import { MessageText } from "../chat/message-text";
import { PRESENCE_NAME } from "../data/presence";
import { drawDecision } from "./decision-card";
import { drawPicture } from "./document-files";
import { LockRequestSheets, LockRequestView } from "./lock-request";
import { DecidingContext } from "./use-deciding";

/** The text of a document, its questions to her as cards. `locks`: with its current version, for the changes of locked text that are asked for. */
export const DocumentText = ({ text, chatId, locks }: { text: string; chatId: string; locks?: readonly ArtifactLock[] }): JSX.Element => {
  const { of } = useContext(DecidingContext) ?? {};
  const requests = useMemo(() => lockRequests(text, locks, PRESENCE_NAME), [text, locks]);
  // Once she has answered, the text itself is back in its place.
  const inPlace = JSON.stringify(requests.flatMap(({ card, place }) => {
    const { made, isApplying } = of?.(card) ?? {};
    return place && (!made || isApplying) ? [place] : [];
  }));
  const notes = useMemo((): MarkdownNotes => {
    const places = JSON.parse(inPlace) as InPlace[];
    return {
      marks: [], boxes: [], removed: [],
      under: requests.filter(({ card: { id } }) => !places.some((place) => place.id === id)).map(({ card: { id, lock }, place }) => ({ id, at: place?.to ?? lock.passage.to })),
      parts: places.length ? cutBlocks(documentText(text).blocks, places) : undefined,
      drawUnder: (under) => requests.filter(({ card: { id } }) => id === under).map((request) => <LockRequestView key={request.card.id} request={request} chatId={chatId} />),
      drawIn: () => null
    };
  }, [text, chatId, requests, inPlace]);
  return (
    <>
      <div className="text-reading"><MessageText asWritten text={text} chatId={chatId} card={drawDecision} picture={drawPicture} notes={notes} /></div>
      {locks && <LockRequestSheets requests={requests} chatId={chatId} />}
    </>
  );
};
