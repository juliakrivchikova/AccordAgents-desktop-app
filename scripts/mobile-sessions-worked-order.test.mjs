/**
 * A finished reply's turn on the phone (the User, 2026-12-13, in her words:
 * «свернуть/развернуть должно относиться к конкретному блоку вызовов
 * инструментов между текстами»): every text stays in view, in order, and each
 * block of tool calls between them is one folded line of its own, which opens
 * and closes alone; "Worked for …" is only the duration. And the chat list's
 * time is the last message's, not the time of the last save.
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

test("a finished reply keeps every text and folds each block of tool calls on its own; a block opens and closes alone; the chat list shows the last message's time", { timeout: 240_000 }, async (t) => {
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
  await app.waitFor(`Boolean(${row("r0")}?.querySelector(".sessions-worked-label"))`, "the finished reply's Worked for");
  assert.match(await app.evaluate(`${row("r0")}.querySelector(".sessions-worked-label").textContent`), /^Worked for /);
  const pieces = `[...${row("r0")}.querySelectorAll(".sessions-worked-pieces > *")].map((node) =>
    node.classList.contains("message-live-words") ? "words:" + node.textContent.trim()
      : node.classList.contains("live-steps-run") ? "fold:" + node.querySelector(".sessions-worked-toggle").textContent.trim() + (node.classList.contains("is-open") ? ":open" : "") : "?")`;
  const stepRows = `${row("r0")}.querySelectorAll(".sessions-activity-row").length`;
  const runToggle = (index) => `${row("r0")}.querySelectorAll(".live-steps-run > .sessions-worked-toggle")[${index}].click()`;

  // --- closed: every text, each block one folded line, no tool call row -------
  await app.waitFor(`${pieces}.length === 4`, "the turn's texts and blocks");
  assert.deepEqual(await app.evaluate(pieces), ["words:First text.", "fold:Ran 1 shell command", "words:Second text.", "fold:Ran 1 shell command"], "every text, each block folded in its place");
  assert.equal(await app.evaluate(stepRows), 0, "no tool call row while closed");
  assert.equal(await app.evaluate(`${row("r0")}.querySelectorAll(".sessions-worked-toggle:not(.live-steps-run > .sessions-worked-toggle)").length`), 0, "Worked for opens nothing");
  assert.equal(await app.evaluate(`${row("r0")}.querySelector(".message-copy > .message-content")?.textContent.includes("The rate is 1.08.")`), true, "the final text is the reply's own");

  // --- one block opened: only that one ------------------------------------------
  await app.evaluate(runToggle(0));
  await app.waitFor(`${stepRows} === 1`, "the first block's step");
  assert.deepEqual(await app.evaluate(pieces), ["words:First text.", "fold:Ran 1 shell command:open", "words:Second text.", "fold:Ran 1 shell command"], "the other block stays folded");

  // --- both, then each closed alone ----------------------------------------------
  await app.evaluate(runToggle(1));
  await app.waitFor(`${stepRows} === 2`, "both blocks open");
  await app.evaluate(runToggle(0));
  await app.waitFor(`${stepRows} === 1 && ${pieces}.length === 4`, "the first closed alone");
  assert.deepEqual(await app.evaluate(pieces), ["words:First text.", "fold:Ran 1 shell command", "words:Second text.", "fold:Ran 1 shell command:open"]);
});
