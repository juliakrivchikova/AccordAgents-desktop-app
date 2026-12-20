import type { StorageService } from "../../main/services/storage";
import { CHAT_CONTEXT_READ_DEFAULT_LIMIT } from "../../main/services/chat/constants";
import { CHAT_CONTEXT_READ_MAX_LIMIT } from "../../main/services/chat/tools/constants";
import { isUserOnlyMessage } from "../../main/services/chat/members/identity";
import { chatMessageForTool, type ChatMessageToolDetail } from "../../main/services/chat/store/historyText";
import { CHAT_READ_AROUND_MAX, CHAT_READ_BYTES_MAX, type ChatReadRequest, type ChatReadValue, type MemoryResult } from "../../shared/memory";
import type { ChatMessage } from "../../shared/types";
import { momentAsked } from "../../shared/searchMoment";
import { messageAtMoment, messageSettledBeforeSql } from "../../main/services/messageAtMoment";
import { quote } from "./projectChatScope";

export interface ProjectChatReadDeps {
  storage: StorageService;
}

/** Rows read beyond what is asked: some are not the member's to read (a
 *  turn-finished note), and the server must still give a full page. */
const SPARE_ROWS = 20;
/** The most a read takes out of the database, whatever is asked: the answer
 *  is cut to CHAT_READ_BYTES_MAX after it, and an oversized response is what
 *  once held every read of the server's storage. */
const ROW_BYTES_MAX = 2_000_000;

interface Row {
  message: ChatMessage;
  sequence: number;
}

/**
 * A member's read of another chat (the User, 2026-12-13: no ban on reading
 * the project's chats; 2026-12-20: nor another project's, found by a search
 * naming it), shaped as the member's own chat is read by
 * app_chat_read_messages: the same filters, the same messages, with the
 * chat's title. With `before`, only the messages that stood complete before
 * that moment exist for the read (a past moment replayed: its neighbours,
 * pages and counts too), each as it stood then (services/messageAtMoment.ts).
 * One answer holds at most CHAT_READ_BYTES_MAX of messages.
 */
