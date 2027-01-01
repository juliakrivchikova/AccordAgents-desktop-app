import { FileTextIcon, ImageIcon, ListChecksIcon, XIcon } from "@phosphor-icons/react";

import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { formatFileExtensionLabel } from "../../../shared/chatAttachments";
import type {
  ChatSkillMention,
  RepoFileMention
} from "../../../shared/types";
import { IconButton } from "../primitives";
import { ChatAttachmentIcon } from "./chat-attachment-icon";
import { providerLabel } from "./chat-conversation-data";
import { formatBytes } from "./chat-format";
import { PickedElementChip } from "./picked-element-chip";
import { isPendingChatImage, pendingImageSource, type PendingChatImage } from "./use-chat-composer-images";

interface ChatComposerAttachmentChipsProps {
  pendingImages: PendingChatImage[];
  /** None of these where only pictures are attached. */
  removeFileMention?: (filePath: string) => void;
  removePendingImage: (imageId: string) => void;
  removeSkillMention?: (mention: ChatSkillMention) => void;
  selectedFileMentions?: RepoFileMention[];
  selectedSkillMentions?: ChatSkillMention[];
}

export const ChatComposerAttachmentChips = ({
  pendingImages,
  removeFileMention,
  removePendingImage,
  removeSkillMention,
  selectedFileMentions = [],
  selectedSkillMentions = []
}: ChatComposerAttachmentChipsProps): JSX.Element => {
  useLocale();
  return (
    <>
      {selectedSkillMentions.length > 0 && (
        <div className="file-mention-chips skill-mention-chips" aria-label={t("Selected skills")}>
          {selectedSkillMentions.map((mention) => (
            <button type="button" onClick={() => removeSkillMention?.(mention)} key={mention.skillId}>
              <ListChecksIcon size={14} />
              <span>{mention.displayName}</span>
              <small>{mention.variants.map((variant) => providerLabel(variant.providerKind)).join(", ")}</small>
              <XIcon size={13} />
            </button>
          ))}
        </div>
      )}
      {selectedFileMentions.length > 0 && (
        <div className="file-mention-chips" aria-label={t("Referenced repository files")}>
          {selectedFileMentions.map((mention) => (
            <button type="button" onClick={() => removeFileMention?.(mention.path)} key={mention.path}>
              <FileTextIcon size={14} />
              <span>{mention.path}</span>
              <XIcon size={13} />
            </button>
          ))}
        </div>
      )}
      {pendingImages.length > 0 && (
        <div className="pending-image-strip" aria-label={t("Pending attachments")}>
          {pendingImages.map((item) => {
            const isImage = isPendingChatImage(item);
            const previewSrc = pendingImageSource(item);
            if (item.element && item.status !== "error") {
              return <PickedElementChip key={item.id} element={item.element} picture={previewSrc} onRemove={() => removePendingImage(item.id)} />;
            }
            const size = formatBytes(item.sizeBytes);
            const ext = formatFileExtensionLabel(item.filename, item.mimeType);
            const detail = item.error ? tMessage(item.error) : (
              isImage
                ? (item.status === "loading" ? t("{size}, reading", { size }) : size)
                : (item.status === "loading" ? t("{ext}, {size}, reading", { ext, size }) : `${ext}, ${size}`)
            );
            return (
              <div className={`pending-image-item ${item.status}${isImage ? "" : " is-file"}`} key={item.id}>
                {isImage ? (
                  previewSrc ? <img src={previewSrc} alt="" /> : (
                    <span className="pending-file-icon" aria-hidden>
                      <ImageIcon size={14} />
                    </span>
                  )
                ) : (
                  <span className="pending-file-icon" aria-hidden>
                    <ChatAttachmentIcon filename={item.filename} mimeType={item.mimeType} size={14} />
                  </span>
                )}
                <div>
                  <strong>{item.filename}</strong>
                  <span>{detail}</span>
                </div>
                <IconButton size="xs" icon={XIcon} label={t("Remove {filename}", { filename: item.filename })} onClick={() => removePendingImage(item.id)} />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
