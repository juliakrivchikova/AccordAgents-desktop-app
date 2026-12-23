import { crossChatOfMessage, crossChatUserText } from "./crossChat";
import { taskNoticeOfMessage, taskNoticeUserText } from "./tasks";
import type { ChatMessage } from "./types";

/**
 * The member a message the User's server wrote into a chat is for, with the
 * turn that wakes it there: a task's notice (shared/tasks.ts) or a message
 * from another chat (shared/crossChat.ts). It is part of that member's
 * session, and waits for it as the User's message does.
 */
export function noticedParticipantId(message: Pick<ChatMessage, "role" | "metadata">): string | undefined {
  if (message.role !== "system") return undefined;
  return message.metadata?.taskNotice?.participantId ?? message.metadata?.crossChat?.participantId;
}

/** Such a message in words for the User (the phone's row, a chat's preview),
 *  without what the app tells the member in it. */
export function serverNoticeUserText(message: Pick<ChatMessage, "role" | "metadata">): string | undefined {
  const task = taskNoticeOfMessage(message);
  if (task) return taskNoticeUserText(task);
  const fromChat = crossChatOfMessage(message);
  return fromChat && crossChatUserText(fromChat);
}
