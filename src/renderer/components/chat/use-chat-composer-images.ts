import { useCallback } from "react";

import {
  CHAT_ATTACHMENTS_MAX_TOTAL_BYTES,
  CHAT_FILE_MAX_ATTACHMENTS,
  CHAT_FILE_MAX_BYTES,
  CHAT_IMAGE_MAX_BYTES,
  inferChatAttachmentMimeType,
  isRasterChatImageMimeType
} from "../../../shared/chatAttachments";
import type { PickedElement } from "../../../shared/pickedElements";
import type { ChatFileInput, ChatImageInput } from "../../../shared/types";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
import { readFileAsBase64 } from "../../lib/read-file";
import { defaultImageFilename, formatBytes } from "./chat-format";

export interface PendingChatImage {
  id: string;
  kind?: "image" | "file";
  filename: string;
  mimeType: string;
  sizeBytes: number;
  objectUrl?: string;
  dataBase64?: string;
  status: "loading" | "ready" | "error";
  error?: string;
  /** Picked on a page: this is its picture, or stands for it when there is none. It goes in the message's text (pickedElementsOf). */
  element?: Omit<PickedElement, "picture">;
  /** Among the files of its chat or its task already, under this id: what is being edited has it. Without bytes until it is read, where it is. */
  kept?: boolean;
}

const NO_IMAGES: PendingChatImage[] = [];

export function isPendingChatImage(item: PendingChatImage): boolean {
  if (item.kind === "file") return false;
  if (item.kind === "image") return true;
  return isRasterChatImageMimeType(item.mimeType);
}

/** The attachments a draft keeps on disk: the ready ones, without their blob
 *  address (it lives only as long as the window), and those the chat has, to be read again. */
export function storedDraftImages(images: PendingChatImage[]): PendingChatImage[] {
  return images.filter((image) => isReady(image) || image.kept).map(({ objectUrl: _url, ...image }) => image);
}

const hasBytes = (item: PendingChatImage): boolean => typeof item.dataBase64 === "string";
const isReady = (item: PendingChatImage): boolean => item.status === "ready" && (hasBytes(item) || item.element !== undefined);

/** The elements among a draft's attachments, as its message carries them. */
export function pickedElementsOf(images: PendingChatImage[]): PickedElement[] {
  return images.flatMap((item) => item.element ? [{ ...item.element, ...(hasBytes(item) ? { picture: item.filename } : {}) }] : []);
}

/** A picture's address for its chip: its blob while the window that read
 *  it lives, its data after a restart. */
export function pendingImageSource(image: PendingChatImage): string | undefined {
  if (!isPendingChatImage(image)) return undefined;
  return image.objectUrl ?? (image.dataBase64 ? `data:${image.mimeType};base64,${image.dataBase64}` : undefined);
}

/** Extracts regular files from a drop/paste DataTransfer while reporting any
 *  dropped directories so they fail cleanly instead of hanging FileReader. */
export function extractDroppedFiles(dataTransfer: DataTransfer | null): { files: File[]; directoryNames: string[] } {
  if (!dataTransfer) return { files: [], directoryNames: [] };
  const directoryNames: string[] = [];
  const items = Array.from(dataTransfer.items ?? []);
  if (items.length > 0 && items.some((item) => typeof item.webkitGetAsEntry === "function")) {
    const files: File[] = [];
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        directoryNames.push(entry.name || "folder");
        continue;
      }
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    return { files, directoryNames };
  }
  return { files: Array.from(dataTransfer.files ?? []), directoryNames };
}

/** The pictures among a draft's ready attachments, as they are sent. */
export const imageInputsOf = (images: readonly PendingChatImage[]): ChatImageInput[] => images
  .filter((item) => isReady(item) && isPendingChatImage(item) && hasBytes(item))
  .map(({ filename, mimeType, dataBase64 = "" }) => ({ filename, mimeType, dataBase64 }));

