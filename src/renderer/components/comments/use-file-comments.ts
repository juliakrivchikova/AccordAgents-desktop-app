import { useCallback, useContext, useEffect, useMemo, useState } from "react";

import { fileCommentPlace } from "../../../shared/chatComments";
import type { ChatComment, CommentedLine, CommentPlace } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { useCommentDrafts, type CommentDraft } from "./use-comment-drafts";

/** A reply whose change is on screen, and the member who wrote it. */
export interface CommentedChange {
  messageId: string;
  author?: string;
}

/** The file on screen, or a reply's change to it. */
export interface CommentedFile {
  path: string;
  displayPath: string;
  change?: CommentedChange;
}

/** A comment of this file under its lines: being written, waiting, or sent. */
export interface FileComment {
  id: string;
  place: CommentPlace;
  draft?: CommentDraft;
  comment?: ChatComment;
  sent: boolean;
}

export interface FileComments {
  items: readonly FileComment[];
  /** A comment on these lines, to be written. */
  start: (lines: readonly CommentedLine[]) => void;
  edit: (comment: ChatComment) => void;
  change: ReturnType<typeof useCommentDrafts>["change"];
  close: (id: string) => void;
  /** The member a new comment on this file is for by itself. */
  defaultTo?: string;
}

/** The comments of one file, and the way to write one; none where there is no
 *  chat to send them to. */
export function useFileComments(file: CommentedFile | undefined): FileComments | undefined {
  const chat = useContext(ChatCommentsContext);
  const { drafts, open, change, close } = useCommentDrafts(chat?.conversationId);
  const { path, displayPath } = file ?? {};
  const changeOf = file?.change?.messageId;
  const conversationId = chat?.conversationId;

  // A change's comments are for its reply's author. Who changed the file last
  // is asked as it opens, so a box names its member from the start, and again
  // as comments come and go: another member may have changed it since.
  const [asked, setAsked] = useState<{ of: string; to?: string }>();
  const count = chat ? chat.waiting.length + chat.sent.length : 0;
  useEffect(() => {
    if (conversationId === undefined || path === undefined || changeOf !== undefined) return undefined;
    let current = true;
    void window.consensus.chatComments({ conversationId, action: "recipient", path })
      .then(({ to }) => { if (current) setAsked({ of: path, to }); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [conversationId, path, changeOf, count]);
  const defaultTo = changeOf !== undefined ? file?.change?.author : asked?.of === path ? asked?.to : undefined;

  const waiting = chat?.waiting;
  const sent = chat?.sent;
  const items = useMemo((): readonly FileComment[] => {
    const here = drafts.filter((draft) => draft.place.path === path && draft.editing !== "batch");
    const written = new Set(here.map(({ id }) => id));
    const shown = (comment: ChatComment): boolean => comment.place.path === path && !written.has(comment.id);
    return [
      ...here.map((draft): FileComment => ({ id: draft.id, place: draft.place, draft, sent: false })),
      ...(waiting ?? []).filter(shown).map((comment): FileComment => ({ id: comment.id, place: comment.place, comment, sent: false })),
      ...(sent ?? []).filter(shown).map((comment): FileComment => ({ id: comment.id, place: comment.place, comment, sent: true }))
    ].sort((left, right) => (left.draft ?? left.comment)!.createdAt.localeCompare((right.draft ?? right.comment)!.createdAt));
  }, [drafts, waiting, sent, path]);

  const start = useCallback((lines: readonly CommentedLine[]) => {
    if (path === undefined || displayPath === undefined || lines.length === 0) return;
    open({ id: crypto.randomUUID(), text: "", createdAt: new Date().toISOString(), place: fileCommentPlace({ path, displayPath, ...(changeOf ? { changeOf } : {}) }, lines) });
  }, [open, path, displayPath, changeOf]);
  const edit = useCallback((comment: ChatComment) => {
    open({ ...comment, editing: "place" });
  }, [open]);

  return useMemo(() => (
    conversationId === undefined || path === undefined ? undefined
      : { items, start, edit, change, close, defaultTo }
  ), [conversationId, path, items, start, edit, change, close, defaultTo]);
}
