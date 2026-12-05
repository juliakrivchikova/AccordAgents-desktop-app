/**
 * What the phone knows about chats it has not read page by page, in the real
 * PWA paired with a real hub (the User's own server).
 *
 * The phone reads a chat's pages only while that chat is open; everything
 * else it learns from the server's chat list. Two things went wrong with that
 * once the relay was gone:
 *  - a chat opened and left before its first page arrived was marked unread
 *    when the page landed, though the User had just opened it;
 *  - a notification about a reply in a chat the phone never opened led
 *    nowhere (then to an empty Activity list; Activity is gone since
 *    2026-12-03). The server's notice names the message, and its thread,
 *    and the tap opens the chat on it.
 *
 * Desktop Chrome, not the installed phone: supporting evidence for the phone
 * check, not a stand-in for it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { attachApp, launchChrome, member, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const DREW = member("drew");
const TAYLOR = member("taylor");
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const reply = (id, author, content, minutes, extra = {}) => ({
  id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: minutesAgo(minutes), ...extra
});
const unreadIds = `JSON.parse(localStorage.getItem("accordagents.mobile.unreadConversationIds.v1") || "[]")`;
const timelineReads = (hub, conversationId) => hub.requests.filter((request) =>
  request.path === "/v1/phone/timeline" && request.query.conversationId === conversationId);

test("a chat opened and left before its first page arrives is not marked unread", { timeout: 120_000 }, async () => {
  const CHAT = "chat-open-leave";
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8321, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-open-leave-");
  const chrome = launchChrome({ port: 9461, profile, url: `${site.origin}/` });
  let app;
  try {
    await hub.createChat(CHAT, { title: "Open and leave", participants: [DREW], createdAt: minutesAgo(30), messages: [
      { id: "u1", role: "user", content: "@drew how is it going?", status: "done", createdAt: minutesAgo(12) },
      reply("d1", DREW, "Done: the build is green.", 10)
    ] });
    app = await attachApp({ port: 9461 });
    await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
    await hub.quiet();

    // The server is slow with this chat's page: the User opens the chat and
    // goes back before it arrives.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    hub.setGate(async (request) => {
      if (request.path === "/v1/phone/timeline" && request.query.conversationId === CHAT) await held;
      return undefined;
    });
    await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id=${JSON.stringify(CHAT)}]').click()`);
    await app.waitFor(`document.getElementById("timeline-screen").classList.contains("is-active")`, "the chat opened");
    for (let i = 0; i < 50 && timelineReads(hub, CHAT).length === 0; i += 1) await sleep(100);
    assert.equal(timelineReads(hub, CHAT).length, 1, "opening the chat asked for its page");
    await app.evaluate(`document.getElementById("back-to-chats").click()`);
    await app.waitFor(`!document.getElementById("timeline-screen").classList.contains("is-active")`, "back on the list");
    release();
    hub.setGate(undefined);
    for (let i = 0; i < 50 && !timelineReads(hub, CHAT)[0].doneAt; i += 1) await sleep(100);
    assert.ok(timelineReads(hub, CHAT)[0].doneAt, "the page arrived after the User left");
    // The page was taken in: its rows stored, and whether it was news decided.
    await app.waitFor(`(window.__relayDebug || []).some((entry) => entry.event === "timeline-page" && entry.conversationId === ${JSON.stringify(CHAT)} && entry.opening && entry.changed > 0)`,
      "the page was taken in after the User left");
    assert.equal(await app.evaluate(`AccordAgentsMobile.listTimelineEntries(${JSON.stringify(CHAT)}).then((rows) => rows.some((row) => row.content === "Done: the build is green."))`),
      true, "the page's rows were stored");
    assert.deepEqual(await app.evaluate(unreadIds), [], "the chat the User just opened is not unread");
    assert.equal(await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id=${JSON.stringify(CHAT)}]').dataset.unread || ""`), "",
      "and its row in the list has no dot");
  } finally {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("a tapped notification opens its chat on the reply, in its thread, archived too; a deleted chat's lands on the chats", { timeout: 120_000 }, async (t) => {
  const CHAT = "chat-never-opened-reply";
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8323, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-all-chats-");
  const chrome = launchChrome({ port: 9463, profile, url: `${site.origin}/`, width: 390, height: 640 });
  let app;
  try {
    const earlier = Array.from({ length: 12 }, (_, i) => reply(`fe${i}`, DREW, `Earlier note ${i}: long enough to take a line or two on a phone screen.`, 30 - i));
    await hub.createChat(CHAT, { title: "Release notes", participants: [DREW], createdAt: minutesAgo(40), messages: [
      { id: "fu1", role: "user", content: "@drew write the release notes", status: "done", createdAt: minutesAgo(35) },
      ...earlier
    ] });
    app = await attachApp({ port: 9463 });
    await pairPage(app, { hub, siteOrigin: site.origin });
    await hub.quiet();

    // A member replies while the phone is not looking, then posts more under
    // it. The server rings the reply with the message it is about.
    await hub.addMessages(CHAT, [reply("fd2", DREW, "One more: the changelog link is fixed.", 3)]);
    await hub.addMessages(CHAT, Array.from({ length: 8 }, (_, i) => reply(`fl${i}`, DREW, `Later note ${i}: also long enough to take a line or two.`, 2 - i * 0.1)));
    await hub.quiet();
    const notices = await hub.storage.hub().notices(0, 50);
    const rung = notices.find((notice) => notice.kind === "reply" && notice.messageId === "fd2");
    assert.ok(rung, `the server's notice names the reply: ${JSON.stringify(notices.map((notice) => [notice.kind, notice.messageId]))}`);

    // The User taps it with the app closed: the worker opens the app on the
    // chat and the message the notice named.
    await app.send("Page.navigate", { url: `${site.origin}/?open=${CHAT}&message=${rung.messageId}` });
    const replyRow = `document.querySelector('#message-list .message-row[data-thread-root="fd2"]')`;
    await app.waitFor(`document.readyState === "complete" && document.getElementById("timeline-screen").classList.contains("is-active") &&
      document.getElementById("message-list").dataset.conversationId === ${JSON.stringify(CHAT)} &&
      Boolean(${replyRow}) && ${replyRow}.classList.contains("message-focused")`, "the chat opens on the reply, marked", 20_000);
    await sleep(800);
    const placed = await app.evaluate(`(() => {
      const surface = document.querySelector("#timeline-screen .thread-surface");
      const row = ${replyRow}.getBoundingClientRect();
      const box = surface.getBoundingClientRect();
      return { top: Math.round(row.top - box.top), bottom: Math.round(row.bottom - box.top), height: Math.round(box.height),
        fromEnd: Math.round(surface.scrollHeight - surface.scrollTop - surface.clientHeight) };
    })()`);
    t.diagnostic(`reply placed: ${JSON.stringify(placed)}`);
    assert.ok(placed.top >= 0 && placed.bottom <= placed.height, `the reply is on screen: ${JSON.stringify(placed)}`);
    assert.ok(placed.fromEnd > 0, `the chat is not just left at its end: ${JSON.stringify(placed)}`);
    assert.equal(await app.evaluate(`["open", "message", "thread"].some((key) => new URLSearchParams(location.search).has(key))`), false, "the launch is used once");

    // The same chat open with a member's live reply over it: a tap on a
    // notification about that chat lands on its message, not behind the
    // live reply.
    await hub.addMessages(CHAT, [{ id: "fr1", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "Checking the links now.",
      status: "pending", createdAt: minutesAgo(0), metadata: { runId: "run-drew-links" } }]);
    await app.waitFor(`Boolean(document.querySelector('#message-list .message-row[data-streamable="1"]'))`, "the live reply in the chat", 20_000);
    await app.evaluate(`document.querySelector('#message-list .message-row[data-streamable="1"]').click()`);
    await app.waitFor(`!document.getElementById("stream-view").hidden`, "the live reply opened over the chat", 20_000);
    await app.evaluate(`AccordAgentsMobile.openChatFromNotification(${JSON.stringify({ conversationId: CHAT, messageId: "fd2" })})`);
    await app.waitFor(`document.getElementById("stream-view").hidden && document.getElementById("timeline-screen").classList.contains("is-active") &&
      Boolean(${replyRow}) && ${replyRow}.classList.contains("message-focused")`, "the reply, with the live reply closed", 20_000);
    await hub.updateMessages(CHAT, [{ id: "fr1", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "Links checked.",
      status: "done", createdAt: minutesAgo(0), metadata: { runId: "run-drew-links" } }]);

    // A reply in a thread: the notice names its thread, and a tap while the
    // app is open (the worker tells the page) opens the thread on it.
    await app.evaluate(`document.getElementById("back-to-chats").click()`);
    await app.waitFor(`!document.getElementById("timeline-screen").classList.contains("is-active")`, "back on the list");
    await hub.addMessages(CHAT, [reply("ft1", DREW, "In the thread: the notes are linked from the release.", 0, { metadata: { chatThreadRootId: "fu1" } })]);
    await hub.quiet();
    const threaded = (await hub.storage.hub().notices(0, 50)).find((notice) => notice.kind === "reply" && notice.messageId === "ft1");
    assert.equal(threaded?.threadRootId, "fu1", "the server's notice names the reply's thread");
    await app.evaluate(`AccordAgentsMobile.openChatFromNotification(${JSON.stringify({ conversationId: CHAT, messageId: "ft1", threadRootId: "fu1" })})`);
    await app.waitFor(`document.getElementById("timeline-screen").classList.contains("is-active") &&
      sessionStorage.getItem("accordagents.mobile.openThreadRootId.v1") === "fu1" &&
      [...document.querySelectorAll("#message-list .message-row.message-focused")].some((row) => row.textContent.includes("In the thread: the notes are linked"))`,
      "the thread opens on the reply, marked", 20_000);

    // The chat was archived before the tap: it opens, archived, with the
    // reply the notification was about (the User's choice, 2026-12-03).
    await hub.addMessages(CHAT, [reply("fz1", DREW, "Last word before the archive.", 0)]);
    await hub.changeChat(CHAT, [{ type: "conversation.updated", metadata: { archived: true } }]);
    await hub.quiet();
    await app.evaluate(`document.getElementById("back-to-chats").click()`);
    await app.waitFor(`!document.getElementById("timeline-screen").classList.contains("is-active")`, "back on the list");
    await app.send("Page.navigate", { url: `${site.origin}/?open=${CHAT}&message=fz1` });
    await app.waitFor(`document.readyState === "complete" && document.getElementById("timeline-screen").classList.contains("is-active") &&
      document.getElementById("connection-state").textContent === "Archived" &&
      [...document.querySelectorAll("#message-list .message-row.message-focused")].some((row) => row.textContent.includes("Last word before the archive."))`,
      "the archived chat opens on the reply, saying it is archived", 20_000);

    // The chat was deleted before the tap: the server has no such chat, and
    // the tap lands on the chats rather than on an empty chat.
    await app.send("Page.navigate", { url: `${site.origin}/?open=chat-deleted-since&message=gone-1` });
    await app.waitFor(`document.readyState === "complete" && document.getElementById("chats-screen").classList.contains("is-active") &&
      !document.getElementById("timeline-screen").classList.contains("is-active") &&
      localStorage.getItem("accordagents.mobile.activeConversationId.v1") === null`, "the chats, for a chat the server no longer has", 20_000);
    assert.ok(timelineReads(hub, "chat-deleted-since").length > 0, "the server was asked for it");
    // The same tap while the app is open.
    await app.evaluate(`AccordAgentsMobile.openChatFromNotification({ conversationId: "chat-deleted-since", messageId: "gone-1" })`);
    await app.waitFor(`document.getElementById("chats-screen").classList.contains("is-active") &&
      !document.getElementById("timeline-screen").classList.contains("is-active") &&
      localStorage.getItem("accordagents.mobile.activeConversationId.v1") === null`, "the chats again", 20_000);
  } finally {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true });
  }
});
