import { useCallback, useContext, useMemo } from "react";

import type { ChatComment, CommentPlace } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { useCommentDrafts, type CommentDraft } from "./use-comment-drafts";

/** A comment under its place on screen: being written, waiting, or sent. */
export interface PlacedComment<P extends CommentPlace = CommentPlace> {
  id: string;
  place: P;
  draft?: CommentDraft;
  comment?: ChatComment;
  sent: boolean;
}

/** The comments of what is on screen (a file, an artifact), and what can be done with them. */
export interface PlacedComments<P extends CommentPlace = CommentPlace> {
  items: readonly PlacedComment<P>[];
  /** A comment on this place, to be written. */
  /** `isOnEarlier`: on a text of it that is not the newest. */
  open: (place: P, isOnEarlier?: boolean) => void;
  edit: (comment: ChatComment) => void;
  change: ReturnType<typeof useCommentDrafts>["change"];
  close: (id: string) => void;
  /** The member a new comment here is for by itself. */
  defaultTo?: string;
}

/** The chat's comments on the places that are `here` (the same function
 *  between renders), oldest first; none where there is no chat to send to. */
export function usePlacedComments<P extends CommentPlace>(here: ((place: CommentPlace) => place is P) | undefined, defaultTo: string | undefined): PlacedComments<P> | undefined {
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  const waiting = chat?.waiting;
  const sent = chat?.sent;
  const items = useMemo((): readonly PlacedComment<P>[] => {
    if (!here) return [];
    const placed = <T extends { place: CommentPlace }>(all: readonly T[], shown: (item: T, place: P) => PlacedComment<P> | undefined): PlacedComment<P>[] =>
      all.flatMap((item) => (here(item.place) ? shown(item, item.place) ?? [] : []));
    const written = placed(drafts, (draft, place) => (draft.editing === "batch" ? undefined : { id: draft.id, place, draft, sent: false }));
    const ids = new Set(written.map(({ id }) => id));
    const card = (isSent: boolean) => (comment: ChatComment, place: P): PlacedComment<P> | undefined => (ids.has(comment.id) ? undefined : { id: comment.id, place, comment, sent: isSent });
    return [...written, ...placed(waiting ?? [], card(false)), ...placed(sent ?? [], card(true))]
      .sort((left, right) => (left.draft ?? left.comment)!.createdAt.localeCompare((right.draft ?? right.comment)!.createdAt));
  }, [drafts, waiting, sent, here]);

  const open = useCallback((place: P, isOnEarlier = false) => {
    openDraft({ id: crypto.randomUUID(), text: "", createdAt: new Date().toISOString(), place, ...(isOnEarlier ? { isOnEarlier } : {}) });
  }, [openDraft]);
  const edit = useCallback((comment: ChatComment) => {
    openDraft({ ...comment, editing: "place" });
  }, [openDraft]);

  const available = chat !== undefined && here !== undefined;
  return useMemo(() => (available ? { items, open, edit, change, close, defaultTo } : undefined), [available, items, open, edit, change, close, defaultTo]);
}
