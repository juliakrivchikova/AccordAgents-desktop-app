import { CommentBox } from "./comment-box";
import { CommentCard } from "./comment-card";
import type { PlacedComment, PlacedComments } from "./use-placed-comments";

/** A comment as it stands under its place: the box it is written in, or its card. */
export const CommentItem = ({ item, comments }: { item: PlacedComment; comments: Omit<PlacedComments, "items" | "open"> }): JSX.Element | null => {
  const { draft, comment } = item;
  if (draft) {
    return <CommentBox draft={draft} defaultTo={comments.defaultTo} onChange={(next) => comments.change(draft.id, next)} onClose={() => comments.close(draft.id)} />;
  }
  return comment ? <CommentCard comment={comment} sent={item.sent} onEdit={() => comments.edit(comment)} /> : null;
};
