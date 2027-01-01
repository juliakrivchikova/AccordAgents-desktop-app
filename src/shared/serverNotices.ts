import { crossChatOfMessage, crossChatUserText } from "./crossChat";
import { paperNoticeOf } from "./paperNotices";
import { taskCardNoticeOf } from "./taskCards";
import { taskNoticeOfMessage, taskNoticeUserText } from "./tasks";
import type { ChatMessage } from "./types";

/**
 * The member a message the User's server wrote into a chat is for, with the
 * turn that wakes it there: a task's notice (shared/tasks.ts), a message from
 * another chat (shared/crossChat.ts) or a paper's notice (shared/paperNotices.ts). It is part of that member's
 * session, and waits for it as the User's message does.
 */
export function noticedParticipantId(message: Pick<ChatMessage, "role" | "metadata">): string | undefined {
  if (message.role !== "system") return undefined;
  const { taskNotice, crossChat, paperNotice } = message.metadata ?? {};
  return (taskNotice ?? crossChat ?? paperNotice)?.participantId;
}

/** Whether a server wrote this message for a member: a device never makes one,
 *  and a chat that moves to another server keeps it as a server's. */
export function isServerNotice(message: Pick<ChatMessage, "role" | "metadata">): boolean {
  return Boolean(taskNoticeOfMessage(message) || taskCardNoticeOf(message) || crossChatOfMessage(message) || paperNoticeOf(message));
}

/** Such a message in words for the User (the phone's row, a chat's preview),
 *  without what the app tells the member in it. */
export function serverNoticeUserText(message: Pick<ChatMessage, "role" | "metadata">): string | undefined {
  const task = taskNoticeOfMessage(message);
  if (task) return taskNoticeUserText(task);
  const fromChat = crossChatOfMessage(message);
  return fromChat && crossChatUserText(fromChat);
}
