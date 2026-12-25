import type { NoticeTarget } from "../worker/messages";

/** Where she can be. An id says which one; `messageId` only where to look in it. */
export type Place =
  | { kind: "chats" }
  | { kind: "search" }
  | { kind: "settings" }
  | { kind: "new-chat" }
  | { kind: "chat"; chatId: string; messageId?: string }
  | { kind: "thread"; chatId: string; rootId: string; messageId?: string }
  | { kind: "session"; chatId: string; memberId: string; messageId?: string }
  | { kind: "document"; chatId: string; documentId: string }
  | { kind: "accord"; chatId: string }
  | { kind: "pairing" };

/** The sheets, menus and pictures that open over a place. An area adds its own. */
export type LayerName = "chat-actions" | "chat-menu" | "members" | "model" | "model-picker" | "picture" | "project" | "request" | "requests" | "send-log";

export interface OpenLayer {
  name: LayerName;
  /** What it was opened for: a request, a chat, a picture. */
  id?: string;
}

/** Everything that is open: the root first, the top place last, and what lies over the top place. */
export interface Where {
  places: readonly Place[];
  layers: readonly OpenLayer[];
}

/** The same place, wherever in it she looks. */
export const placeKey = (place: Place): string => {
  switch (place.kind) {
    case "chats":
    case "search":
    case "settings":
    case "new-chat":
    case "pairing":
      return place.kind;
    case "chat":
    case "accord":
      return `${place.kind} ${place.chatId}`;
    case "thread":
      return `${place.kind} ${place.chatId} ${place.rootId}`;
    case "session":
      return `${place.kind} ${place.chatId} ${place.memberId}`;
    case "document":
      return `${place.kind} ${place.chatId} ${place.documentId}`;
  }
};

/** What a notification leads to; without a chat, the list. */
export const placesOf = ({ conversationId, messageId, threadRootId }: NoticeTarget): Place[] => {
  if (!conversationId) return [];
  const chat: Place = { kind: "chat", chatId: conversationId, messageId: threadRootId ?? messageId };
  return threadRootId ? [chat, { kind: "thread", chatId: conversationId, rootId: threadRootId, messageId }] : [chat];
};

const START_PARAMETERS = ["open", "message", "thread", "tab"] as const;

/** What the address of a cold start names, and the address without it: it is used once. */
export const readStart = (address: string): { places?: Place[]; address: string } => {
  const url = new URL(address);
  const [open, message, thread, tab] = START_PARAMETERS.map((name) => url.searchParams.get(name) ?? undefined);
  START_PARAMETERS.forEach((name) => url.searchParams.delete(name));
  const places = open || tab ? placesOf({ conversationId: open, messageId: message, threadRootId: thread }) : undefined;
  return { places, address: url.href };
};
