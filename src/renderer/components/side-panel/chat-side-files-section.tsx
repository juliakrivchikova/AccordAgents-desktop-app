import { useContext, useEffect, useRef, useState } from "react";
import { ImageIcon } from "@phosphor-icons/react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { formatFileExtensionLabel } from "../../../shared/chatAttachments";
import { filePreviewKindForPath } from "../../../shared/filePreview";
import type { RepoFileOpenAction } from "../../../shared/types";
import { ChatAttachmentIcon } from "../chat/chat-attachment-icon";
import { formatBytes } from "../chat/chat-format";
import type { ChatSideFileItem } from "../chat/use-chat-side-files";
import { FileOpenMenu } from "../files/file-open-menu";
import { AttachmentPanelContext, type ChatAttachmentOpenItem } from "../files/file-panel-context";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll } from "./side-panel-section";

const sideFileDetail = (item: ChatSideFileItem): string =>
  `${formatFileExtensionLabel(item.filename, item.mimeType)}, ${formatBytes(item.sizeBytes)}`;

const sideFilePreviewDescription = (item: ChatSideFileItem): string =>
  item.kind === "image" && item.width !== undefined && item.height !== undefined
    ? `${item.width}x${item.height}, ${formatBytes(item.sizeBytes)}`
    : sideFileDetail(item);

const sideFileTooltip = (item: ChatSideFileItem): string =>
  `${item.filename} (${sideFilePreviewDescription(item)})`;

const toAttachmentOpenItem = (item: ChatSideFileItem): ChatAttachmentOpenItem => ({
  attachmentId: item.id,
  kind: item.kind,
  filename: item.filename,
  ...(item.kind === "image" ? { feed: { kind: "chat" } } : {})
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
  useLocale();
  const { defaultFileOpenAction, requestOpenAttachment } = useContext(AttachmentPanelContext);
  const [busyKey, setBusyKey] = useState<string | undefined>();
  const [showAll, setShowAll] = useState(false);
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

  const visible = showAll ? items : items.slice(0, SIDE_PANEL_PREVIEW_LIMIT);

  return (
    <SidePanelSection
      title={t("Attachments")}
      count={!listError ? items.length : undefined}
      fold={fold}
      testId="chat-side-files"
      foldTestId="chat-files-fold"
    >
      {visible.length > 0 && (
        <ul className="chat-side-list">
          {visible.map((item) => {
            const detail = sideFileDetail(item);
            const inApp = item.kind === "image" ? "picture" : filePreviewKindForPath(item.filename) !== "unsupported" ? "panel" : undefined;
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
                      aria-label={t("Open {filename}", { filename: item.filename })}
                    >
                      <span className="chat-side-row-icon" aria-hidden>
                        {item.kind === "image" ? (
                          <ImageIcon size={14} />
                        ) : (
                          <ChatAttachmentIcon filename={item.filename} mimeType={item.mimeType} size={14} />
                        )}
                      </span>
                      <span className="chat-side-row-title">{item.filename}</span>
                      <span className="chat-side-file-end">{detail}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left">{sideFileTooltip(item)}</TooltipContent>
                </Tooltip>
                <div className="chat-side-file-actions">
                  <FileOpenMenu
                    size="xs"
                    label={t("Open {filename} in…", { filename: item.filename })}
                    inApp={defaultFileOpenAction !== "panel" ? inApp : undefined}
                    testId="chat-side-file-open-in"
                    onSelect={(action) => void openItem(item, action)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <SidePanelShowAll
        total={items.length}
        expanded={showAll}
        onToggle={() => setShowAll((value) => !value)}
        testId="chat-side-files-show-all"
      />
      {listError && (
        <p className="chat-side-empty" role="status" data-testid="chat-side-files-error">
          {t("Could not load all attachments")}
        </p>
      )}
    </SidePanelSection>
  );
};
