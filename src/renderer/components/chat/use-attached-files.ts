import { useEffect, useRef, useState } from "react";

import { attachedFiles } from "../../../shared/attached";
import type { Attached, AttachedInputs, ChatAttachment } from "../../../shared/types";
import { fileInputsOf, imageInputsOf, isPendingChatImage, revokePendingImageUrls, useChatComposerImages, type PendingChatImage } from "./use-chat-composer-images";

export type FieldFiles = Omit<ReturnType<typeof useChatComposerImages>, "setPendingImages">;

export interface AttachedFiles {
  /** For its field (WritingField). */
  files: FieldFiles;
  /** Those added, as they are sent; none, nothing is. */
  attached?: AttachedInputs;
  /** Those it had that are taken out, by id. */
  detached: string[];
  /** None of them is still read, or could not be attached. */
  isReady: boolean;
  clear: () => void;
}

/** What is attached, as it is sent; none, nothing is. */
export function attachedInputsOf(files: readonly PendingChatImage[]): AttachedInputs | undefined {
  const [imageAttachments, fileAttachments] = [imageInputsOf(files), fileInputsOf(files)];
  return imageAttachments.length + fileAttachments.length === 0 ? undefined
    : { ...(imageAttachments.length ? { imageAttachments } : {}), ...(fileAttachments.length ? { fileAttachments } : {}) };
}

const asKept = ({ id, filename, mimeType, sizeBytes, ...file }: ChatAttachment): PendingChatImage =>
  ({ id, kind: "width" in file ? "image" : "file", filename, mimeType, sizeBytes, status: "ready", kept: true });

/** What is attached in a field whose text is kept nowhere else: it goes with the field.
 *  `had`: what the text being edited has already, and whose files those are. */
export function useAttachedFiles(had?: { conversationId: string; attached: Attached | undefined }): AttachedFiles {
  const [kept] = useState(() => attachedFiles(had?.attached).map(asKept));
  const [pendingImages, setPendingImages] = useState<PendingChatImage[]>(kept);
  const files = useChatComposerImages(undefined, { pendingImages, setPendingImages });
  const now = useRef(pendingImages);
  now.current = pendingImages;
  useEffect(() => () => revokePendingImageUrls(now.current), []);
  const conversationId = had?.conversationId;
  useEffect(() => {
    if (conversationId === undefined) return;
    for (const { id } of kept.filter(isPendingChatImage)) {
      void window.consensus.chatImagePreviewUrl({ conversationId, attachmentId: id }).catch(() => undefined)
        .then((objectUrl) => objectUrl && setPendingImages((current) => current.map((item) => (item.id === id ? { ...item, objectUrl } : item))));
    }
  }, [conversationId, kept]);
  const left = new Set(pendingImages.map(({ id }) => id));
  return {
    files, attached: attachedInputsOf(pendingImages), isReady: !files.hasInvalidImages,
    detached: kept.flatMap(({ id }) => (left.has(id) ? [] : id)),
    clear: () => {
      revokePendingImageUrls(now.current);
      setPendingImages([]);
    }
  };
}
