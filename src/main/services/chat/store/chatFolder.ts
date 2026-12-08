import path from "node:path";

/**
 * A chat's own folder in the app's data, `<userData>/chats/<id>/`. The app
 * keeps its files for the chat there, and a member of a chat with no project
 * (or one that may not read it) works there: the files it writes are its own.
 *
 * Every file the app keeps in a chat folder is listed here and its path built
 * with chatAppFilePath, which refuses a name not listed. The file panel opens
 * exactly these view-only and lets the User edit a member's files beside them
 * (viewOnlyFiles.ts; the User, 2026-12-08). chatFolder.test.ts fails when code
 * elsewhere builds a path into a chat folder.
 */
export const CHAT_FOLDER_APP_FILES = [
  // The chat's history as files its members read.
  "history.md",
  "history.json",
  // The chat's attached pictures and files (storage keys `attachments/<id>.<ext>`).
  "attachments/"
] as const;

export function chatFolderPath(userData: string, conversationId: string): string {
  return path.join(userData, "chats", conversationId);
}

/** The chat's history files in its folder (the folder ensureHistoryFiles writes them to). */
export function chatHistoryFiles(folder: string): { markdownPath: string; jsonPath: string } {
  return { markdownPath: path.join(folder, "history.md"), jsonPath: path.join(folder, "history.json") };
}

/** Whether `relative`, a path inside a chat folder, is one of the app's files there. */
export function isChatAppFile(relative: string): boolean {
  const segments = relative.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || segments.includes("..")) return false;
  return CHAT_FOLDER_APP_FILES.some((name) => (name.endsWith("/")
    ? segments.length > 1 && segments[0] === name.slice(0, -1)
    : segments.length === 1 && segments[0] === name));
}

/** The path of one of the app's files in a chat folder; a name not listed above is refused. */
export function chatAppFilePath(userData: string, conversationId: string, relative: string): string {
  if (!isChatAppFile(relative)) {
    throw new Error(`"${relative}" is not one of the app's files in a chat folder (CHAT_FOLDER_APP_FILES).`);
  }
  return path.join(chatFolderPath(userData, conversationId), relative);
}

/**
 * Whether `relative`, a path below the app's data folder, is a member's own
 * file in a chat folder: anything there but the app's files.
 */
export function isChatMemberFile(relative: string): boolean {
  const segments = relative.split(/[\\/]+/).filter(Boolean);
  if (segments.length < 3 || segments[0] !== "chats" || segments.includes("..")) return false;
  return !isChatAppFile(segments.slice(2).join("/"));
}
