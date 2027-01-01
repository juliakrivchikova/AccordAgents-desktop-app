import { useCallback, useContext, useMemo } from "react";

import { artifactAddressee, normalizeArtifactMember } from "../../../shared/artifacts";
import { passageOf } from "../../../shared/documentText";
import type { ArtifactCommentPlace, CommentedPicture, CommentPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { usePlacedComments, type PlacedComments } from "./use-placed-comments";

/** The member the User's words on an artifact go to unless she picks another; none when it is not in the chat. */
export function useArtifactAddressee({ summary }: PublishedArtifactReadResult): string | undefined {
  const addressee = artifactAddressee(summary);
  return useContext(ChatCommentsContext)?.members.find(({ handle }) => normalizeArtifactMember(handle) === addressee)?.id;
}

export interface ArtifactComments extends PlacedComments<ArtifactCommentPlace> {
  /** A comment on this piece of the version's text, to be written. */
  start: (piece: { from: number; to: number }) => void;
  /** One on a picture, by where it is drawn in the text. */
  startOnPicture: (picture: CommentedPicture, drawn: Element) => void;
}

/** The comments of one artifact, on whichever version they were written, and
 *  the way to write one on the version on screen (`text`, as it reads). */
export function useArtifactComments(detail: PublishedArtifactReadResult, text: string): ArtifactComments | undefined {
  const { summary: { id, name }, version: { version } } = detail;
  const to = useArtifactAddressee(detail);
  const here = useCallback((place: CommentPlace): place is ArtifactCommentPlace => place.kind === "artifact" && place.artifactId === id, [id]);
  const comments = usePlacedComments(here, to);
  const open = comments?.open;
  const start = useCallback(({ from, to: end }: { from: number; to: number }, picture?: CommentedPicture) => {
    const passage = passageOf(text, from, end);
    if (passage) open?.({ kind: "artifact", artifactId: id, name, version, passage, ...(picture ? { picture } : {}) });
  }, [open, text, id, name, version]);
  const startOnPicture = useCallback((picture: CommentedPicture, drawn: Element) => {
    // The words that stand for it in the text (markedPiece).
    const { at, length } = drawn.closest<HTMLElement>("[data-at][data-length]")?.dataset ?? {};
    if (at !== undefined && length !== undefined) start({ from: Number(at), to: Number(at) + Number(length) }, picture);
  }, [start]);
  return useMemo(() => comments && { ...comments, start, startOnPicture }, [comments, start, startOnPicture]);
}
