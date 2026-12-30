import { useCallback, useContext, useEffect, useMemo, useState } from "react";

import { fileCommentPlace } from "../../../shared/chatComments";
import type { CommentedLine, CommentPlace, FileCommentPlace } from "../../../shared/types";
import { ChatCommentsContext } from "./chat-comments-context";
import { usePlacedComments, type PlacedComment, type PlacedComments } from "./use-placed-comments";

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

export type FileComment = PlacedComment<FileCommentPlace>;

export interface FileComments extends PlacedComments<FileCommentPlace> {
  /** A comment on these lines, to be written. */
  start: (lines: readonly CommentedLine[]) => void;
}

/** The comments of one file, and the way to write one; none where there is no
 *  chat to send them to. */
export function useFileComments(file: CommentedFile | undefined): FileComments | undefined {
  const chat = useContext(ChatCommentsContext);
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

  const here = useMemo(() => (path === undefined ? undefined : (place: CommentPlace): place is FileCommentPlace => place.kind === "file" && place.path === path), [path]);
  const comments = usePlacedComments(here, defaultTo);
  const open = comments?.open;
  const start = useCallback((lines: readonly CommentedLine[]) => {
    if (path === undefined || displayPath === undefined || lines.length === 0) return;
    open?.(fileCommentPlace({ path, displayPath, ...(changeOf ? { changeOf } : {}) }, lines));
  }, [open, path, displayPath, changeOf]);
  return useMemo(() => comments && { ...comments, start }, [comments, start]);
}
