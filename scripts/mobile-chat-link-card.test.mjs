/**
 * A member's reference to another chat on the phone, `[title](#chat:<id>)`:
 * plain words in the text and a card under the reply that opens the chat
 * (the User, 2026-12-24). Driven through the real PWA in a browser against a
 * real hub that holds the chats the desktop published.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const at = (minute) => new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString();
const main = (handle, kind) => member(handle, { kind, roleConfigId: "main-session" });
const reply = (author, id, minute, content, extra = {}) => ({
  id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: at(minute), ...extra
});

const EARLIER = "Уже есть: [Пуши](#chat:conv-push)";
const CHOICE = ["Готово.", "", "User choice:", "T: Где продолжить", "Q: В каком чате продолжить?", "O1: [Документы](#chat:conv-docs)", "O2: Здесь", "R: O1"].join("\n");

test("a reply's references to chats are cards that open them", { timeout: 120_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-chat-link-");
  const chrome = launchChrome({ port: 9574, profile, url: `${site.origin}/`, width: 390, height: 844 });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const claude = main("claude", "claude-code");
  const codex = main("codex", "codex-cli");
  const push = { title: "Починить пуш-уведомления", participants: [codex], metadata: { mainSessionParticipantId: codex.id } };
  await hub.createChat("conv-push", { ...push, messages: [reply(codex, "p-1", 1, "Смотрю сертификаты.")] });
  await hub.createChat("conv-ask", { title: "Спросить", participants: [claude], metadata: { mainSessionParticipantId: claude.id }, messages: [
    reply(claude, "a-1", 2, "Это уже делают в чате **[Пуши](#chat:conv-push)** (*[пуши](#chat:conv-push)*), а не в [удалённом](#chat:conv-gone) и не в #chat:matrix.org. Пишется так: `[x](#chat:conv-push)`."),
    { id: "u-1", role: "user", content: "[Пуши](#chat:conv-push)", status: "done", createdAt: at(3) },
    // Named before its final text, and a question whose options name another chat: they are not in its text.
    reply(claude, "a-2", 4, CHOICE, { metadata: { workedMs: 9_000, processingTranscript: { content: `${EARLIER}\n\n${CHOICE}`, capturedAt: at(4) },
      activityEvents: [{ id: "s-1", sequence: 1, kind: "command", label: "Running npm test", detail: "npm test", createdAt: at(4), afterContentLength: EARLIER.length }] } })
  ] });
  await hub.createChat("conv-docs", { title: "Документы", participants: [codex], metadata: { mainSessionParticipantId: codex.id }, messages: [] });
  app = await attachApp({ port: 9574 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-ask");

  const cards = () => app.evaluate(`[...document.querySelectorAll("#message-list .chat-link-card")].map((card) => ({
    title: card.querySelector(".artifact-note-title").textContent, meta: card.querySelector(".artifact-note-meta").textContent,
    logo: card.querySelector(".provider-logo")?.dataset.providerKind, button: card.querySelector("button").textContent
  }))`);
  await app.waitFor(`Boolean(document.querySelector("#message-list .chat-link-card"))`, "the reply's card");
  const pushCard = { title: "Починить пуш-уведомления", meta: "Chat", logo: "codex-cli", button: "Open chat" };
  assert.deepEqual(await cards(), [pushCard, pushCard], "one under each reply");
  const text = await app.evaluate(`document.querySelector('#message-list .message-row[data-author="agent"] .message-content').textContent`);
  assert.equal(text, "Это уже делают в чате Пуши (пуши), а не в удалённом и не в #chat:matrix.org. Пишется так: [x](#chat:conv-push).");
  const box = await app.evaluate(`(() => {
    const card = document.querySelector("#message-list .chat-link-card").getBoundingClientRect();
    const words = document.querySelector('#message-list .message-row[data-author="agent"] .message-content').getBoundingClientRect();
    return { left: card.left - words.left, right: card.right - words.right, below: card.top - words.bottom };
  })()`);
  assert.ok(Math.abs(box.left) <= 1 && Math.abs(box.right) <= 1 && box.below >= 0, `the card stands under the words at their width: ${JSON.stringify(box)}`);

  // Renamed on another device: the card says the new title.
  await hub.changeChat("conv-push", [{ type: "conversation.updated", title: "Пуши на iPhone" }]);
  await app.waitFor(`document.querySelector("#message-list .chat-link-card .artifact-note-title")?.textContent === "Пуши на iPhone"`, "the chat's new title");

  // A tap anywhere on the card opens it, and closes the title's menu as a tap elsewhere does.
  await app.evaluate(`document.getElementById("chat-members-toggle").click()`);
  await app.waitFor(`document.getElementById("chat-title-menu")?.hidden === false`, "the title's menu is open");
  await app.evaluate(`document.querySelector("#message-list .chat-link-card .artifact-note-title").click()`);
  await app.waitFor(`document.getElementById("chat-title").textContent === "Пуши на iPhone" &&
    document.getElementById("message-list").textContent.includes("Смотрю сертификаты.")`, "the chat it refers to is open");
  assert.equal(await app.evaluate(`document.getElementById("chat-title-menu").hidden`), true, "the title's menu is closed there");
});
