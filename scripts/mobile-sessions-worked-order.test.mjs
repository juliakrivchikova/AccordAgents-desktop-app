/**
 * A finished reply's "Worked for …" fold on the phone (the User, 2026-12-13,
 * in her words: «схлопываться должны вызовы инструментов между текстами»):
 * closed, every text of the turn stays in view, in order, and only the tool
 * calls are folded; opened, the steps stand between the texts. And the chat
 * list's time is the last message's, not the time of the last save.
 *
 * Through the real PWA against a real hub; desktop Chrome, not the installed
 * phone: supporting evidence for the phone check, not a stand-in for it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const require = createRequire(import.meta.url);
const chatChanges = require("../dist/main/main/services/chatChanges.js");
for (const key of ["mainSessionParticipantId", "chatView"]) {
  if (!chatChanges.SHARED_CONVERSATION_METADATA_KEYS.includes(key)) chatChanges.SHARED_CONVERSATION_METADATA_KEYS.push(key);
}

const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
const step = (n, label, detail, afterContentLength) => ({ id: `a${n}`, sequence: n, kind: "command", label, detail, createdAt: at(28), afterContentLength });

const TRANSCRIPT = "First text.\n\nSecond text.\n\nThe rate is 1.08.";
const messages = () => [
  { id: "u0", role: "user", content: "What is the rate?", status: "done", createdAt: at(30), metadata: { deliveryTargets: [MAIN.id] } },
  { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "The rate is 1.08.", status: "done", createdAt: at(29),
    metadata: { sourceMessageId: "u0", workedMs: 9_000, processingTranscript: { content: TRANSCRIPT, capturedAt: at(29) },
      activityEvents: [step(1, "Running npm test", "npm test", 11), step(2, "Running npm run build", "npm run build", 25)] } }
];

test("a finished reply's closed fold keeps every text and folds only the tool calls; opened, the steps stand between the texts; the chat list shows the last message's time", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8398, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-worked-order-");
  const chrome = launchChrome({ port: 9548, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-order", {
    title: "Order", participants: [MAIN], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: messages()
  });
  // Its last message is three days old; the hub saved it just now.
  await hub.createChat("conv-old", {
    title: "Old", participants: [MAIN], createdAt: at(60 * 24 * 3 + 5),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [{ id: "o0", role: "user", content: "Long ago", status: "done", createdAt: at(60 * 24 * 3), metadata: { deliveryTargets: [MAIN.id] } }]
  });
  app = await attachApp({ port: 9548 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });

  // --- the chat list's time is the last message's -----------------------------
  const timeOf = (id) => `document.querySelector('#chat-list .mobile-chat-row[data-conversation-id="${id}"] .mobile-chat-time')?.textContent`;
  await app.waitFor(`${timeOf("conv-old")} === "3d"`, "the old chat's time is its last message's, not the last save's");
  assert.match(await app.evaluate(timeOf("conv-order")), /^(\d+m)$/, "a chat with a recent message shows its minutes");

  await openChat(app, "conv-order");
  await app.waitFor(`Boolean(${row("r0")}?.querySelector(".sessions-worked-toggle"))`, "the finished reply's Worked for");
  const texts = `[...${row("r0")}.querySelectorAll(".sessions-worked-words .message-live-words")].map((node) => node.textContent.trim())`;
  const stepRows = `${row("r0")}.querySelectorAll(".sessions-activity-row").length`;

  // --- closed: every text, no tool call -----------------------------------------
  await app.waitFor(`${texts}.length === 2`, "the closed fold's texts");
  assert.deepEqual(await app.evaluate(texts), ["First text.", "Second text."], "every text before the final one, in order");
  assert.equal(await app.evaluate(stepRows), 0, "no tool call row while closed");
  assert.equal(await app.evaluate(`${row("r0")}.querySelector(".message-copy > .message-content")?.textContent.includes("The rate is 1.08.")`), true, "the final text is the reply's own");

  // --- opened: the steps stand between the texts --------------------------------
  await app.evaluate(`${row("r0")}.querySelector(".sessions-worked-toggle").click()`);
  await app.waitFor(`${stepRows} === 2`, "the opened fold's steps");
  assert.deepEqual(await app.evaluate(`[...${row("r0")}.querySelectorAll(".sessions-worked-pieces > *")].map((node) =>
    node.classList.contains("message-live-words") ? "words:" + node.textContent.trim() : node.classList.contains("sessions-activity") ? "steps:" + node.querySelectorAll(".sessions-activity-row").length : "?")`),
  ["words:First text.", "steps:1", "words:Second text.", "steps:1"], "texts and steps interleaved, as they came");

  // --- closed again ------------------------------------------------------------
  await app.evaluate(`${row("r0")}.querySelector(".sessions-worked-toggle").click()`);
  await app.waitFor(`${stepRows} === 0 && ${texts}.length === 2`, "closed again: the texts stay, the steps go");
});
