import { useRef } from "react";

import { CommentBox } from "./comment-box";
import { CommentCard } from "./comment-card";
import { useDrawnPlace } from "./drawn-places";
import { isOpenedHere } from "./use-comment-drafts";
import type { PlacedComment, PlacedComments } from "./use-placed-comments";

interface CommentItemProps {
  item: PlacedComment;
  comments: Omit<PlacedComments, "items" | "open">;
  /** Its box takes no focus as it is drawn. */
  quiet?: boolean;
  /** In an editor, which draws only what is in view: scrolls to its lines (drawn-places.ts). */
  reveal?: () => boolean;
}

/** A comment as it stands under its place: the box it is written in, or its card. */
export const CommentItem = ({ item, comments, quiet, reveal }: CommentItemProps): JSX.Element => {
  const { draft, comment } = item;
  const place = useRef<HTMLDivElement>(null);
  useDrawnPlace(item.id, { find: () => place.current?.firstElementChild, reveal });
  return (
    <div ref={place}>
      {draft ? <CommentBox draft={draft} defaultTo={comments.defaultTo} quiet={quiet || !isOpenedHere(draft.id)} onChange={(next) => comments.change(draft.id, next)} onClose={() => comments.close(draft.id)} />
        : comment && <CommentCard comment={comment} sent={item.sent} onEdit={() => comments.edit(comment)} />}
    </div>
  );
};
