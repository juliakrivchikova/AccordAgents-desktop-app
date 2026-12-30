import { useContext, useEffect, useRef, useState } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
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
  useLocale();
  const [openingId, setOpeningId] = useState<string | undefined>();
  const { requestOpenAttachment } = useContext(AttachmentPanelContext);
  const { threadRootId } = useContext(FilePanelOriginContext);
  const mountedRef = useRef(true);
  const activeConversationIdRef = useRef(conversationId);
  activeConversationIdRef.current = conversationId;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const openAttachment = async (attachment: ChatFileAttachment): Promise<void> => {
    if (!requestOpenAttachment || openingId === attachment.id) return;
    const targetConversationId = conversationId;
    setOpeningId(attachment.id);
    try {
      await requestOpenAttachment({
        attachmentId: attachment.id,
        kind: "file",
        filename: attachment.filename,
        returnThreadRootId: threadRootId
      });
    } finally {
      if (mountedRef.current && activeConversationIdRef.current === targetConversationId) {
        setOpeningId((current) => (current === attachment.id ? undefined : current));
      }
    }
  };

  return (
    <div className="chat-file-attachments" aria-label={t("Attached files")}>
      {attachments.map((attachment) => {
        const extLabel = formatFileExtensionLabel(attachment.filename, attachment.mimeType);
        const detail = `${extLabel}, ${formatBytes(attachment.sizeBytes)}`;
        return (
          <Tooltip key={attachment.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="chat-file-attachment"
                disabled={openingId === attachment.id}
                onClick={() => void openAttachment(attachment)}
                aria-label={t("Open {filename}", { filename: attachment.filename })}
              >
                <span className="chat-file-attachment-icon">
                  <ChatAttachmentIcon filename={attachment.filename} mimeType={attachment.mimeType} size={16} />
                </span>
                <span className="chat-file-attachment-meta">
                  <strong>{attachment.filename}</strong>
                  <small>{detail}</small>
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{attachment.filename}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};