export async function readProjectChat(
  deps: ProjectChatReadDeps,
  member: { projectPath?: string },
  request: Partial<ChatReadRequest>
): Promise<MemoryResult<ChatReadValue>> {
  const invalid = (message: string): MemoryResult<ChatReadValue> => ({ ok: false, error: { code: "invalid_request", message } });
  const chatId = request.chatId;
  if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 200 || chatId.includes("\u0000")) return invalid("Give chatId: the chat to read.");
  let counted = true;
  const count = (value: unknown, max: number): number | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max) return value;
    counted = false;
    return undefined;
  };
  const before = count(request.messagesBefore, CHAT_READ_AROUND_MAX);
  const after = count(request.messagesAfter, CHAT_READ_AROUND_MAX);
  const beforeSequence = count(request.beforeSequence, Number.MAX_SAFE_INTEGER);
  const afterSequence = count(request.afterSequence, Number.MAX_SAFE_INTEGER);
  const limit = request.limit === undefined || request.limit === null ? CHAT_CONTEXT_READ_DEFAULT_LIMIT : request.limit;
  if (!counted || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > CHAT_CONTEXT_READ_MAX_LIMIT) {
    return invalid(`The counts must be whole numbers (limit 1 to ${CHAT_CONTEXT_READ_MAX_LIMIT}, messagesBefore and messagesAfter up to ${CHAT_READ_AROUND_MAX}).`);
  }
  const messageId = typeof request.messageId === "string" && request.messageId.trim() ? request.messageId.trim() : undefined;
  const threadId = typeof request.threadId === "string" && request.threadId.trim() ? request.threadId.trim().slice(0, 200) : undefined;
  const detail: ChatMessageToolDetail = request.detail === "turn" || request.detail === "full" ? request.detail : "text";
  if (messageId?.includes("\u0000") || threadId?.includes("\u0000")) return invalid("A value with a NUL character cannot be read.");
  const written = momentAsked(request.before);
  if (typeof written === "object") return { ok: false, error: written };

  const sql = deps.storage.sqlExecutor();
  const chat = (await sql.queryJson<{ title: string; project: string }>(
    `select title, coalesce(repo_path, '') as project from conversations where kind = 'chat' and id = ${quote(chatId)};`))[0];
  if (!chat) return { ok: false, error: { code: "access_denied", message: "There is no such chat. Search finds the chats and their ids." } };
  const inChat = `conversation_id = ${quote(chatId)}${written ? ` and ${messageSettledBeforeSql("", written)}` : ""}`;
  // A message's steps and changed files are not in what a member reads
  // unless it asks for everything: they are most of a long reply's bytes.
  const payload = detail === "full" ? "payload_json" : "json_remove(payload_json, '$.metadata.activityEvents', '$.metadata.fileChanges')";
  // At most ROW_BYTES_MAX read, as the history page is (its first row always).
  const rowsWhere = async (where: string, order: "asc" | "desc", count: number): Promise<Row[]> => {
    const text = await sql.queryText(`select json_array(sequence, json(body)) from (
        select sequence, body, row_number() over (order by sequence ${order}) as position,
          sum(length(cast(body as blob))) over (order by sequence ${order} rows unbounded preceding) as bytes_through
        from (select sequence, ${payload} as body from conversation_messages
          where ${inChat} and json_valid(payload_json) and ${where} order by sequence ${order} limit ${count})
      ) where position = 1 or bytes_through <= ${ROW_BYTES_MAX} order by sequence ${order};`);
    return text.split("\n").filter(Boolean).map((line) => {
      const [sequence, message] = JSON.parse(line) as [number, ChatMessage];
      return { sequence, message };
    });
  };
  const readable = (rows: Row[]): Row[] => rows.filter((row) => !isUserOnlyMessage(row.message));
  const total = Number((await sql.queryJson<{ total: number }>(`select count(*) as total from conversation_messages where ${inChat};`))[0]?.total ?? 0);

  let candidates: Row[];
  let anchor: number;
  let filters = "";
  let matching = total;
  if (messageId) {
    const hit = (await sql.queryJson<{ sequence: number }>(`select sequence from conversation_messages where ${inChat} and message_id = ${quote(messageId)};`))[0];
    const own = hit ? readable(await rowsWhere(`sequence = ${hit.sequence}`, "asc", 1)) : [];
    if (!own.length) candidates = [];
    else {
      const wantBefore = before ?? 0;
      const wantAfter = after ?? 0;
      const earlier = wantBefore ? readable(await rowsWhere(`sequence < ${hit!.sequence}`, "desc", wantBefore + SPARE_ROWS)).slice(0, wantBefore).reverse() : [];
      const later = wantAfter ? readable(await rowsWhere(`sequence > ${hit!.sequence}`, "asc", wantAfter + SPARE_ROWS)).slice(0, wantAfter) : [];
      candidates = [...earlier, ...own, ...later];
    }
    anchor = candidates.findIndex((row) => row.message.id === messageId);
    if (!(wantsAround(before, after))) matching = candidates.length;
  } else {
    const parts = [
      ...(threadId ? [`json_extract(payload_json, '$.metadata.threadId') = ${quote(threadId)}`] : []),
      ...(typeof beforeSequence === "number" ? [`sequence < ${beforeSequence}`] : []),
      ...(typeof afterSequence === "number" ? [`sequence > ${afterSequence}`] : [])
    ];
    filters = parts.length ? parts.join(" and ") : "1 = 1";
    matching = Number((await sql.queryJson<{ total: number }>(`select count(*) as total from conversation_messages where ${inChat} and ${filters};`))[0]?.total ?? 0);
    // The first `limit` after a bound, else the newest `limit`.
    const ascending = typeof afterSequence === "number";
    const read = readable(await rowsWhere(filters, ascending ? "asc" : "desc", limit + SPARE_ROWS)).slice(0, limit);
    candidates = ascending ? read : read.reverse();
    anchor = ascending ? 0 : candidates.length - 1;
  }

  // Never more than a server should send in one answer: the messages nearest
  // the one asked for are kept first (the newest of a page, the oldest after
  // a bound), and the answer says how many were left out.
  const attachmentsChat = chat.project === (member.projectPath ?? "") ? chatId : undefined;
  const shown = candidates.map((row) => withAttachmentReadHints(chatMessageForTool(written ? messageAtMoment(row.message, written) : row.message, row.sequence, detail), attachmentsChat));
  const sizes = shown.map((item) => JSON.stringify(item).length);
  let low = Math.max(0, anchor);
  let high = low;
  let used = shown.length ? sizes[low]! : 0;
  for (let grew = shown.length > 0; grew;) {
    grew = false;
    if (low > 0 && used + sizes[low - 1]! <= CHAT_READ_BYTES_MAX) { low -= 1; used += sizes[low]!; grew = true; }
    if (high < shown.length - 1 && used + sizes[high + 1]! <= CHAT_READ_BYTES_MAX) { high += 1; used += sizes[high]!; grew = true; }
  }
  const kept = candidates.slice(low, high + 1);
  const oldest = kept[0]?.sequence;
  const newest = kept[kept.length - 1]?.sequence;
  // Whether a readable message lies beyond the page (a turn-finished note
  // is not one). A run of unreadable rows as long as the spare rows counts as
  // "more": the answer must not say there is nothing when it did not look on.
  const more = async (comparison: string): Promise<boolean> => {
    const where = messageId ? "1 = 1" : filters;
    const rows = await rowsWhere(`${where} and ${comparison}`, comparison.includes("<") ? "desc" : "asc", SPARE_ROWS);
    return readable(rows).length > 0 || rows.length >= SPARE_ROWS;
  };
  const leftOut = candidates.length - kept.length;
  return {
    ok: true,
    value: {
      conversationId: chatId,
      chatTitle: chat.title,
      filters: {
        conversationId: chatId, messageId, ...(before !== undefined ? { messagesBefore: before } : {}), ...(after !== undefined ? { messagesAfter: after } : {}),
        threadId, beforeSequence, afterSequence, limit, detail, ...(written ? { before: written, beforeSettled: true } : {})
      },
      messages: shown.slice(low, high + 1),
      page: {
        ...(oldest !== undefined ? { oldestSequence: oldest } : {}),
        ...(newest !== undefined ? { newestSequence: newest } : {}),
        hasMoreBefore: oldest !== undefined && await more(`sequence < ${oldest}`),
        hasMoreAfter: newest !== undefined && await more(`sequence > ${newest}`),
        totalMessages: total,
        totalMatchingMessages: matching,
        ...(leftOut > 0 ? { leftOutForSize: leftOut } : {})
      }
    }
  };
}

/** The hints to read a message's pictures and files name the chat they are
 *  in, as the attachment tools take it (`conversationId`): they read another
 *  chat of the project as they read the member's own. Another project's
 *  chat has none: its attachments are not read across projects (not decided
 *  by the User, 2026-12-20). */
function withAttachmentReadHints(item: Record<string, unknown>, chatId: string | undefined): Record<string, unknown> {
  const hint = (list: unknown): unknown => Array.isArray(list)
    ? list.map((entry) => {
        const { readTool, readArguments, ...record } = entry as Record<string, unknown>;
        if (!chatId || !readArguments || typeof readArguments !== "object") return chatId ? { ...record, readTool, readArguments } : record;
        return { ...record, readTool, readArguments: { ...(readArguments as Record<string, unknown>), conversationId: chatId } };
      })
    : list;
  return {
    ...item,
    ...(item.imageAttachments ? { imageAttachments: hint(item.imageAttachments) } : {}),
    ...(item.fileAttachments ? { fileAttachments: hint(item.fileAttachments) } : {})
  };
}

function wantsAround(before: number | undefined, after: number | undefined): boolean {
  return (before ?? 0) > 0 || (after ?? 0) > 0;
}

