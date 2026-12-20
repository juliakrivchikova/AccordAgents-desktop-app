import { recordRelayDebug } from "../base/bytes.js";
import { render } from "../chat/render.js";
import { renderChatList } from "../chats/chatListView.js";
import { closeChatSearch } from "../chats/chatSearch.js";
import { adoptWorkerUnread, loadChats } from "../chats/chatStore.js";
import { openConversation, selectedConversationId } from "../chats/openChat.js";
import { refreshMachineStarts } from "../cards/machineCards.js";
import { closeNewChat, newChatAfterServerAnswered, openNewChat } from "../newChat/newChatOffer.js";
import { canSync } from "../outbox/sending.js";
import { loadPairing } from "../pairing/pairing.js";
import { chatViewOf } from "../sessions/sessionsState.js";
import { leaveOpenChat, setHomeTab } from "../shell/home.js";
import { retryOutboxNow } from "./outboxRetry.js";
import { requestChatListViaRelay, requestTimelineViaRelay, startServerChanges, stopServerChanges } from "./serverChanges.js";
import { markHubNoticesSeen } from "./serverReads.js";
import { runSettlePass } from "./settledTurns.js";

// --- coming back to the app -----------------------------------------------
// iOS freezes the page in the background, and a request that was waiting
// for news when it froze is usually dead. Coming back asks the server
// straight away.

let hiddenSince;

let foregroundResyncPromise;

export function resyncAfterForeground() {
  if (foregroundResyncPromise) {
    return foregroundResyncPromise;
  }
  foregroundResyncPromise = (async function () {
    const awayMs = hiddenSince ? Date.now() - hiddenSince : 0;
    hiddenSince = undefined;
    recordRelayDebug({ event: "foreground-resync", awayMs });
    await adoptWorkerUnread();
    const pairing = loadPairing();
    if (!pairing || !canSync(pairing)) {
      await render();
      return;
    }
    // Back in front: what was missed is read from the server, and what
    // this phone still owes it goes now, the pauses between tries over.
    // Once the server answers again, New chat reads its offer if it has
    // none or if it is old (newChatAfterServerAnswered).
    await retryOutboxNow().catch(function () { return undefined; });
    await requestChatListViaRelay(pairing).then(newChatAfterServerAnswered, function () { return []; });
    const openId = selectedConversationId();
    if (openId) await requestTimelineViaRelay(pairing, openId).catch(function () { return 0; });
    startServerChanges();
    void markHubNoticesSeen();
    void refreshMachineStarts();
    await render("synced");
  })().finally(function () {
    foregroundResyncPromise = undefined;
  });
  return foregroundResyncPromise;
}

export function wireForegroundResync() {
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      hiddenSince = Date.now();
      stopServerChanges();
      return;
    }
    void resyncAfterForeground();
    void runSettlePass();
  });
  window.addEventListener("pageshow", function (event) {
    if (event.persisted) {
      void resyncAfterForeground();
    }
  });
  window.addEventListener("online", function () {
    void resyncAfterForeground();
  });
}

function idOf(value) {
  return typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : "";
}

/** Where a tapped notification lands: the chat it named, on the message it
 *  is about when the server named one (a reply, or the message a choice
 *  waits under; a permission waits at the chat's end, where it opens
 *  anyway). Back from there is the Chats list. A notification that names no
 *  chat opens the Chats list itself, where the unread chats are, and so does
 *  one about a chat the server no longer has (deleted since); an archived
 *  chat opens, archived, with what the notification was about (the User,
 *  2026-12-03). */
export function openChatFromNotification(target) {
  closeChatSearch();
  closeNewChat();
  leaveOpenChat();
  setHomeTab("chats");
  // The chats are drawn first, in this same turn (a drawing with no chat
  // open does not wait on anything): whatever was over the chat open before
  // (the live reply, an Accord, a member's session) goes with it, also when
  // the notification is about that same chat, as Back to the chats does.
  void render("synced");
  const conversationId = idOf(target && target.conversationId);
  if (!conversationId) return;
  const messageId = idOf(target.messageId);
  const threadRootId = idOf(target.threadRootId);
  const chat = loadChats().find(function (item) { return item.id === conversationId; });
  // In the sessions view a member's message is in its session, which opens
  // on it; there are no threads to open.
  const landing = !messageId ? undefined
    : chatViewOf(chat) === "sessions" ? { messageId: messageId }
      : { messageId: messageId, ...(threadRootId ? { threadRootId: threadRootId } : {}) };
  void openConversation(conversationId, {
    ...landing,
    whenGone: function () {
      leaveOpenChat();
      setHomeTab("chats");
      return render("synced");
    }
  });
}

export function wireWorkerMessages() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  navigator.serviceWorker.addEventListener("message", function (event) {
    if (event.data && event.data.type === "accord-open-chat") {
      openChatFromNotification(event.data);
    }
    // A notification tapped while an older worker still ran this page
    // named Activity, which is gone: the Chats list stands in for it. This
    // worker sends it too, for pages from before, beside accord-open-chat.
    if (event.data && event.data.type === "accord-open-activity" && event.data.opensChat !== true) {
      openChatFromNotification(undefined);
    }
    // A push counted while this page was open: fold it in now, so the chat
    // on screen is not left on the icon as unread until the next return.
    if (event.data && event.data.type === "accord-unread-changed") {
      void adoptWorkerUnread().then(renderChatList).catch(function () { return undefined; });
    }
    // A machine's start waits (a push came about it): its card is read now.
    if (event.data && event.data.type === "accord-machine-starts") void refreshMachineStarts();
    // Its notification tapped: the card stands over the open chat's composer,
    // or on New chat when no chat is open.
    if (event.data && event.data.type === "accord-open-machine-starts") {
      void refreshMachineStarts();
      if (!selectedConversationId()) void openNewChat();
    }
  });
}
