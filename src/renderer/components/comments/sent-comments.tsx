import { commentedPicture } from "../../../shared/chatComments";
import type { ChatComment } from "../../../shared/types";
import { useLocale } from "../../lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { CommentImages, CommentPicture } from "./comment-picture";
import { commentWords, placeName } from "./comment-words";

/** A message of the User's that carries comments: each with its place over it, a picture it is on by itself, and the ones she attached to it under it. */
export const SentComments = ({ conversationId, comments }: { conversationId: string; comments: readonly ChatComment[] }): JSX.Element => {
  useLocale();
  return (
    <div className="sent-comments" data-testid="sent-comments">
      {comments.map((comment) => {
        const { id, place } = comment;
        const picture = commentedPicture(place);
        const words = commentWords(comment);
        const over = !picture ? placeName(place) : place.kind === "artifact" ? place.name : undefined;
        return (
          <div key={id}>
            {over && <small>{over}</small>}
            {picture && <CommentPicture conversationId={conversationId} picture={picture} size="message" />}
            {words && <MarkdownText content={words} />}
            <CommentImages conversationId={conversationId} images={comment.images} size="message" />
          </div>
        );
      })}
    </div>
  );
};
