import { activeChatRecord, syncHeaderSpacer } from "../members/membersSheet.js";
import { chatMembers } from "../members/mentions.js";
import { forkFromItem, forkMenuKey, forkToNewChatState, readForkPlan, renderTitleMenuFork } from "./forkToNewChat.js";
import { chatViewOf, openMemberSessionId, sessionsMainSessionIdOf, sessionsStateState } from "./sessionsState.js";

export const titleMenuState = {
  chatTitleMenuOpen: false
};

/** The chat header's menu under the title (the sessions view has one, a
 *  chat made before main sessions none). */
export function renderChatHeaderMenu(conversationId, chat) {
  renderChatTitleMenu(conversationId ? chat : undefined);
  syncHeaderSpacer();
}

/** What the title's menu holds in the sessions view: on the main timeline
 *  Fork to new chat for the main session; on a
 *  member's own screen Fork to new chat for that member, as the computer
 *  offers it in the member's … menu (a removed member's session reads
 *  only; an Accord's screen has no menu). */
export function chatTitleMenuState(chat) {
  if (!chat || chatViewOf(chat) !== "sessions" || sessionsStateState.openAccordLaunchId) return { available: false, forkId: undefined };
  const open = openMemberSessionId();
  if (open && open !== chat.mainSessionParticipantId) {
    const member = chatMembers(chat).find(function (item) { return item.id === open; });
    return { available: Boolean(member), forkId: member ? member.id : undefined };
  }
  return { available: true, forkId: sessionsMainSessionIdOf(chat) };
}

/** The title's menu in the sessions view: Fork to new chat. The chevron
 *  by the title says it is there. */
export function renderChatTitleMenu(chat) {
  const state = chatTitleMenuState(chat);
  const available = state.available;
  const chevron = document.getElementById("chat-title-chevron");
  const menu = document.getElementById("chat-title-menu");
  const toggle = document.getElementById("chat-members-toggle");
  if (chevron && chevron.hidden === available) chevron.hidden = !available;
  if (!available) titleMenuState.chatTitleMenuOpen = false;
  if (toggle) {
    toggle.classList.toggle("has-menu", available);
    toggle.setAttribute("aria-haspopup", available ? "menu" : "dialog");
    toggle.setAttribute("aria-controls", available ? "chat-title-menu" : "members-sheet");
  }
  if (!menu) return;
  menu.hidden = !(available && titleMenuState.chatTitleMenuOpen);
  const open = openMemberSessionId();
  const label = open && chat && open !== chat.mainSessionParticipantId ? "Session" : "Chat";
  if (menu.getAttribute("aria-label") !== label) menu.setAttribute("aria-label", label);
  // Open for a member it has not read yet (the screen under it changed
  // without a tap: the chat's main session changed, say): read now.
  if (titleMenuState.chatTitleMenuOpen && available && state.forkId && (!forkToNewChatState.forkMenu || forkToNewChatState.forkMenu.key !== forkMenuKey(chat.id, state.forkId))) {
    void readForkPlan(chat, state.forkId);
  }
  renderTitleMenuFork(chat, state.forkId);
}

export function toggleChatTitleMenu(open) {
  const was = titleMenuState.chatTitleMenuOpen;
  titleMenuState.chatTitleMenuOpen = open === undefined ? !titleMenuState.chatTitleMenuOpen : open;
  const chat = activeChatRecord();
  // Opened: whether the member can be forked now is read again.
  const state = chatTitleMenuState(chat);
  // Opened: read again, whatever it said before.
  if (titleMenuState.chatTitleMenuOpen && !was && state.available && state.forkId) forkToNewChatState.forkMenu = undefined;
  renderChatTitleMenu(chat);
}

export function wireChatTitleMenu() {
  const menu = document.getElementById("chat-title-menu");
  if (!menu || menu.dataset.wired === "1") return;
  menu.dataset.wired = "1";
  menu.addEventListener("click", function (event) {
    const target = event.target instanceof Element ? event.target : null;
    const fork = target ? target.closest("#chat-title-fork") : null;
    if (fork) {
      // Disabled, it stays open: its line says why.
      forkFromItem(fork);
      return;
    }
    toggleChatTitleMenu(false);
  });
  document.addEventListener("click", function (event) {
    if (!titleMenuState.chatTitleMenuOpen || !(event.target instanceof Element)) return;
    if (event.target.closest("#chat-title-menu, #chat-members-toggle")) return;
    toggleChatTitleMenu(false);
  });
}
