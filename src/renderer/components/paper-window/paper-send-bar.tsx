import { useContext } from "react";

import type { ArtifactSummary } from "../../../shared/types";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { PaperBatch } from "../comments/waiting-rows";
import { hasUnsent, waitingRows } from "../comments/waiting-rows-model";

/** What of hers on this paper waits to be sent, while there is something. */
export const PaperSendBar = ({ artifactId, summary }: { artifactId: string; summary: ArtifactSummary | undefined }): JSX.Element | null => {
  const chat = useContext(ChatCommentsContext);
  if (!chat) return null;
  const own = chat.waiting.filter(({ place }) => "artifactId" in place && place.artifactId === artifactId);
  const row = own.length ? waitingRows([], own, chat.sent, summary && new Map([[artifactId, summary]]), chat.underway).find(({ key }) => key === artifactId) : undefined;
  return row && hasUnsent(row) ? <PaperBatch row={row} paper={artifactId} /> : null;
};
