import { useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

import type { ChatImageAttachment, CommentedPicture, ReplyCommentPlace } from "../../../shared/types";
import { COMMENT_ON_PICTURE, TextActionButton } from "../artifacts/text-actions";
import { CommentItem } from "./comment-item";
import { CommentablePicture } from "./commentable-picture";
import { CommentedReplyContext, useReplyComments } from "./use-reply-comments";

/** Comments on the pictures a message shows together: how each is framed, and
 *  what stands under them all. Outside a reply that takes comments the
 *  pictures are as they are. */
export function useReplyPictures(pictures: readonly ChatImageAttachment[]): { framed: (picture: CommentedPicture, drawn: JSX.Element) => JSX.Element; under: ReactNode } {
  const ids = pictures.map(({ id }) => id).join(" ");
  const comments = useReplyComments(useContext(CommentedReplyContext),
    useCallback((place: ReplyCommentPlace) => place.picture !== undefined && ids.split(" ").includes(place.picture.id), [ids]));
  const box = useRef<HTMLDivElement>(null);
  const writing = comments?.writing;
  useLayoutEffect(() => { if (writing) box.current?.scrollIntoView?.({ block: "nearest" }); }, [writing]);
  if (!comments) return { framed: (_, drawn) => drawn, under: null };
  return {
    framed: ({ id, filename, width, height }, drawn) => (
      <CommentablePicture
        key={id}
        isCommented={comments.items.some(({ place }) => place.picture?.id === id)}
        actions={<TextActionButton action={COMMENT_ON_PICTURE} onPress={() => comments.start({
          picture: { id, filename, width, height }, passage: { from: 0, to: filename.length, quote: filename, before: "", after: "" }
        })} />}
      >
        {drawn}
      </CommentablePicture>
    ),
    under: comments.items.map((item) => (
      <div key={item.id} ref={item.id === writing ? box : undefined} className="comment-slot">
        {pictures.length > 1 && <small>{item.place.picture?.filename}</small>}
        <CommentItem item={item} comments={comments} quiet={!comments.wasOpened()} />
      </div>
    ))
  };
}
