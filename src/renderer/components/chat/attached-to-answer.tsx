import type { Attached } from "../../../shared/types";
import { ChatFileAttachmentStrip } from "./chat-file-attachments";
import { ChatImageAttachmentStrip } from "./chat-image-attachments";

interface AttachedToAnswerProps {
  attached: Attached | undefined;
  /** The chat that keeps them. */
  conversationId?: string;
}

/** What the User attached to an answer of hers, as under a message. */
export const AttachedToAnswer = ({ attached: { imageAttachments, fileAttachments } = {}, conversationId }: AttachedToAnswerProps): JSX.Element | null => (
  conversationId === undefined ? null : (
    <>
      {imageAttachments && <ChatImageAttachmentStrip conversationId={conversationId} attachments={imageAttachments} />}
      {fileAttachments && <ChatFileAttachmentStrip conversationId={conversationId} attachments={fileAttachments} />}
    </>
  )
);
