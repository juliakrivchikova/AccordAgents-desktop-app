import { useCallback } from "react";

import {
  CHAT_ATTACHMENTS_MAX_TOTAL_BYTES,
  CHAT_FILE_MAX_ATTACHMENTS,
  CHAT_FILE_MAX_BYTES,
  CHAT_IMAGE_MAX_BYTES,
  inferChatAttachmentMimeType,
  isRasterChatImageMimeType
} from "../../../shared/chatAttachments";
import type { ChatFileInput, ChatImageInput } from "../../../shared/types";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";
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
}

const NO_IMAGES: PendingChatImage[] = [];

export function isPendingChatImage(item: PendingChatImage): boolean {
  if (item.kind === "file") return false;
  if (item.kind === "image") return true;
  return isRasterChatImageMimeType(item.mimeType);
}

/** The attachments a draft keeps on disk: the ready ones, without their blob
 *  address (it lives only as long as the window). */
export function storedDraftImages(images: PendingChatImage[]): PendingChatImage[] {
  return images
    .filter((image) => image.status === "ready" && typeof image.dataBase64 === "string")
    .map(({ objectUrl: _url, ...image }) => image);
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

/** A composer's attached images and files, kept with its draft
 *  (composer-draft-store.ts) under `composerKey`, or by its owner when `controlled`. */
export function useChatComposerImages(
  composerKey: string | undefined,
  controlled?: {
    pendingImages: PendingChatImage[];
    setPendingImages: React.Dispatch<React.SetStateAction<PendingChatImage[]>>;
  }
): {
  addFiles: (files: File[], directoryNames?: string[]) => Promise<void>;
  hasInvalidImages: boolean;
  pendingImages: PendingChatImage[];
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
  const readyImages = pendingImages.filter((item) => item.status === "ready" && typeof item.dataBase64 === "string");
  const hasInvalidImages = pendingImages.some((item) => item.status !== "ready");
  const readyImageInputs: ChatImageInput[] = readyImages
    .filter((item) => isPendingChatImage(item))
    .map((item) => ({
      filename: item.filename,
      mimeType: item.mimeType,
      dataBase64: item.dataBase64 ?? ""
    }));
  const readyFileInputs: ChatFileInput[] = readyImages
    .filter((item) => !isPendingChatImage(item))
    .map((item) => ({
      filename: item.filename,
      mimeType: item.mimeType,
      dataBase64: item.dataBase64 ?? ""
    }));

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
      const validationError = pendingAttachmentValidationError(file.size, kind, totalBytes);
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
  }, [pendingImages, setPendingImages]);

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

function readFileAsBase64(file: File): Promise<string> {
  if (file.size === 0) {
    return Promise.resolve("");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read file."));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Unable to read file."));
        return;
      }
      const comma = reader.result.indexOf(",");
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : "");
    };
    reader.readAsDataURL(file);
  });
}

function validAttachments(images: PendingChatImage[]): PendingChatImage[] {
  return images.filter((item) => item.status !== "error");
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

/** A draft's attachments with one more picture the app made, by the same limits as a file the User adds. */
export function withAttachedPicture(images: PendingChatImage[], picture: PendingChatImage): PendingChatImage[] {
  const valid = validAttachments(images);
  if (valid.length >= CHAT_FILE_MAX_ATTACHMENTS) return [...images, tooManyAttachmentsError()];
  const error = pendingAttachmentValidationError(picture.sizeBytes, "image", totalSize(valid));
  return [...images, error ? { ...picture, dataBase64: undefined, status: "error", error } : picture];
}
