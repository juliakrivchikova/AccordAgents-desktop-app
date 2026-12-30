import { useCallback, useContext, useMemo } from "react";

import { artifactLastAuthor, normalizeArtifactMember } from "../../../shared/artifacts";
import { passageOf } from "../../../shared/documentText";
import type { ArtifactCommentPlace, CommentPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { usePlacedComments, type PlacedComments } from "./use-placed-comments";

/** Whom the User's words on an artifact are for: the member who last wrote a version of it. */
export function useArtifactAuthor({ history, version }: PublishedArtifactReadResult): string | undefined {
  const members = useContext(ChatCommentsContext)?.members;
  const author = useMemo(() => artifactLastAuthor(history ?? [version]), [history, version]);
  return members?.find(({ handle }) => normalizeArtifactMember(handle) === author)?.id;
}

export interface ArtifactComments extends PlacedComments<ArtifactCommentPlace> {
  /** A comment on this piece of the version's text, to be written. */
  start: (piece: { from: number; to: number }) => void;
}

/** The comments of one artifact, on whichever version they were written, and
 *  the way to write one on the version on screen (`text`, as it reads). */
export function useArtifactComments(detail: PublishedArtifactReadResult, text: string): ArtifactComments | undefined {
  const { summary: { id, name }, version: { version } } = detail;
  const to = useArtifactAuthor(detail);
  const here = useCallback((place: CommentPlace): place is ArtifactCommentPlace => place.kind === "artifact" && place.artifactId === id, [id]);
  const comments = usePlacedComments(here, to);
  const open = comments?.open;
  const start = useCallback(({ from, to: end }: { from: number; to: number }) => {
    const passage = passageOf(text, from, end);
    if (passage) open?.({ kind: "artifact", artifactId: id, name, version, passage });
  }, [open, text, id, name, version]);
  return useMemo(() => comments && { ...comments, start }, [comments, start]);
}
