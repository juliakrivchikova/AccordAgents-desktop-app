/** A member's reference to another chat, `[title](#chat:<conversationId>)`: a
 *  chip in the text that opens it, on the desktop and on the phone
 *  (docs/cross-chat-messages.md). How the tools that give a member a chat's id
 *  say it is written: what the reference is and nothing on when to use one,
 *  which is the member's own to decide (the User, 2026-12-24). */
export const CHAT_REFERENCE_SYNTAX =
  "In a reply, [title](#chat:<conversationId>) refers to a chat: User sees that chat's title there as a link that opens it.";
