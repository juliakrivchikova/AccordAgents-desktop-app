import { textElement } from "../base/elements.js";
import { lineIcon } from "../base/icons.js";
import { loadChats } from "../chats/chatStore.js";
import { openConversation, selectedConversationId } from "../chats/openChat.js";

// A speech bubble, as the desktop's chip has.
const CHAT_ICON_PATHS = ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"];

/** A reference to another chat in a text (messageText.js): its words, until
 *  syncChatLinks makes it the chat's chip. */
export function chatLinkElement(conversationId, words) {
  const link = textElement("span", "chat-link", words);
  link.dataset.chatLink = conversationId;
  link.dataset.words = words;
  return link;
}

/** Each reference to a chat in `root`, drawn as things stand now (the
 *  desktop's ChatLink): a chip in the form of a member's mention, with the
 *  chat's title, that opens it (the User, 2026-12-24). Only its words where
 *  there is nothing to open: the chat on screen, or one that is not on this
 *  phone's list (archived, deleted). True when any of them changed. */
export function syncChatLinks(root) {
  const links = root.querySelectorAll("[data-chat-link]");
  if (!links.length) return false;
  let changed = false;
  const here = selectedConversationId();
  const chats = new Map(loadChats().filter(function (chat) { return chat.unlisted !== true; }).map(function (chat) { return [chat.id, chat.title]; }));
  links.forEach(function (link) {
    const id = link.dataset.chatLink;
    const title = id === here ? undefined : chats.get(id);
    if (link.dataset.title === title) return;
    changed = true;
    if (title === undefined) {
      delete link.dataset.title;
      link.textContent = link.dataset.words;
      return;
    }
    link.dataset.title = title;
    link.replaceChildren(chatChip(id, title));
  });
  return changed;
}

function chatChip(id, title) {
  const chip = textElement("button", "sessions-member-chip");
  chip.type = "button";
  chip.setAttribute("aria-label", "Open chat " + title);
  chip.append(lineIcon(CHAT_ICON_PATHS, 14), textElement("span", "", title));
  // The row leaves a tap on it alone (streamView.js).
  chip.addEventListener("click", function () { void openConversation(id); });
  return chip;
}
