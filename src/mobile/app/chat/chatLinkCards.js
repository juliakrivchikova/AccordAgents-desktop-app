import { textElement } from "../base/elements.js";
import { lineIcon } from "../base/icons.js";
import { loadChats } from "../chats/chatStore.js";
import { openConversation } from "../chats/openChat.js";
import { mobileSharedRules } from "../members/avatars.js";
import { providerLogoElement } from "../sessions/sessionsStatus.js";
import { hasWorkedOrder } from "../sessions/workedOrder.js";
import { displayedMessageText } from "../text/messageText.js";

// A speech bubble, for a chat with no main session (as the desktop's).
const CHAT_ICON_PATHS = ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"];

/** A chat this phone lists, by its id. One that is archived or deleted is
 *  not on the phone's list and cannot be opened from it. */
function listedChat(conversationId) {
  return loadChats().find(function (chat) { return chat.id === conversationId && chat.unlisted !== true; });
}

/** The chats a finished reply refers to, by the desktop's rule
 *  (shared/chatReferences.ts), but for the chat it is in. */
function linkedChatsOf(entry) {
  if (entry.author !== "agent" || entry.script || entry.status === "Running") return [];
  const texts = replyTextsOf(entry).filter(function (text) { return typeof text === "string" && text.indexOf("#chat:") >= 0; });
  const shared = mobileSharedRules();
  if (!texts.length || !shared || typeof shared.chatReferencesOf !== "function") return [];
  // As it is drawn: a control block (a question's options) is not in the text.
  return shared.chatReferencesOf(texts.map(function (text) { return displayedMessageText(text, entry.author); })).filter(function (id) { return id !== entry.conversationId; }).map(listedChat).filter(Boolean);
}

/** The texts a finished reply is drawn as (the desktop's replyTextsOf): in the
 *  sessions view the words its turn wrote earlier, then its posts and its
 *  final text, unless its "Replied" row stands for that. */
function replyTextsOf(entry) {
  const earlier = entry.presentation === "sessions" && hasWorkedOrder(entry) ? entry.workedOrder.map(function (piece) { return piece.words; }) : [];
  const posts = Array.isArray(entry.interimPosts) ? entry.interimPosts.map(function (post) { return post.content; }) : [];
  return earlier.concat(posts, entry.presentation === "sessions" && entry.replied ? [] : entry.content);
}

function mainSessionKindOf(chat) {
  const main = chat.mainSessionParticipantId && chat.members.find(function (member) { return member.id === chat.mainSessionParticipantId; });
  return main ? main.kind : "";
}

/** What the cards under a reply show; empty when it has none. */
export function chatLinksSignature(entry) {
  const chats = linkedChatsOf(entry);
  return chats.length ? JSON.stringify(chats.map(function (chat) { return [chat.id, chat.title, mainSessionKindOf(chat)]; })) : "";
}

/** One chat, in the form of a document note's card: its agent's logo, its
 *  title as it is now, and Open chat. A tap anywhere on it opens the chat. */
function chatLinkCardElement(chat) {
  const card = textElement("div", "artifact-note-card chat-link-card");
  const icon = textElement("span", "artifact-note-icon");
  const kind = mainSessionKindOf(chat);
  icon.append(kind ? providerLogoElement(kind) : lineIcon(CHAT_ICON_PATHS, 20));
  const text = textElement("div", "artifact-note-text");
  text.append(textElement("div", "artifact-note-title", chat.title), textElement("div", "artifact-note-meta", "Chat"));
  const open = textElement("button", "chat-link-open", "Open chat");
  open.type = "button";
  open.setAttribute("aria-label", "Open chat " + chat.title);
  card.append(icon, text, open);
  card.addEventListener("click", function (event) {
    // Not a tap on the message, which opens its thread in the classic view.
    event.stopPropagation();
    void openConversation(chat.id);
  });
  return card;
}

/** A reply's cards, right under its words, drawn again only when they change. */
export function syncChatLinkCards(copy, content, entry) {
  const existing = Array.from(copy.children).find(function (child) { return child.classList.contains("chat-link-cards"); });
  const signature = chatLinksSignature(entry);
  if (existing && existing.dataset.signature === signature) {
    if (content.nextSibling !== existing) content.after(existing);
    return;
  }
  existing?.remove();
  if (!signature) return;
  const node = textElement("div", "chat-link-cards");
  node.dataset.signature = signature;
  node.append(...linkedChatsOf(entry).map(chatLinkCardElement));
  content.after(node);
}
