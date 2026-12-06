import { useContext, useEffect, useRef, useState } from "react";
import { ArrowSquareOutIcon, CaretRightIcon, FolderOpenIcon, ImageIcon } from "@phosphor-icons/react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatFileExtensionLabel } from "../../../shared/chatAttachments";
import type { LocalFileOpenAction } from "../../../shared/types";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { IconButton } from "../primitives";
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
  const { beginFileAttachmentOpen, openFileAttachment, openAttachment } = useContext(AttachmentPanelContext);
  const [busyKey, setBusyKey] = useState<string | undefined>();
  const [errorById, setErrorById] = useState<Record<string, string>>({});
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

  const clearError = (id: string): void => {
    setErrorById((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const recordError = (id: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    setErrorById((current) => ({ ...current, [id]: message }));
  };

  const previewItem = async (item: ChatSideFileItem): Promise<void> => {
    const key = `preview:${item.id}`;
    if (busyKey === key) return;
    const targetConversationId = conversationId;
    const requestToken = beginFileAttachmentOpen?.();
    setBusyKey(key);
    clearError(item.id);
    try {
      if (item.kind === "image" && openAttachment) {
        const result = await window.consensus.readChatAttachment({
          conversationId: targetConversationId,
          attachmentId: item.id
        });
        if (!mountedRef.current || conversationIdRef.current !== targetConversationId) return;
        openAttachment({
          attachmentId: item.id,
          filename: item.filename,
          dataUrl: `data:${result.attachment.mimeType};base64,${result.dataBase64}`,
          description: sideFileDetail(item),
          conversationId: targetConversationId,
          requestToken
        });
        return;
      }
      const resolved = await window.consensus.resolveChatAttachmentPath({
        conversationId: targetConversationId,
        attachmentId: item.id
      });
      if (!mountedRef.current || conversationIdRef.current !== targetConversationId) return;
      openFileAttachment?.({
        path: resolved.localPath,
        displayTitle: item.filename,
        conversationId: targetConversationId,
        requestToken
      });
    } catch (error) {
      if (!mountedRef.current || conversationIdRef.current !== targetConversationId) return;
      recordError(item.id, error);
    } finally {
      if (mountedRef.current) {
        setBusyKey((current) => (current === key ? undefined : current));
      }
    }
  };

  const openExternal = async (item: ChatSideFileItem, action: LocalFileOpenAction): Promise<void> => {
    const key = `${action}:${item.id}`;
    if (busyKey === key) return;
    const targetConversationId = conversationId;
    setBusyKey(key);
    clearError(item.id);
    try {
      const resolved = await window.consensus.resolveChatAttachmentPath({
        conversationId: targetConversationId,
        attachmentId: item.id
      });
      if (!mountedRef.current || conversationIdRef.current !== targetConversationId) return;
      await window.consensus.openLocalFile({
        conversationId: targetConversationId,
        path: resolved.localPath,
        action
      });
    } catch (error) {
      if (!mountedRef.current || conversationIdRef.current !== targetConversationId) return;
      recordError(item.id, error);
    } finally {
      if (mountedRef.current) {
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
                const error = errorById[item.id];
                const detail = error ? "Unavailable" : sideFileDetail(item);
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
                          disabled={busyKey === `preview:${item.id}`}
                          onClick={() => void previewItem(item)}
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
                            <span className={`chat-side-row-meta${error ? " is-error" : ""}`}>{detail}</span>
                          </span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="left">{error ?? item.filename}</TooltipContent>
                    </Tooltip>
                    <div className="chat-side-file-actions">
                      <IconButton
                        size="xs"
                        icon={ArrowSquareOutIcon}
                        label={`Open ${item.filename} with default app`}
                        tooltip="Open with default app"
                        disabled={busyKey === `open:${item.id}`}
                        data-testid="chat-side-file-open"
                        onClick={() => void openExternal(item, "open")}
                      />
                      <IconButton
                        size="xs"
                        icon={FolderOpenIcon}
                        label={`Reveal ${item.filename} in file manager`}
                        tooltip="Reveal in file manager"
                        disabled={busyKey === `reveal:${item.id}`}
                        data-testid="chat-side-file-reveal"
                        onClick={() => void openExternal(item, "reveal")}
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
