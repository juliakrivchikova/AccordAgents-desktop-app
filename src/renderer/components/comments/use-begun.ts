import { useCallback, useSyncExternalStore } from "react";

import { isEdited } from "../../../shared/wordsEdit";
import { subscribeKey } from "../../app/composer-draft-listeners";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import type { WordsDraft } from "../artifacts/use-words-edit";
import { useSpokenNames } from "../chat/speaking-field";
import { asideId, draftPictures, picturesKey, useCommentDrafts, type CommentDraft } from "./use-comment-drafts";

const NONE: readonly WordsDraft[] = [];

/** What of hers on a paper is only begun, in any window. */
export interface Begun {
  /** She is writing them, one that waits and is changed too. */
  comments: readonly CommentDraft[];
  /** Answers in her own words, and options that are not in the batch yet. */
  answers: readonly CommentDraft[];
  /** She is changing words of it in their place. */
  isReworded: boolean;
}

/** `content`: the text it is begun on; words opened in it and left as they are, are nothing. */
export function useBegun(conversationId: string, artifactId: string, content: string | undefined): Begun {
  const [words] = useStoredDraft(draftKey("words", `files:${conversationId}`), NONE, isEmptyDraftList);
  const { drafts } = useCommentDrafts(conversationId);
  const onPaper = drafts.filter(({ id, place }) => (place.kind === "artifact" || (place.kind === "decision" && id !== asideId(place))) && place.artifactId === artifactId);
  const ids = onPaper.map(({ id }) => id).join("\n");
  const subscribe = useCallback((listener: () => void) => {
    const stops = ids.split("\n").map((id) => subscribeKey(picturesKey(conversationId, id), listener));
    return () => stops.forEach((stop) => stop());
  }, [conversationId, ids]);
  // A picture is a comment without words too, and words she is saying are not there yet.
  const shown = useSyncExternalStore(subscribe, () => ids.split("\n").filter((id) => draftPictures(conversationId, id).length > 0).join("\n")).split("\n");
  const spoken = useSpokenNames();
  const begun = onPaper.filter(({ id, text }) => text.trim() !== "" || shown.includes(id) || spoken.includes(id));
  return {
    comments: begun.filter(({ place }) => place.kind === "artifact"),
    answers: begun.filter(({ place }) => place.kind === "decision"),
    isReworded: words.some((edit) => edit.artifactId === artifactId && (content === undefined || isEdited(content, edit)))
  };
}
