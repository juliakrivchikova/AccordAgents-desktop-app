import { CommentBox } from "./comment-box";
import { CommentCard } from "./comment-card";
import type { FileComment, FileComments } from "./use-file-comments";

/** A file's comment as it stands under its lines: the box it is written in, or its card. */
export const FileCommentItem = ({ item, comments }: { item: FileComment; comments: FileComments }): JSX.Element | null => {
  const { draft, comment } = item;
  if (draft) {
    return <CommentBox draft={draft} defaultTo={comments.defaultTo} onChange={(next) => comments.change(draft.id, next)} onClose={() => comments.close(draft.id)} />;
  }
  return comment ? <CommentCard comment={comment} sent={item.sent} onEdit={() => comments.edit(comment)} /> : null;
};
