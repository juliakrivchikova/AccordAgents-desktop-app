import { useCallback } from "react";

import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import type { ChatComment } from "../../../shared/types";

/** A comment being written: a new one, or (`editing`) the new text of one
 *  that waits in the batch, under the same id. */
export interface CommentDraft extends Omit<ChatComment, "to"> {
  /** The member the User picked; none, the one the comment is for by itself. */
  to?: string;
  /** Where its box is: under the lines, or in the batch above the composer. */
  editing?: "place" | "batch";
}

/** What a draft becomes once it is added or sent. An option put in other words is an answer of her own. */
export function draftedComment({ id, text, createdAt, place }: CommentDraft, to: string): ChatComment {
  const words = text.trim();
  if (place.kind !== "decision" || !place.option || place.option.label === words) return { id, to, text: words, createdAt, place };
  const { option: _, ...question } = place;
  return { id, to, text: words, createdAt, place: question };
}

const NONE: readonly CommentDraft[] = [];

/** The comments being written in a chat, kept as every unsent draft is:
 *  another file, another chat or a restart leaves them where they were. */
export function useCommentDrafts(conversationId: string | undefined) {
  const [drafts, setDrafts] = useStoredDraft<readonly CommentDraft[]>(
    conversationId === undefined ? undefined : draftKey("comments", `files:${conversationId}`), NONE, isEmptyDraftList
  );
  /** Opens a box; a new one nobody has written in closes, as it holds nothing. */
  const open = useCallback((draft: CommentDraft) => {
    setDrafts((current) => [...current.filter((item) => item.id !== draft.id && (item.editing || item.text.trim())), draft]);
  }, [setDrafts]);
  const change = useCallback((id: string, next: Pick<CommentDraft, "text"> | Pick<CommentDraft, "to">) => {
    setDrafts((current) => current.map((item) => (item.id === id ? { ...item, ...next } : item)));
  }, [setDrafts]);
  const close = useCallback((id: string) => {
    setDrafts((current) => current.filter((item) => item.id !== id));
  }, [setDrafts]);
  return { drafts, open, change, close };
}
