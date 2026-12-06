import { useContext, useEffect, useRef, useState } from "react";
import { CaretRightIcon, ImageIcon } from "@phosphor-icons/react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatFileExtensionLabel } from "../../../shared/chatAttachments";
import { filePreviewKindForPath } from "../../../shared/filePreview";
import type { RepoFileOpenAction } from "../../../shared/types";
import { FileOpenMenu } from "../files/file-open-menu";
import { AttachmentPanelContext, type ChatAttachmentOpenItem } from "../files/file-panel-context";
import { ChatAttachmentIcon } from "./chat-attachment-icon";
import { formatBytes } from "./chat-format";
import type { ChatSideFileItem } from "./use-chat-side-files";

const sideFileDetail = (item: ChatSideFileItem): string => {
  if (item.kind === "image") {
    return item.width !== undefined && item.height !== undefined
      ? `${item.width}x${item.height}, ${formatBytes(item.sizeBytes)}`
      : formatBytes(item.sizeBytes);
  }
  return `${formatFileExtensionLabel(item.filename, item.mimeType)}, ${formatBytes(item.sizeBytes)}`;
};

const toAttachmentOpenItem = (item: ChatSideFileItem): ChatAttachmentOpenItem => ({
  attachmentId: item.id,
  kind: item.kind,
  filename: item.filename,
  description: sideFileDetail(item)
});

export interface ChatSideFilesSectionProps {
  conversationId: string;
  items: readonly ChatSideFileItem[];
  listError?: boolean;
  fold: { open: boolean; toggle: () => void };
}

export const ChatSideFilesSection = ({
  conversationId,
  items,
  listError,
  fold
}: ChatSideFilesSectionProps): JSX.Element | null => {
  const { defaultFileOpenAction, requestOpenAttachment } = useContext(AttachmentPanelContext);
  const [busyKey, setBusyKey] = useState<string | undefined>();
  const mountedRef = useRef(true);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (items.length === 0 && !listError) {
    return null;
  }

  const openItem = async (item: ChatSideFileItem, explicitAction?: RepoFileOpenAction): Promise<void> => {
    if (!requestOpenAttachment) return;
    const key = `${explicitAction ?? "default"}:${item.id}`;
    if (busyKey === key) return;
    const targetConversationId = conversationId;
    setBusyKey(key);
    try {
      await requestOpenAttachment(toAttachmentOpenItem(item), explicitAction);
    } finally {
      if (mountedRef.current && conversationIdRef.current === targetConversationId) {
        setBusyKey((current) => (current === key ? undefined : current));
      }
    }
  };

  return (
    <div className="chat-side-section" data-testid="chat-side-files">
      <div className="chat-tasks-head">
        <button
          type="button"
          className="chat-tasks-fold"
          aria-expanded={fold.open}
          onClick={fold.toggle}
          data-testid="chat-files-fold"
        >
          <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden />
          <span>Files</span>
          {!listError && items.length > 0 && <span className="chat-side-fold-count">{items.length}</span>}
        </button>
      </div>
      {fold.open && (
        <>
          {items.length > 0 && (
            <ul className="chat-side-list">
              {items.map((item) => {
                const detail = sideFileDetail(item);
                const canPreviewInPanel = item.kind === "image" || filePreviewKindForPath(item.filename) !== "unsupported";
                return (
                  <li
                    key={item.id}
                    className="chat-side-file-row"
                    data-testid="chat-side-file-row"
                    data-attachment-id={item.id}
                    data-attachment-kind={item.kind}
                  >
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="chat-side-file-main"
                          disabled={busyKey === `default:${item.id}`}
                          onClick={() => void openItem(item)}
                          aria-label={`Open ${item.filename}`}
                        >
                          <span className="chat-side-file-icon" aria-hidden>
                            {item.kind === "image" ? (
                              <ImageIcon size={15} />
                            ) : (
                              <ChatAttachmentIcon filename={item.filename} mimeType={item.mimeType} size={15} />
                            )}
                          </span>
                          <span className="chat-side-row-body">
                            <span className="chat-side-row-title">{item.filename}</span>
                            <span className="chat-side-row-meta">{detail}</span>
                          </span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="left">{item.filename}</TooltipContent>
                    </Tooltip>
                    <div className="chat-side-file-actions">
                      <FileOpenMenu
                        size="xs"
                        label={`Open ${item.filename} in…`}
                        includePanel={defaultFileOpenAction !== "panel" && canPreviewInPanel}
                        testId="chat-side-file-open-in"
                        onSelect={(action) => void openItem(item, action)}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {listError && (
            <p className="chat-side-empty" role="status" data-testid="chat-side-files-error">
              Could not load all attachments
            </p>
          )}
        </>
      )}
    </div>
  );
};
