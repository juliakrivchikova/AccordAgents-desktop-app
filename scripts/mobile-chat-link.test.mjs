/**
 * A reference to another chat on the phone, `[title](#chat:<id>)`: a chip in
 * the text, as a member's mention, that opens the chat (the User, 2026-12-24).
 * Driven through the real PWA in a browser against a real hub that holds the
 * chats the desktop published.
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
const DOTS = `${".".repeat(90)} там же.`;
const CHOICE = ["Готово.", "", "User choice:", "T: Где продолжить", "Q: В каком чате продолжить?", "O1: [Документы](#chat:conv-docs)", "O2: Здесь", "R: O1"].join("\n");

test("a message's references to chats are chips in its text that open them", { timeout: 120_000 }, async (t) => {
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
    reply(claude, "a-1", 2, "Это уже делают в чате **[Пуши](#chat:conv-push)** (*[пуши](#chat:conv-push)*), а не в [удалённом](#chat:conv-gone) и не в #chat:matrix.org. Пишется так: `[x](#chat:conv-push)`. **Итог (см. [Пуши](#chat:conv-push)).** **Там и [Пуши](#chat:conv-push)**" + DOTS),
    { id: "u-1", role: "user", content: "[Пуши](#chat:conv-push)", status: "done", createdAt: at(3) },
    // Named before its final text, and a question whose options name another chat: they are not in its text.
    reply(claude, "a-2", 4, CHOICE, { metadata: { workedMs: 9_000, processingTranscript: { content: `${EARLIER}\n\n${CHOICE}`, capturedAt: at(4) },
      activityEvents: [{ id: "s-1", sequence: 1, kind: "command", label: "Running npm test", detail: "npm test", createdAt: at(4), afterContentLength: EARLIER.length }] } }),
    { id: "s-1", role: "script", participantLabel: "Watcher", content: "Нашёл: [пуши](#chat:conv-push).", status: "done", createdAt: at(5),
      metadata: { scriptName: "Watcher", threadId: "s-1", deliveryTargets: [claude.id] } }
  ] });
  await hub.createChat("conv-docs", { title: "Документы", participants: [codex], metadata: { mainSessionParticipantId: codex.id }, messages: [] });
  app = await attachApp({ port: 9574 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-ask");

  const agentText = `document.querySelector('#message-list .message-row[data-author="agent"] .message-content')`;
  const chips = () => app.evaluate(`[...document.querySelectorAll("#message-list .chat-link button")].map((chip) => chip.textContent)`);
  await app.waitFor(`Boolean(document.querySelector("#message-list .chat-link button"))`, "a chat's chip in the text");
  const title = "Починить пуш-уведомления";
  await app.evaluate(`document.querySelector(".script-post .card-row").click()`);
  assert.deepEqual(await chips(), [title, title, title, title, title, title, title],
    "in bold and italic, in the User's words, in the words before the final text, and in a scheduled task's opened post");
  const cut = () => app.evaluate(`[...document.querySelectorAll("#message-list .chat-link button")].filter((chip) => chip.scrollWidth > chip.clientWidth).length`);
  assert.equal(await cut(), 0, "a title that fits is whole, in the User's bubble that holds only it too");
  assert.equal(await app.evaluate(`${agentText}.textContent`),
    `Это уже делают в чате ${title} (${title}), а не в удалённом и не в #chat:matrix.org. Пишется так: [x](#chat:conv-push). Итог (см. ${title}). Там и ${title}${DOTS}`);
  assert.equal(await app.evaluate(`(() => { getSelection().selectAllChildren(${agentText}); const text = getSelection().toString(); getSelection().removeAllRanges(); return text; })()`),
    await app.evaluate(`${agentText}.textContent`), "copied, the words keep their line");
  assert.deepEqual(await app.evaluate(`[...${agentText}.querySelectorAll(".chat-chip-line")].map((line) => line.textContent).filter((line) => /[(),.]/.test(line))`),
    [`(${title}),`, `${title}).`, `${title}...`], "the marks around a chip stay on its line, but not a whole row of dots");

  // Renamed on another device: the chip says the new title, cut to the text's width when it is long.
  const renamed = "Пуши на iPhone приходят с задержкой: причина, исправление и проверка на телефоне";
  await hub.changeChat("conv-push", [{ type: "conversation.updated", title: renamed }]);
  await app.waitFor(`[...document.querySelectorAll("#message-list .chat-link button")].every((chip) => chip.textContent === ${JSON.stringify(renamed)})`, "the chat's new title");
  assert.deepEqual(await app.evaluate(`[...document.querySelectorAll("#message-list .chat-link button")].filter((line) => {
    const words = line.closest(".used-card-body, .message-content").getBoundingClientRect();
    const box = line.getBoundingClientRect();
    return box.width > 0 && (box.left < words.left - 1 || box.right > words.right + 8 || words.right > innerWidth);
  }).map((line) => line.textContent)`), [], "a chip fits the text's width, but for a bracket before it");
  assert.ok(await cut() >= 4, "by cutting the title");
  assert.equal(await app.evaluate(`(() => { const surface = document.querySelector("#timeline-screen .thread-surface"); return surface.scrollWidth <= surface.clientWidth; })()`), true, "nothing scrolls sideways");

  // A tap opens it, and closes the title's menu as a tap elsewhere does.
  await app.evaluate(`document.getElementById("chat-members-toggle").click()`);
  await app.waitFor(`document.getElementById("chat-title-menu")?.hidden === false`, "the title's menu is open");
  await app.evaluate(`document.querySelector("#message-list .chat-link button").click()`);
  await app.waitFor(`document.getElementById("chat-title").textContent === ${JSON.stringify(renamed)} &&
    document.getElementById("message-list").textContent.includes("Смотрю сертификаты.")`, "the chat it refers to is open");
  assert.equal(await app.evaluate(`document.getElementById("chat-title-menu").hidden`), true, "the title's menu is closed there");
});
