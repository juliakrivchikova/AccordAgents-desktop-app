import { useContext, useEffect, useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatFileExtensionLabel } from "../../../shared/chatAttachments";
import type { ChatFileAttachment } from "../../../shared/types";
import { AttachmentPanelContext, FilePanelOriginContext } from "../files/file-panel-context";
import { ChatAttachmentIcon } from "./chat-attachment-icon";
import { formatBytes } from "./chat-format";

interface ChatFileAttachmentStripProps {
  conversationId: string;
  attachments: ChatFileAttachment[];
}

export const ChatFileAttachmentStrip = ({ conversationId, attachments }: ChatFileAttachmentStripProps): JSX.Element => {
  const [openingId, setOpeningId] = useState<string | undefined>();
  const [errorById, setErrorById] = useState<Record<string, string>>({});
  const { beginFileAttachmentOpen, openFileAttachment } = useContext(AttachmentPanelContext);
  const { threadRootId } = useContext(FilePanelOriginContext);
  const mountedRef = useRef(true);
  const activeConversationIdRef = useRef(conversationId);
  activeConversationIdRef.current = conversationId;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const openAttachment = async (attachment: ChatFileAttachment): Promise<void> => {
    if (openingId === attachment.id) return;
    const targetConversationId = conversationId;
    const requestToken = beginFileAttachmentOpen?.();
    setOpeningId(attachment.id);
    setErrorById((current) => {
      if (!current[attachment.id]) return current;
      const next = { ...current };
      delete next[attachment.id];
      return next;
    });
    try {
      const resolved = await window.consensus.resolveChatAttachmentPath({
        conversationId: targetConversationId,
        attachmentId: attachment.id
      });
      if (!mountedRef.current || activeConversationIdRef.current !== targetConversationId) return;
      if (openFileAttachment) {
        openFileAttachment({
          path: resolved.localPath,
          displayTitle: attachment.filename,
          returnThreadRootId: threadRootId,
          conversationId: targetConversationId,
          requestToken
        });
      } else {
        await window.consensus.openLocalFile({
          conversationId: targetConversationId,
          path: resolved.localPath,
          action: "open"
        });
      }
    } catch (error) {
      if (!mountedRef.current || activeConversationIdRef.current !== targetConversationId) return;
      const message = error instanceof Error ? error.message : String(error);
      setErrorById((current) => ({ ...current, [attachment.id]: message }));
    } finally {
      if (mountedRef.current) {
        setOpeningId((current) => (current === attachment.id ? undefined : current));
      }
    }
  };

  return (
    <div className="chat-file-attachments" aria-label="Attached files">
      {attachments.map((attachment) => {
        const error = errorById[attachment.id];
        const extLabel = formatFileExtensionLabel(attachment.filename, attachment.mimeType);
        const detail = error ? "Unavailable" : `${extLabel}, ${formatBytes(attachment.sizeBytes)}`;
        return (
          <Tooltip key={attachment.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={`chat-file-attachment${error ? " error" : ""}`}
                disabled={openingId === attachment.id}
                onClick={() => void openAttachment(attachment)}
                aria-label={`Open ${attachment.filename}`}
              >
                <span className="chat-file-attachment-icon">
                  <ChatAttachmentIcon filename={attachment.filename} mimeType={attachment.mimeType} size={18} />
                </span>
                <span className="chat-file-attachment-meta">
                  <strong>{attachment.filename}</strong>
                  <small>{detail}</small>
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{error ?? attachment.filename}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};