/** The same of its other files. */
export const fileInputsOf = (items: readonly PendingChatImage[]): ChatFileInput[] => items
  .filter((item) => isReady(item) && !isPendingChatImage(item))
  .map(({ filename, mimeType, dataBase64 = "" }) => ({ filename, mimeType, dataBase64 }));

/** A composer's attached images and files, kept with its draft
 *  (composer-draft-store.ts) under `composerKey`, or by its owner when `controlled`.
 *  `picturesOnly`: it takes no other files. */
export function useChatComposerImages(
  composerKey: string | undefined,
  controlled?: {
    pendingImages: PendingChatImage[];
    setPendingImages: React.Dispatch<React.SetStateAction<PendingChatImage[]>>;
  },
  picturesOnly = false
): {
  addFiles: (files: File[], directoryNames?: string[]) => Promise<void>;
  hasInvalidImages: boolean;
  pendingImages: PendingChatImage[];
  picturesOnly: boolean;
  readyImages: PendingChatImage[];
  readyImageInputs: ChatImageInput[];
  readyFileInputs: ChatFileInput[];
  removePendingImage: (imageId: string) => void;
  setPendingImages: React.Dispatch<React.SetStateAction<PendingChatImage[]>>;
} {
  const [storedImages, setStoredImages] = useStoredDraft(
    controlled || composerKey === undefined ? undefined : draftKey("images", composerKey),
    NO_IMAGES, isEmptyDraftList, storedDraftImages
  );
  const pendingImages = controlled?.pendingImages ?? storedImages;
  const setPendingImages = controlled?.setPendingImages ?? setStoredImages;
  const readyImages = pendingImages.filter(isReady);
  const hasInvalidImages = pendingImages.some((item) => item.status !== "ready");
  const readyImageInputs = imageInputsOf(pendingImages);
  const readyFileInputs = fileInputsOf(pendingImages);

  const addFiles = useCallback(async (files: File[], directoryNames: string[] = []): Promise<void> => {
    const dirErrors = directoryNames.map((name): PendingChatImage => ({
      id: crypto.randomUUID(),
      kind: "file",
      filename: name,
      mimeType: "",
      sizeBytes: 0,
      status: "error",
      error: "Folders cannot be attached."
    }));
    if (files.length === 0) {
      if (dirErrors.length > 0) {
        setPendingImages((current) => [...current, ...dirErrors]);
      }
      return;
    }
    const existingValid = validAttachments(pendingImages);
    const availableSlots = CHAT_FILE_MAX_ATTACHMENTS - existingValid.length;
    if (availableSlots <= 0) {
      setPendingImages((current) => [...current, ...dirErrors, tooManyAttachmentsError()]);
      return;
    }
    const acceptedFiles = files.slice(0, availableSlots);
    const overflow = files.length - acceptedFiles.length;
    let totalBytes = totalSize(existingValid);

    const placeholders = acceptedFiles.map((file): PendingChatImage => {
      const inferredMime = inferChatAttachmentMimeType(file.name, file.type);
      const isImage = isRasterChatImageMimeType(inferredMime);
      const kind: "image" | "file" = isImage ? "image" : "file";
      const validationError = picturesOnly && !isImage ? "Use PNG, JPEG, or WebP." : pendingAttachmentValidationError(file.size, kind, totalBytes);
      if (!validationError) {
        totalBytes += file.size;
      }
      const filename = file.name || (isImage ? defaultImageFilename(inferredMime) : "attachment");
      return {
        id: crypto.randomUUID(),
        kind,
        filename,
        mimeType: inferredMime,
        sizeBytes: file.size,
        objectUrl: isImage && !validationError ? URL.createObjectURL(file) : undefined,
        status: validationError ? "error" : "loading",
        error: validationError
      };
    });

    setPendingImages((current) => [
      ...current,
      ...dirErrors,
      ...placeholders,
      ...(overflow > 0 ? [tooManyAttachmentsError()] : [])
    ]);

    await Promise.all(placeholders.map(async (placeholder, index) => {
      if (placeholder.status === "error") {
        return;
      }
      try {
        const dataBase64 = await readFileAsBase64(acceptedFiles[index]);
        setPendingImages((current) => current.map((item) => item.id === placeholder.id
          ? { ...item, dataBase64, status: "ready" }
          : item
        ));
      } catch {
        setPendingImages((current) => current.map((item) => item.id === placeholder.id
          ? { ...item, status: "error", error: placeholder.kind === "image" ? "Could not read this image." : "Could not read this file." }
          : item
        ));
      }
    }));
  }, [pendingImages, setPendingImages, picturesOnly]);

  const removePendingImage = useCallback((imageId: string): void => {
    setPendingImages((current) => {
      const removed = current.find((image) => image.id === imageId);
      if (removed?.objectUrl) {
        URL.revokeObjectURL(removed.objectUrl);
      }
      return current.filter((image) => image.id !== imageId);
    });
  }, [setPendingImages]);

  return {
    addFiles,
    hasInvalidImages,
    pendingImages,
    picturesOnly,
    readyImages,
    readyImageInputs,
    readyFileInputs,
    removePendingImage,
    setPendingImages
  };
}

