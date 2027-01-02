import { useCallback, useContext, useMemo } from "react";

import type { SelectedText } from "@/components/content/markdown-notes";
import { artifactAddressee, normalizeArtifactMember } from "../../../shared/artifacts";
import { locatePassage, passageOf } from "../../../shared/documentText";
import { pictureNamed } from "../../../shared/paperFiles";
import type { ArtifactCommentPlace, CommentPlace, PublishedArtifactReadResult } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { usePlacedComments, type PlacedComments } from "./use-placed-comments";

/** The member the User's words on an artifact go to unless she picks another; none when it is not in the chat. */
export function useArtifactAddressee({ summary }: PublishedArtifactReadResult): string | undefined {
  const addressee = artifactAddressee(summary);
  return useContext(ChatCommentsContext)?.members.find(({ handle }) => normalizeArtifactMember(handle) === addressee)?.id;
}

export interface ArtifactComments extends PlacedComments<ArtifactCommentPlace> {
  /** A comment on this piece of the version's text, or on the picture it is, to be written. `isBefore`: of the earlier one beside it. */
  start: (piece: SelectedText & { isBefore?: boolean }) => void;
  /** One on a picture, by where it is drawn in the text. */
  startOnPicture: (drawn: Element) => void;
}

/** The comments of one artifact, on whichever version they were written, and
 *  the way to write one on the version on screen (`text`, as it reads), or on the earlier one beside it. */
export function useArtifactComments(detail: PublishedArtifactReadResult, text: string, beside?: { version: number; text: string }): ArtifactComments | undefined {
  const { summary: { id, name, headVersion }, version: { version, draft }, files } = detail;
  const to = useArtifactAddressee(detail);
  const here = useCallback((place: CommentPlace): place is ArtifactCommentPlace => place.kind === "artifact" && place.artifactId === id, [id]);
  const comments = usePlacedComments(here, to);
  const open = comments?.open;
  const [versionBefore, textBefore] = [beside?.version, beside?.text];
  const start = useCallback(({ from, to: end, picture: named, isBefore }: SelectedText & { isBefore?: boolean }) => {
    if (isBefore && versionBefore === undefined) return;
    const on = isBefore ? { version: versionBefore! } : { version, ...(draft ? { draft } : {}) };
    const passage = passageOf(isBefore ? textBefore! : text, from, end);
    const picture = named === undefined ? undefined : pictureNamed(files, named);
    // On the newest text, or on words it has too, it goes with them.
    const isOnEarlier = isBefore ? passage !== undefined && !locatePassage(text, passage).found : version !== headVersion;
    if (passage) open?.({ kind: "artifact", artifactId: id, name, ...on, passage, ...(picture ? { picture: { id: picture.id, filename: picture.filename, width: picture.width, height: picture.height } } : {}) }, isOnEarlier);
  }, [open, text, id, name, version, headVersion, draft, files, versionBefore, textBefore]);
  const startOnPicture = useCallback((drawn: Element) => {
    // The words that stand for it in the text (markedPiece).
    const { at, length, picture } = drawn.closest<HTMLElement>("[data-at][data-length]")?.dataset ?? {};
    if (at !== undefined && length !== undefined) start({ from: Number(at), to: Number(at) + Number(length), picture, isBefore: drawn.closest<HTMLElement>("[data-apart]")?.dataset.apart === "before" });
  }, [start]);
  return useMemo(() => comments && { ...comments, start, startOnPicture }, [comments, start, startOnPicture]);
}
