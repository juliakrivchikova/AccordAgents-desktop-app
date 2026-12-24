import { ArtifactService } from "../../main/services/artifacts";
import { ArtifactStore } from "../../main/services/artifactStore";
import type { StorageService } from "../../main/services/storage";
import { artifactMembersForConversation } from "../../shared/artifacts";
import { CHAT_ARTIFACT_TEXT_MAX, type ChatArtifactsRequest, type MemoryResult } from "../../shared/memory";
import type { ArtifactDiffResult, ArtifactReadResult, ArtifactResult, Conversation } from "../../shared/types";
import { projectChatNotFound, projectChatOf } from "./projectChatScope";

export interface ProjectChatArtifactsDeps {
  storage: StorageService;
}

/** Who reads a document of another chat: not a member of it, so what the
 *  chat's members agreed to keep among themselves stays among them (a draft
 *  nobody shared with this reader), and what is published is read. The name
 *  cannot be a handle (a handle has no tilde), so it never is a member's. */
export const PROJECT_READER = "~project-reader";

/**
 * Documents of another chat of a member's project (the User, 2026-12-13:
 * everything of every chat of the project is readable): list, read (a version,
 * its history) and compare. Reading only. The rules of reading are the
 * documents' own (ArtifactService), applied to a reader who is no member of
 * the chat, so a draft collected for the chat's members is not opened to the
 * project, and the User's own access to everything is not lent to a member.
 * One document's text is given up to CHAT_ARTIFACT_TEXT_MAX bytes.
 */
interface Reader {
  rules: ArtifactService;
  ready: Promise<void>;
}

/** One reader per server storage: its tables are set up once, not on every read. */
const readers = new WeakMap<StorageService, Reader>();

function readerFor(storage: StorageService): Reader {
  let reader = readers.get(storage);
  if (!reader) {
    const sql = storage.sqlExecutor();
    const store = new ArtifactStore(sql.path, "sqlite3", sql);
    const rules = new ArtifactService({
      store,
      getMembers: async (conversationId) => {
        const opened = await storage.openConversation(conversationId, 1);
        const conversation: Conversation | undefined = opened?.conversation.kind === "chat" ? opened.conversation : undefined;
        return conversation ? [...artifactMembersForConversation(conversation), PROJECT_READER] : undefined;
      }
    });
    const made = { rules, ready: store.init() };
    reader = made;
    readers.set(storage, made);
    made.ready.catch(() => readers.delete(storage));
  }
  return reader;
}

export async function readProjectChatArtifacts(
  deps: ProjectChatArtifactsDeps,
  member: { conversationId: string; projectPath?: string },
  request: Partial<ChatArtifactsRequest>
): Promise<MemoryResult<unknown>> {
  const chatId = request.chatId;
  if (typeof chatId !== "string" || !chatId.trim() || chatId.length > 200 || chatId.includes("\u0000")) {
    return { ok: false, error: { code: "invalid_request", message: "Give chatId: the chat to read." } };
  }
  if (request.op !== "list" && request.op !== "read" && request.op !== "diff") {
    return { ok: false, error: { code: "invalid_request", message: "op must be list, read or diff." } };
  }
  const chat = await projectChatOf(deps.storage.sqlExecutor(), member, chatId);
  if (!chat) return projectChatNotFound();
  const { rules, ready } = readerFor(deps.storage);
  await ready;
  const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : undefined;
  const ref = { conversationId: chatId, artifactId: text(request.artifactId), name: text(request.name) };
  const asResult = (result: ArtifactResult<unknown>): MemoryResult<unknown> => result.ok
    ? { ok: true, value: { conversationId: chatId, chatTitle: chat.title, result: result.value } }
    : { ok: false, error: { code: result.error.code === "not_found" ? "not_found" : result.error.code === "invalid_request" ? "invalid_request" : "access_denied", message: result.error.message } };
  if (request.op === "list") return asResult(await rules.list(PROJECT_READER, chatId));
  if (request.op === "diff") {
    const diff = await rules.diff(PROJECT_READER, { ...ref, fromVersion: Number(request.fromVersion), toVersion: Number(request.toVersion) });
    return asResult(diff.ok ? { ok: true as const, value: boundedDiff(diff.value) } : diff);
  }
  const read = await rules.read(PROJECT_READER, {
    ...ref, version: typeof request.version === "number" ? request.version : undefined, includeHistory: request.includeHistory === true
  });
  return asResult(read.ok ? { ok: true as const, value: boundedRead(read.value) } : read);
}

/** A version's text or a diff, then the rationale, cut to what one answer
 *  holds (in bytes, as a read of messages is), saying so. */
function bounded(text: string, rationale = ""): { text: string; rationale?: string; truncated?: { bytes: number; kept: number } } {
  const bytes = Buffer.byteLength(text) + Buffer.byteLength(rationale);
  if (bytes <= CHAT_ARTIFACT_TEXT_MAX) return { text, ...(rationale ? { rationale } : {}) };
  const kept = cutToBytes(text, CHAT_ARTIFACT_TEXT_MAX);
  const keptRationale = cutToBytes(rationale, CHAT_ARTIFACT_TEXT_MAX - Buffer.byteLength(kept));
  return { text: kept, ...(keptRationale ? { rationale: keptRationale } : {}), truncated: { bytes, kept: CHAT_ARTIFACT_TEXT_MAX } };
}

function boundedRead(read: ArtifactReadResult): ArtifactReadResult {
  if (read.lifecycle !== "published") return read;
  const { rationale, ...rest } = read;
  const { text: content, ...kept } = bounded(read.version.content, rationale);
  return { ...rest, version: { ...read.version, content }, ...kept };
}

function boundedDiff({ rationale, ...rest }: ArtifactDiffResult): ArtifactDiffResult {
  const { text: diff, ...kept } = bounded(rest.diff, rationale);
  return { ...rest, diff, ...kept };
}

/** The start of a text within `max` bytes, never ending in half a character. */
function cutToBytes(text: string, max: number): string {
  return Buffer.from(text).subarray(0, max).toString("utf8").replace(/\uFFFD$/, "");
}
