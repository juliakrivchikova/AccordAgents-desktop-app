import { commentPlaceName } from "../../../shared/chatComments";
import type { ChatComment } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";

/** A message of the User's that carries comments: each with its place over it. */
export const SentComments = ({ comments }: { comments: readonly ChatComment[] }): JSX.Element => (
  <div className="sent-comments" data-testid="sent-comments">
    {comments.map(({ id, place, text }) => (
      <div key={id}>
        <small>{commentPlaceName(place)}</small>
        <MarkdownText content={text} />
      </div>
    ))}
  </div>
);
