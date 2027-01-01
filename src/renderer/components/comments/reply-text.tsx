import { memo, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";

import { drawnText, NotedMarkdown } from "@/components/content/noted-markdown";
import type { MarkdownMark } from "@/components/content/markdown-notes";
import { locateInStretch, locatePassage, passageOf } from "../../../shared/documentText";
import type { ChatMessage, CommentedReply, Passage, ReplyCommentPlace } from "../../../shared/types";
import { TEXT_ACTIONS, TextActionButton } from "../artifacts/text-actions";
import { TextSelectionMenu, useTextSelection } from "../artifacts/text-selection-menu";
import { MarkdownText, useMarkdownParts } from "../content/markdown-text";
import { ChatCommentsContext } from "./chat-comments-context";
import { CommentItem } from "./comment-item";
import { useUnderText } from "./under-text";
import { CommentedReplyContext, useReplyComments } from "./use-reply-comments";

/** Around a message: the texts and the pictures of a member's reply can be
 *  commented on once it is written, in a chat the User writes to. */
export const CommentableReply = ({ message, handle, children }: { message: ChatMessage; handle?: string; children: ReactNode }): JSX.Element => {
  const hasChat = useContext(ChatCommentsContext) !== undefined;
  const { id: messageId, participantId } = message;
  const isWritten = message.role === "participant" && message.status !== "pending";
  const reply = useMemo(() => (hasChat && isWritten && participantId && handle ? { messageId, author: { id: participantId, handle } } : undefined),
    [hasChat, isWritten, messageId, participantId, handle]);
  return <CommentedReplyContext.Provider value={reply}>{children}</CommentedReplyContext.Provider>;
};

interface ReplyTextProps {
  content: string;
  /** Which of the reply's texts it is (ReplyCommentPlace.part); none, its final one. */
  part?: string;
  /** Only a stretch of that text: it shows the comments whose words are in it. */
  isStretch?: boolean;
  visualizationMessageId?: string;
}

/** A text of a reply as the chat shows it; where the reply takes comments,
 *  with those on it under the words they are about, as in a paper. */
export const ReplyText = memo((props: ReplyTextProps): JSX.Element => {
  const reply = useContext(CommentedReplyContext);
  return reply ? <CommentedText {...props} reply={reply} /> : <MarkdownText content={props.content} visualizationMessageId={props.visualizationMessageId} />;
});
ReplyText.displayName = "ReplyText";

const drawNothing = (): null => null;

const CommentedText = ({ reply, content, part, isStretch, visualizationMessageId }: ReplyTextProps & { reply: CommentedReply }): JSX.Element => {
  const parts = useMarkdownParts(undefined, visualizationMessageId);
  const read = useMemo(() => drawnText(content, parts), [content, parts]);
  const { text } = read;
  const locate = useCallback((passage: Passage) => (isStretch ? locateInStretch : locatePassage)(text, passage), [isStretch, text]);
  const comments = useReplyComments(reply, useCallback((place: ReplyCommentPlace) =>
    !place.picture && place.part === part && locate(place.passage) !== undefined, [part, locate]));
  const area = useRef<HTMLDivElement>(null);
  const { selection, clear } = useTextSelection(area, comments ? text : undefined);

  const placed = (comments?.items ?? []).flatMap((item) => {
    const at = locate(item.place.passage);
    return at ? [{ item, ...at }] : [];
  });
  const { drawUnder, hosted } = useUnderText(
    placed.map(({ item, to }) => ({ id: item.id, at: to, node: comments && <CommentItem item={item} comments={comments} quiet={!comments.wasOpened()} /> })),
    comments?.writing
  );
  const marks = placed.filter(({ found }) => found).map(({ item: { id }, from, to }): MarkdownMark => ({ id, from, to, className: "commented-text" }));
  const start = (): void => {
    const passage = selection && passageOf(text, selection.from, selection.to);
    if (passage) comments?.start({ passage, ...(part === undefined ? {} : { part }) });
    clear();
  };
  return (
    <div ref={area} className="reply-text">
      <NotedMarkdown content={content} parts={parts} read={read}
        notes={{ marks, boxes: [], removed: [], under: placed.map(({ item: { id }, to }) => ({ id, at: to })), drawUnder, drawIn: drawNothing }} />
      {hosted}
      {selection && <TextSelectionMenu selection={selection}><TextActionButton action={TEXT_ACTIONS.comment} onPress={start} /></TextSelectionMenu>}
    </div>
  );
};
