import { commentedPicture } from "../../../shared/chatComments";
import type { ChatComment } from "../../../shared/types";
import { useLocale } from "../../lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { CommentPicture } from "./comment-picture";
import { commentWords, placeName } from "./comment-words";

/** A message of the User's that carries comments: each with its place over it, a picture it is on by itself. */
export const SentComments = ({ conversationId, comments }: { conversationId: string; comments: readonly ChatComment[] }): JSX.Element => {
  useLocale();
  return (
    <div className="sent-comments" data-testid="sent-comments">
      {comments.map((comment) => {
        const { id, place } = comment;
        const picture = commentedPicture(place);
        const over = !picture ? placeName(place) : place.kind === "artifact" ? place.name : undefined;
        return (
          <div key={id}>
            {over && <small>{over}</small>}
            {picture && <CommentPicture conversationId={conversationId} picture={picture} size="message" />}
            <MarkdownText content={commentWords(comment)} />
          </div>
        );
      })}
    </div>
  );
};
