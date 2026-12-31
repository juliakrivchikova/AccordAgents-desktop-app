import type { ChatComment } from "../../../shared/types";
import { useLocale } from "../../lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { commentWords, placeName } from "./comment-words";

/** A message of the User's that carries comments: each with its place over it. */
export const SentComments = ({ comments }: { comments: readonly ChatComment[] }): JSX.Element => {
  useLocale();
  return (
    <div className="sent-comments" data-testid="sent-comments">
      {comments.map((comment) => (
        <div key={comment.id}>
          <small>{placeName(comment.place)}</small>
          <MarkdownText content={commentWords(comment)} />
        </div>
      ))}
    </div>
  );
};
