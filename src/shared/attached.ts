import { CHAT_ATTACHMENTS_MAX_TOTAL_BYTES, CHAT_FILE_MAX_ATTACHMENTS, isStoredChatFile, isStoredChatImage } from "./chatAttachments";
import { asRecord } from "./stableJson";
import type { Attached, ChatAttachment } from "./types";

export const attachedFiles = ({ imageAttachments = [], fileAttachments = [] }: Attached = {}): ChatAttachment[] => [...imageAttachments, ...fileAttachments];

/** Why these files are more than one message of hers takes. */
export function tooMuchAttached(files: readonly ChatAttachment[]): string | undefined {
  if (files.length > CHAT_FILE_MAX_ATTACHMENTS) return `Attach at most ${CHAT_FILE_MAX_ATTACHMENTS} files.`;
  return files.reduce((total, { sizeBytes }) => total + sizeBytes, 0) > CHAT_ATTACHMENTS_MAX_TOTAL_BYTES ? "The files are larger together than one message takes." : undefined;
}

/** What came with an answer from another device is read, never trusted; none is no property. */
export function storedAttached(value: unknown): Attached | undefined {
  const { imageAttachments, fileAttachments } = (asRecord(value) ?? {}) as Record<keyof Attached, unknown>;
  const pictures = (Array.isArray(imageAttachments) ? imageAttachments : []).filter(isStoredChatImage).slice(0, CHAT_FILE_MAX_ATTACHMENTS);
  const files = (Array.isArray(fileAttachments) ? fileAttachments : []).filter(isStoredChatFile).slice(0, CHAT_FILE_MAX_ATTACHMENTS - pictures.length);
  return attachedOf(pictures, files);
}

export const attachedOf = (imageAttachments: NonNullable<Attached["imageAttachments"]>, fileAttachments: NonNullable<Attached["fileAttachments"]>): Attached | undefined =>
  imageAttachments.length + fileAttachments.length === 0 ? undefined : { ...(imageAttachments.length ? { imageAttachments } : {}), ...(fileAttachments.length ? { fileAttachments } : {}) };

const eachOnce = <File extends ChatAttachment>(files: File[]): File[] => [...new Map(files.map((file) => [file.id, file])).values()];

/** All that is attached to several texts of hers, for the one message that brings them. */
export const attachedTogether = (all: readonly (Attached | undefined)[]): Attached | undefined =>
  attachedOf(eachOnce(all.flatMap((one) => one?.imageAttachments ?? [])), eachOnce(all.flatMap((one) => one?.fileAttachments ?? [])));

const oneLine = (name: string): string => name.replace(/\s+/g, " ");

export const attachedNames = (attached: Attached | undefined): string => attachedFiles(attached).map(({ filename }) => oneLine(filename)).join(", ");

/** For a member that gets her answer as words alone: what came with it, and how to open it. */
export function withAttachedNamed(words: string | undefined, attached: Attached | undefined): string | undefined {
  const files = attachedFiles(attached);
  if (files.length === 0) return words;
  const named = `User attached: ${files.map(({ id, filename }) => `${oneLine(filename)} (attachment ID ${id})`).join(", ")}. Open each with app_chat_read_attachment before you go on.`;
  return words ? `${words}\n\n${named}` : named;
}
