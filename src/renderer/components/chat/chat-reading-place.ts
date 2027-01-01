import { returnPanelTo, type PanelScroll } from "./chat-panel-back";

/**
 * Where the User was reading a chat she left by a link in it (a paper or a
 * member of another chat, another chat): the window's Back shows that place
 * again. Opened or left in any other way, a chat opens at its newest message.
 * Kept for this window only.
 */
export interface ReadingPlace {
  /** The timeline's rows on screen, each with how far above its top edge it began: the first one
   *  still there holds the place. None at the newest message. */
  rows: ReadonlyArray<{ id: string; offset: number }>;
  /** The rows' heights as they were: the chat is laid out the same at once. */
  rowSizes: ReadonlyMap<string, number>;
  /** The oldest message on screen, in the side panel too: the chat opens with its page. */
  messageId?: string;
  panel?: PanelScroll;
}

const places = new Map<string, ReadingPlace>();
let left: { conversationId: string; place: ReadingPlace } | undefined;
let linkTo: string | undefined;
let backTo: string | undefined;

/** A link in the chat on screen opens another chat. */
export function leaveByLink(toConversationId: string): void {
  linkTo = toConversationId;
}

/** A chat leaves the screen, read at this place. */
export function chatLeft(conversationId: string, place: ReadingPlace): void {
  left = { conversationId, place };
}

/** A chat is on screen: the one before it keeps its place if a link there led here. */
export function chatShown(conversationId: string): void {
  if (left && left.conversationId !== conversationId && linkTo === conversationId) places.set(left.conversationId, left.place);
  places.delete(conversationId);
  left = linkTo = backTo = undefined;
}

/** The window's Back is about to open a chat: the message of its place, if it has one. */
export function goBackToReadingPlace(conversationId: string): string | undefined {
  const place = places.get(conversationId);
  if (!place) return undefined;
  backTo = conversationId;
  if (place.panel) returnPanelTo(conversationId, place.panel);
  return place.messageId;
}

/** Where a chat coming on screen opens: none but for the window's Back. */
export function readingPlaceToOpenAt(conversationId: string): ReadingPlace | undefined {
  return backTo === conversationId ? places.get(conversationId) : undefined;
}