export function revokePendingImageUrls(images: PendingChatImage[]): void {
  for (const image of images) {
    if (image.objectUrl) {
      URL.revokeObjectURL(image.objectUrl);
    }
  }
}

function tooManyAttachmentsError(): PendingChatImage {
  return {
    id: crypto.randomUUID(),
    kind: "file",
    filename: "Too many attachments",
    mimeType: "",
    sizeBytes: 0,
    status: "error",
    error: `Attach at most ${CHAT_FILE_MAX_ATTACHMENTS} files.`
  };
}

/** Those that count as the message's files, one still loading too: not one that failed, nor an element without a picture. */
function validAttachments(images: PendingChatImage[]): PendingChatImage[] {
  return images.filter((item) => item.status === "loading" || (item.status === "ready" && (!item.element || hasBytes(item))));
}

function totalSize(images: PendingChatImage[]): number {
  return images.reduce((sum, item) => sum + item.sizeBytes, 0);
}

/** `attachedBytes`: what the draft's other attachments take. */
function pendingAttachmentValidationError(sizeBytes: number, kind: "image" | "file", attachedBytes: number): string | undefined {
  if (kind === "image" && sizeBytes > CHAT_IMAGE_MAX_BYTES) {
    return `Use images up to ${formatBytes(CHAT_IMAGE_MAX_BYTES)}.`;
  }
  if (kind === "file" && sizeBytes > CHAT_FILE_MAX_BYTES) {
    return `Use files up to ${formatBytes(CHAT_FILE_MAX_BYTES)}.`;
  }
  if (attachedBytes + sizeBytes > CHAT_ATTACHMENTS_MAX_TOTAL_BYTES) {
    return `Total attachments must stay under ${formatBytes(CHAT_ATTACHMENTS_MAX_TOTAL_BYTES)}.`;
  }
  return undefined;
}

/** A draft's attachments with an element picked on a page. Its picture is held to the limits of a file the User adds: over them, the element goes without it. */
export function withPickedElementAttached(images: PendingChatImage[], element: Omit<PickedElement, "picture">, dataBase64?: string): PendingChatImage[] {
  const valid = validAttachments(images);
  const sizeBytes = Math.floor((dataBase64?.length ?? 0) * 3 / 4);
  const fits = Boolean(dataBase64) && valid.length < CHAT_FILE_MAX_ATTACHMENTS && !pendingAttachmentValidationError(sizeBytes, "image", totalSize(valid));
  const names = new Set(images.map((image) => image.filename));
  let number = 1;
  while (names.has(`element-${number}.jpg`)) number += 1;
  return [...images, {
    id: crypto.randomUUID(), kind: "image", filename: `element-${number}.jpg`, mimeType: "image/jpeg", status: "ready", element,
    ...(fits ? { sizeBytes, dataBase64 } : { sizeBytes: 0 })
  }];
}
