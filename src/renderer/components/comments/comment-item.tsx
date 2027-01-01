import { CommentBox } from "./comment-box";
import { CommentCard } from "./comment-card";
import type { PlacedComment, PlacedComments } from "./use-placed-comments";

interface CommentItemProps {
  item: PlacedComment;
  comments: Omit<PlacedComments, "items" | "open">;
  /** Its box takes no focus as it is drawn. */
  quiet?: boolean;
}

/** A comment as it stands under its place: the box it is written in, or its card. */
export const CommentItem = ({ item, comments, quiet }: CommentItemProps): JSX.Element | null => {
  const { draft, comment } = item;
  if (draft) {
    return <CommentBox draft={draft} defaultTo={comments.defaultTo} quiet={quiet} onChange={(next) => comments.change(draft.id, next)} onClose={() => comments.close(draft.id)} />;
  }
  return comment ? <CommentCard comment={comment} sent={item.sent} onEdit={() => comments.edit(comment)} /> : null;
};
