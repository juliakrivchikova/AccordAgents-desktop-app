import type { StorageService } from "../../main/services/storage";
import { fileAttachments } from "../../main/services/chat/attachments/fileRecords";
import { imageAttachments } from "../../main/services/chat/attachments/imageRecords";
import { messageAuthor } from "../../main/services/chat/members/identity";
import { CHAT_ATTACHMENTS_LIST_MAX, type ChatAttachmentEntry, type ChatAttachmentsRequest, type ChatAttachmentsValue, type MemoryResult } from "../../shared/memory";
import type { ChatMessage } from "../../shared/types";
import { projectChatNotFound, projectChatOf, quote } from "./projectChatScope";

export interface ProjectChatAttachmentsDeps {
  storage: StorageService;
}

/** The most messages with attachments a read looks through (the newest). */
const ROWS_MAX = 2_000;

/**
 * The pictures and files of another chat of a member's project (the User,
 * 2026-12-13: everything of every chat of the project is readable), with the
 * message each came with. Reading only. The answer holds each attachment's
 * whole record: it says where the bytes are (the server's blob, the chat's
 * own device), and the member's device reads them from there, as it reads
 * the pictures of its own chat. Newest last, as the member's own are listed.
 */
export async function readProjectChatAttachments(
  deps: ProjectChatAttachmentsDeps,
  member: { conversationId: string; projectPath?: string },
  request: Partial<ChatAttachmentsRequest>
): Promise<MemoryResult<ChatAttachmentsValue>> {
  const invalid = (message: string): MemoryResult<ChatAttachmentsValue> => ({ ok: false, error: { code: "invalid_request", message } });
  const chatId = request.chatId;
  if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 200 || chatId.includes("\u0000")) return invalid("Give chatId: the chat to read.");
  const limit = request.limit === undefined || request.limit === null ? CHAT_ATTACHMENTS_LIST_MAX : request.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > CHAT_ATTACHMENTS_LIST_MAX) {
    return invalid(`limit must be a whole number from 1 to ${CHAT_ATTACHMENTS_LIST_MAX}.`);
  }
  const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : undefined;
  const messageId = text(request.messageId);
  const threadId = text(request.threadId);
  const attachmentId = text(request.attachmentId);
  if ([messageId, threadId, attachmentId].some((value) => value?.includes("\u0000"))) return invalid("A value with a NUL character cannot be read.");

  const sql = deps.storage.sqlExecutor();
  const chat = await projectChatOf(sql, member, chatId);
  if (!chat) return projectChatNotFound();

  // Messages with a picture or a file (or a post of a running reply with
  // one), in the chat's order; the attachments are cut out of each below.
  const where = [
    `conversation_id = ${quote(chatId)}`, "json_valid(payload_json)",
    `(json_array_length(coalesce(json_extract(payload_json, '$.metadata.imageAttachments'), '[]')) > 0
      or json_array_length(coalesce(json_extract(payload_json, '$.metadata.fileAttachments'), '[]')) > 0)`,
    ...(messageId ? [`message_id = ${quote(messageId)}`] : []),
    // One attachment by its id is found in the database, however far back it is.
    ...(attachmentId ? [`(exists(select 1 from json_each(coalesce(json_extract(payload_json, '$.metadata.imageAttachments'), '[]')) where json_extract(value, '$.id') = ${quote(attachmentId)})
      or exists(select 1 from json_each(coalesce(json_extract(payload_json, '$.metadata.fileAttachments'), '[]')) where json_extract(value, '$.id') = ${quote(attachmentId)}))`] : []),
    ...(threadId ? [`json_extract(payload_json, '$.metadata.threadId') = ${quote(threadId)}`] : [])
  ].join(" and ");
  // Only what is needed is cut out of each message: its attachments and who wrote it.
  const text_ = await sql.queryText(`select json_array(sequence, json(body)) from (
      select sequence, json_object(
        'id', json_extract(payload_json, '$.id'), 'role', json_extract(payload_json, '$.role'),
        'participantLabel', json_extract(payload_json, '$.participantLabel'),
        'metadata', json_object(
          'threadId', json_extract(payload_json, '$.metadata.threadId'), 'scriptName', json_extract(payload_json, '$.metadata.scriptName'),
          'imageAttachments', json(coalesce(json_extract(payload_json, '$.metadata.imageAttachments'), '[]')),
          'fileAttachments', json(coalesce(json_extract(payload_json, '$.metadata.fileAttachments'), '[]')))) as body
      from conversation_messages where ${where} order by sequence desc limit ${ROWS_MAX}) order by sequence asc;`);
  const entries: ChatAttachmentEntry[] = [];
  for (const line of text_.split("\n").filter(Boolean)) {
    const [sequence, message] = JSON.parse(line) as [number, ChatMessage];
    const base = {
      messageId: message.id, sequence, author: messageAuthor(message),
      ...(typeof message.metadata?.threadId === "string" ? { threadId: message.metadata.threadId } : {})
    };
    for (const attachment of imageAttachments(message)) entries.push({ ...base, kind: "image", attachment: { ...attachment } });
    for (const attachment of fileAttachments(message)) entries.push({ ...base, kind: "file", attachment: { ...attachment } });
  }
  const found = attachmentId ? entries.filter((entry) => entry.attachment.id === attachmentId) : entries;
  const kept = attachmentId ? found : found.slice(-limit);
  return { ok: true, value: { conversationId: chatId, chatTitle: chat.title, attachments: kept, more: found.length > kept.length } };
}
