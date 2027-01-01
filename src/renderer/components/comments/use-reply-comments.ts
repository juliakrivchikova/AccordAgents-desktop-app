import { createContext, useMemo, useRef } from "react";

import type { ChatComment, CommentedReply, CommentPlace, ReplyCommentPlace } from "../../../shared/types";
import { usePlacedComments, type PlacedComments } from "./use-placed-comments";

/** The reply whose texts and pictures are drawn here; absent, nothing in it takes a comment (CommentableReply). */
export const CommentedReplyContext = createContext<CommentedReply | undefined>(undefined);

export interface ReplyComments extends PlacedComments<ReplyCommentPlace> {
  /** A comment on this piece of the reply, or a picture in it, to be written. */
  start: (piece: Pick<ReplyCommentPlace, "part" | "passage" | "picture">) => void;
  /** Whether the User opened a box here: one drawn again as the chat is
   *  scrolled back to it takes neither the focus nor the scroll. */
  wasOpened: () => boolean;
  /** The box she has just opened here: brought into view, as it may be under the last lines on screen. */
  writing?: string;
}

/** The comments on the places of a reply that are `isHere` (the same function between renders). */
export function useReplyComments(reply: CommentedReply | undefined, isHere: (place: ReplyCommentPlace) => boolean): ReplyComments | undefined {
  const here = useMemo(() => reply && ((place: CommentPlace): place is ReplyCommentPlace =>
    place.kind === "reply" && place.messageId === reply.messageId && isHere(place)), [reply, isHere]);
  const comments = usePlacedComments(here, reply?.author.id);
  const opened = useRef(false);
  return useMemo(() => comments && reply && {
    ...comments,
    edit: (comment: ChatComment) => {
      opened.current = true;
      comments.edit(comment);
    },
    start: (piece) => {
      opened.current = true;
      comments.open({ kind: "reply", ...reply, ...piece });
    },
    wasOpened: () => opened.current,
    writing: opened.current ? comments.items.find(({ draft }) => draft && !draft.text)?.id : undefined
  }, [comments, reply]);
}
