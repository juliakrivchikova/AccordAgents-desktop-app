import type {
  ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
  ChatMessage,
  Conversation
} from "../../../../shared/types";
import {
  CHAT_ATTACHMENT_STORAGE_KEY_RE,
  CHAT_FILE_MAX_BYTES,
  isKnownBinaryChatAttachment,
  isSafeChatAttachmentId,
  isTextChatAttachment
} from "../../../../shared/chatAttachments";
import type { ChatAppMcpActor } from "../types";
import { chatImageAttachmentForTool, imageAttachments } from "./imageRecords";

export interface AnyChatAttachmentRecord {
  message: ChatMessage;
  sequence: number;
  attachment: ChatAttachment;
  kind: "image" | "file";
}

export const MAX_INLINE_TEXT_TOOL_BYTES = 40 * 1024;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function isChatImageAttachment(attachment: ChatAttachment): attachment is ChatImageAttachment {
  return (
    typeof (attachment as Partial<ChatImageAttachment>).width === "number" &&
    typeof (attachment as Partial<ChatImageAttachment>).height === "number"
  );
}

export function fileAttachments(message: ChatMessage): ChatFileAttachment[] {
  const raw = message.metadata?.fileAttachments;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const attachments: ChatFileAttachment[] = [];
  for (const attachment of raw) {
    if (!isStoredChatFileAttachment(attachment) || seen.has(attachment.id)) {
      continue;
    }
    seen.add(attachment.id);
    attachments.push(attachment);
  }
  return attachments;
}

export function chatFileAttachmentForTool(attachment: ChatFileAttachment): Omit<ChatFileAttachment, "storageKey" | "hubBlob"> {
  const { storageKey: _storageKey, hubBlob: _hubBlob, ...safeAttachment } = attachment;
  return safeAttachment;
}

export function chatAttachmentForTool(attachment: ChatAttachment): (Omit<ChatImageAttachment, "storageKey" | "hubBlob"> | Omit<ChatFileAttachment, "storageKey" | "hubBlob">) & { kind: "image" | "file" } {
  if (isChatImageAttachment(attachment)) {
    return { ...chatImageAttachmentForTool(attachment), kind: "image" };
  }
  return { ...chatFileAttachmentForTool(attachment), kind: "file" };
}

export function visibleAttachmentRecords(conversation: Conversation, actor: ChatAppMcpActor): AnyChatAttachmentRecord[] {
  const records: AnyChatAttachmentRecord[] = [];
  conversation.messages.forEach((message, sequence) => {
    if (typeof actor.snapshotMaxSequence === "number" && sequence > actor.snapshotMaxSequence) {
      return;
    }
    for (const attachment of imageAttachments(message)) {
      records.push({ message, sequence, attachment, kind: "image" });
    }
    for (const attachment of fileAttachments(message)) {
      records.push({ message, sequence, attachment, kind: "file" });
    }
  });
  return records;
}

export function findAnyAttachmentRecord(conversation: Conversation, attachmentId: string): AnyChatAttachmentRecord | undefined {
  const normalizedId = attachmentId.trim();
  if (!normalizedId) return undefined;
  for (const [sequence, message] of conversation.messages.entries()) {
    const image = imageAttachments(message).find((item) => item.id === normalizedId);
    if (image) {
      return { message, sequence, attachment: image, kind: "image" };
    }
    const file = fileAttachments(message).find((item) => item.id === normalizedId);
    if (file) {
      return { message, sequence, attachment: file, kind: "file" };
    }
  }
  return undefined;
}

export function decodeFileInputBase64(value: string, maxBytes: number = CHAT_FILE_MAX_BYTES): Buffer {
  if (typeof value !== "string") {
    throw new Error("FileDecodeFailed. Problem: file payload is invalid. Cause: the renderer did not send base64 file data. Fix: choose or drop the file again.");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return Buffer.alloc(0);
  }
  const withoutDataUrl = trimmed.replace(/^data:[^;,]+(?:;[^;,]+)*;base64,/i, "");
  // Bound raw encoded length before whitespace stripping / Buffer allocation
  // (allow up to ~3% line-wrapping overhead such as CRLF every 64 chars).
  const maxEncodedChars = Math.ceil(maxBytes / 3) * 4;
  if (withoutDataUrl.length > maxEncodedChars + Math.ceil(maxEncodedChars / 32) + 16) {
    throw new Error(`FileTooLarge. Problem: attached file exceeds the size limit. Cause: attached files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB. Fix: attach a smaller file.`);
  }
  const cleaned = withoutDataUrl.replace(/\s/g, "");
  if (!cleaned) {
    return Buffer.alloc(0);
  }
  if (cleaned.length > maxEncodedChars + 4) {
    throw new Error(`FileTooLarge. Problem: attached file exceeds the size limit. Cause: attached files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB. Fix: attach a smaller file.`);
  }
  if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) {
    throw new Error("FileDecodeFailed. Problem: file payload is not valid base64. Cause: the attached file was not encoded correctly. Fix: choose or drop the file again.");
  }
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const decodedLength = (cleaned.length * 3) / 4 - padding;
  if (decodedLength > maxBytes) {
    throw new Error(`FileTooLarge. Problem: attached file exceeds the size limit. Cause: attached files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB. Fix: attach a smaller file.`);
  }
  return Buffer.from(cleaned, "base64");
}

/** True when every byte of the bounded prefix (up to MAX_INLINE_TEXT_TOOL_BYTES)
 *  can safely be returned as UTF-8 text to an agent tool. */
export function isReadableTextAttachment(filename: string, mimeType: string, bytes: Buffer, truncated = false): boolean {
  if (isKnownBinaryChatAttachment(filename, mimeType)) return false;
  if (bytes.length === 0) return isTextChatAttachment(filename, mimeType);
  const checkLength = Math.min(bytes.length, MAX_INLINE_TEXT_TOOL_BYTES);
  const sample = bytes.subarray(0, checkLength);
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] === 0) return false;
  }
  try {
    // Streaming mode preserves a valid multi-byte UTF-8 character split at the
    // truncation boundary while still rejecting invalid bytes (such as 0xff).
    new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: truncated || bytes.length > sample.length });
    return true;
  } catch {
    return false;
  }
}

export function decodeUtf8Prefix(bytes: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  if (bytes.length <= maxBytes) {
    return { text: bytes.toString("utf8"), truncated: false };
  }
  let end = maxBytes;
  let back = 0;
  while (end > 0 && back < 4 && (bytes[end] & 0xc0) === 0x80) {
    end -= 1;
    back += 1;
  }
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

function isStoredChatFileAttachment(value: unknown): value is ChatFileAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Partial<ChatFileAttachment>;
  return (
    isSafeChatAttachmentId(record.id) &&
    typeof record.filename === "string" &&
    typeof record.mimeType === "string" &&
    typeof record.sizeBytes === "number" &&
    Number.isFinite(record.sizeBytes) &&
    record.sizeBytes >= 0 &&
    typeof record.storageKey === "string" &&
    CHAT_ATTACHMENT_STORAGE_KEY_RE.test(record.storageKey) &&
    typeof record.createdAt === "string"
  );
}
