import { useContext } from "react";

import { batchKey } from "../../../shared/chatComments";
import type { ArtifactSummary } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { PaperBatch } from "./waiting-rows";
import { hasUnsent, waitingRows } from "./waiting-rows-model";

/** At the bottom of an open paper, in its window and in the panel: what of hers on it waits to be sent, while there is something. */
export const PaperSendBar = ({ artifactId, summary }: { artifactId: string; summary: ArtifactSummary | undefined }): JSX.Element | null => {
  const chat = useContext(ChatCommentsContext);
  if (!chat) return null;
  const own = chat.waiting.filter(({ place }) => batchKey(place) === artifactId);
  const row = own.length ? waitingRows([], own, chat.sent, summary && new Map([[artifactId, summary]]), chat.underway).find(({ key }) => key === artifactId) : undefined;
  return row && hasUnsent(row) ? <PaperBatch row={row} /> : null;
};
