import type { StorageService } from "../../main/services/storage";
import type { MemoryResult } from "../../shared/memory";

type SqlExecutor = ReturnType<StorageService["sqlExecutor"]>;

/**
 * The chats of one project, as members read them across chats (the User,
 * 2026-12-13: within a project a member reads everything of every chat:
 * messages, attachments, documents). One chat's scope: its own project path,
 * the same for every kind of read; a chat with no project reads the chats
 * with no project.
 */
export async function projectChatOf(
  sql: SqlExecutor,
  member: { projectPath?: string },
  chatId: string
): Promise<{ title: string; project: string } | undefined> {
  const chat = (await sql.queryJson<{ title: string; project: string }>(
    `select title, coalesce(repo_path, '') as project from conversations where kind = 'chat' and id = ${quote(chatId)};`))[0];
  return chat && chat.project === (member.projectPath ?? "") ? chat : undefined;
}

/** The same words for a chat that does not exist and one of another project. */
export function projectChatNotFound(): MemoryResult<never> {
  return { ok: false, error: { code: "access_denied", message: "There is no such chat in this chat's project. Search finds the project's chats and their ids." } };
}

export function quote(value: string): string {
  if (value.includes("\u0000")) throw new Error("A value with a NUL character cannot be read.");
  return `'${value.replace(/'/g, "''")}'`;
}
