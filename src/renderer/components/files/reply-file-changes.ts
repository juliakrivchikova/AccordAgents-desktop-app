import type { ChatFileChange, ChatFileChanges, ChatMessage } from "../../../shared/types";

/** A reply's file changes, the reply, and whether a machine made them (its files are
 *  there, not on this computer: recorded with the reply, so it holds after
 *  the member is removed or moved). undefined when the reply is not among
 *  the loaded messages or changed no file. */
export function replyFileChanges(
  messages: readonly ChatMessage[],
  messageId: string
): { changes: ChatFileChanges; cloud: boolean; message: ChatMessage } | undefined {
  const message = messages.find((candidate) => candidate.id === messageId);
  const changes = message?.metadata?.fileChanges;
  if (!message || !changes?.files.length) return undefined;
  return { changes, cloud: changes.machine !== undefined, message };
}

/** Which of a reply's files a path is. */
export function fileChangeAt(changes: ChatFileChanges, path: string): { file: ChatFileChange; index: number } | undefined {
  const index = changes.files.findIndex((file) => file.path === path);
  return index < 0 ? undefined : { file: changes.files[index]!, index };
}
