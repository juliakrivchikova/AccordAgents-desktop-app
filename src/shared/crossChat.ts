/**
 * Messages between chats of one project, and chats a main session starts
 * (docs/cross-chat-messages.md). Both are written by the User's server, so a
 * member on the computer and one on a cloud machine send and get them the
 * same way, whichever device is on.
 */
import type { ChatParticipant } from "./types";
import { URGENT_ALERT_SERVER_WRITER } from "./urgentAlerts";

export const HUB_CROSS_CHAT_PATH = "/v3/cross-chat";

/** A message to a member of another chat, and a new chat's first message. */
export const CROSS_CHAT_TEXT_MAX_CHARS = 16_000;
/** Messages between chats that wake each other in a row, each sent in the
 *  turn the one before it woke: two members answering each other stop here. */
export const CROSS_CHAT_CHAIN_MAX = 10;
/** How often one member wakes one member of another chat in an hour. */
export const CROSS_CHAT_WAKES_PER_HOUR = 60;
/** Chats one member starts in an hour. */
export const CROSS_CHAT_NEW_CHATS_PER_HOUR = 20;
/** Chats that start one another in a row, each from the first message of
 *  the one before it. */
export const CROSS_CHAT_NEW_CHAT_DEPTH = 3;

/** What the server writes into a member's chat for a member of another chat:
 *  the message that wakes it (ChatMessage metadata `crossChat`, written only
 *  by the server). */
export interface CrossChatNotice {
  /** The member it is for. */
  participantId: string;
  /** Who sent it, as "@handle", and its chat. */
  by: string;
  fromParticipantId: string;
  fromChatId: string;
  fromChatTitle?: string;
  text: string;
  /** Messages between chats in a row up to this one (1: the first). */
  chain: number;
  /** The first message of a chat its sender started; how many chats started
   *  one another in a row up to this one. */
  newChatDepth?: number;
}

/** One signed request to the server, for the member that makes it. */
export type HubCrossChatRequest = {
  conversationId: string;
  participantId: string;
  requestId: string;
  /** The message that woke the member for this turn: what a row of messages
   *  is counted from, read from the server's own copy. */
  triggerMessageId?: string;
  /** The message the turn's requests between members began with
   *  (ChatParticipantRequestBatch.chainRootId), when an answer resumed it. */
  chainRootId?: string;
} & (
  | { action: "message"; chatId: string; /** Its handle; its chat's main session when absent. */ member?: string; text: string }
  | { action: "create"; title: string; text: string; /** The new chat's main session, as the sender's device made it. */ mainSession: ChatParticipant }
);

export type CrossChatErrorCode = "invalid_request" | "access_denied" | "not_found" | "not_delivered" | "limit" | "server_unavailable";

export interface CrossChatError {
  code: CrossChatErrorCode;
  message: string;
}

export type CrossChatResult<T> = { ok: true; value: T } | { ok: false; error: CrossChatError };

/** A message that reached its chat, and who it wakes there. */
export interface CrossChatDelivered {
  chatId: string;
  chatTitle: string;
  member: string;
  messageId: string;
  /** The device its member runs on is not connected to the server now: the
   *  member gets the message when it is back. */
  waitsFor?: "computer" | "machine";
}

/** The message between chats a chat's message carries, only as the server
 *  wrote it (storedMessage strips one a device made). */
export function crossChatOfMessage(message: { role?: string; metadata?: { serverWriter?: unknown; crossChat?: unknown } }): CrossChatNotice | undefined {
  if (message.role !== "system" || message.metadata?.serverWriter !== URGENT_ALERT_SERVER_WRITER) return undefined;
  const notice = message.metadata.crossChat as CrossChatNotice | undefined;
  if (!notice || typeof notice !== "object" || typeof notice.participantId !== "string" || typeof notice.fromChatId !== "string" ||
    typeof notice.by !== "string" || typeof notice.text !== "string") return undefined;
  return notice;
}

/** Who a message from another chat is from, as its card and the phone say it. */
export function crossChatFrom(notice: Pick<CrossChatNotice, "by" | "fromChatTitle">): string {
  return notice.fromChatTitle ? `${notice.by} in “${notice.fromChatTitle}”` : `${notice.by} in another chat`;
}

/** The message in words for the User (the phone's row, a chat's preview). */
export function crossChatUserText(notice: CrossChatNotice): string {
  return `Message from ${crossChatFrom(notice)}:\n\n${notice.text}`;
}
