/** Where a tapped notification lands: a chat, and the message in it that it is about. Without a chat: the chat list. */
export interface NoticeTarget {
  conversationId?: string;
  messageId?: string;
  threadRootId?: string;
  /** Somebody waits there for her answer: the request opens too. */
  asks?: true;
}

/** The `tab` in the address of a start from the notification that a machine waits: New chat shows its card. */
export const MACHINE_TAB = "machine-start";

/**
 * What the push worker tells an open page. The worker takes over pages that
 * have been open since before an update, the old app among them, so these
 * stay as they are.
 */
export type WorkerMessage =
  | { type: "accord-unread-changed" }
  | { type: "accord-machine-starts" }
  | { type: "accord-open-machine-starts" }
  | ({ type: "accord-open-chat" } & NoticeTarget);
