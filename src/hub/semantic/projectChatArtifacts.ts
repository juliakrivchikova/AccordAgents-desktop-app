import { ArtifactService } from "../../main/services/artifacts";
import { ArtifactStore } from "../../main/services/artifactStore";
import type { StorageService } from "../../main/services/storage";
import { artifactMembersForConversation } from "../../shared/artifacts";
import { CHAT_ARTIFACT_TEXT_MAX, type ChatArtifactsRequest, type MemoryResult } from "../../shared/memory";
import type { ArtifactReadResult, ArtifactResult, Conversation } from "../../shared/types";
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
 * One document's text is given up to CHAT_ARTIFACT_TEXT_MAX characters.
 */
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
  const sql = deps.storage.sqlExecutor();
  const chat = await projectChatOf(sql, member, chatId);
  if (!chat) return projectChatNotFound();
  const store = new ArtifactStore(sql.path, "sqlite3", sql);
  await store.init();
  const rules = new ArtifactService({
    store,
    getMembers: async (conversationId) => {
      const opened = await deps.storage.openConversation(conversationId, 1);
      const conversation: Conversation | undefined = opened?.conversation.kind === "chat" ? opened.conversation : undefined;
      return conversation ? [...artifactMembersForConversation(conversation), PROJECT_READER] : undefined;
    }
  });
  const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : undefined;
  const ref = { conversationId: chatId, artifactId: text(request.artifactId), name: text(request.name) };
  const asResult = (result: ArtifactResult<unknown>): MemoryResult<unknown> => result.ok
    ? { ok: true, value: { conversationId: chatId, chatTitle: chat.title, result: result.value } }
    : { ok: false, error: { code: result.error.code === "not_found" ? "not_found" : result.error.code === "invalid_request" ? "invalid_request" : "access_denied", message: result.error.message } };
  if (request.op === "list") return asResult(await rules.list(PROJECT_READER, chatId));
  if (request.op === "diff") {
    const diff = await rules.diff(PROJECT_READER, { ...ref, fromVersion: Number(request.fromVersion), toVersion: Number(request.toVersion) });
    return asResult(diff.ok && diff.value.diff.length > CHAT_ARTIFACT_TEXT_MAX
      ? { ok: true as const, value: { ...diff.value, diff: diff.value.diff.slice(0, CHAT_ARTIFACT_TEXT_MAX), truncated: { characters: diff.value.diff.length, kept: CHAT_ARTIFACT_TEXT_MAX } } }
      : diff);
  }
  const read = await rules.read(PROJECT_READER, {
    ...ref, version: typeof request.version === "number" ? request.version : undefined, includeHistory: request.includeHistory === true
  });
  return asResult(read.ok ? { ok: true as const, value: boundedText(read.value) } : read);
}

/** A version's text cut to what one answer holds, saying so. */
function boundedText(read: ArtifactReadResult): ArtifactReadResult {
  if (read.lifecycle !== "published" || read.version.content.length <= CHAT_ARTIFACT_TEXT_MAX) return read;
  return {
    ...read,
    version: { ...read.version, content: read.version.content.slice(0, CHAT_ARTIFACT_TEXT_MAX) },
    truncated: { characters: read.version.content.length, kept: CHAT_ARTIFACT_TEXT_MAX }
  } as ArtifactReadResult;
}
