/**
 * A card a member's turn asked and she answered stays inside that turn on
 * the phone, where it was asked, and the turn's work goes on under it (the
 * User, 2026-12-13: «почему отвеченные карточки внизу таймлайна?»): among a
 * running reply's words and steps, and among a finished reply's words in its
 * "Worked for" fold, never stacked at the end of the row.
 *
 * Through the real PWA against a real hub; desktop Chrome, not the installed
 * phone: supporting evidence for the phone check. With
 * ACCORDAGENTS_QA_SHOTS=<dir> it leaves screenshots there.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const require = createRequire(import.meta.url);
const chatChanges = require("../dist/main/main/services/chatChanges.js");
for (const key of ["mainSessionParticipantId", "chatView"]) {
  if (!chatChanges.SHARED_CONVERSATION_METADATA_KEYS.includes(key)) chatChanges.SHARED_CONVERSATION_METADATA_KEYS.push(key);
}

const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const BASE = Date.now() - 30 * 60_000;
const at = (seconds) => new Date(BASE + seconds * 1000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
let sequence = 0;
const step = (label, detail, afterContentLength, second) => ({ id: `a${++sequence}`, sequence, kind: "command", label, detail, createdAt: at(second), afterContentLength });

const QUESTION = (header, question, options) => ({ questions: [{ id: "q1", header, question, options: options.map((label) => ({ label })), multiSelect: false, allowsOther: true }] });
const answered = (id, runId, second, header, pick, options) => ({
  id, conversationId: "conv-cards", requesterParticipantId: MAIN.id, requesterHandle: "main", requesterRoleConfigId: MAIN.roleConfigId,
  toolName: "app_tool_permission", capability: "permissions.request", status: "approved", summary: header,
  request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: QUESTION(header, `Pick a ${header.toLowerCase()}`, options) },
  questionAnswers: { q1: { selected: [pick] } }, resumeContext: { runId, triggerMessageId: "u0" }, createdAt: at(second), updatedAt: at(second + 2)
});

const TRANSCRIPT = "First text.\n\nSecond text.\n\nDone.";
const LIVE = "Working on it.\n\nNow building.";

test("an answered card stands inside its turn where it was asked, running and finished, never at the end of the row", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8432, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-turn-cards-");
  const chrome = launchChrome({ port: 9592, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const finishedEvents = [step("Running command", "echo one", 11, 2), step("AskUserQuestion", "Pick a color", 11, 3), step("Running command", "echo two", 25, 20)];
  const liveEvents = [step("Running command", "echo three", 14, 40), step("AskUserQuestion", "Pick a size", 14, 41), step("Running command", "npm run build", LIVE.length, 60)];
  await hub.createChat("conv-cards", {
    title: "Cards", participants: [MAIN], createdAt: at(0),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [
      { id: "u0", role: "user", content: "Run the card test.", status: "done", createdAt: at(0), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Done.", status: "done", createdAt: at(1),
        metadata: { runId: "run-0", sourceMessageId: "u0", workedMs: 30_000, processingTranscript: { content: TRANSCRIPT, capturedAt: at(30) }, activityEvents: finishedEvents } },
      { id: "u1", role: "user", content: "Again, please.", status: "done", createdAt: at(35), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "r1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(36),
        metadata: { runId: "run-1", sourceMessageId: "u1" } }
    ]
  });
  // Raised on the server while they asked, settled once answered.
  for (const approval of [answered("card-color", "run-0", 5, "Color", "Red", ["Red", "Blue"]), answered("card-size", "run-1", 45, "Size", "Small", ["Small", "Large"])]) {
    await hub.raiseApproval("conv-cards", { ...approval, status: "pending" }, { participantId: MAIN.id });
    await hub.settleCard("conv-cards", approval.id, { result: "applied", approval });
  }
  await hub.settle();
  await hub.progress("conv-cards", "run-1", LIVE, { participantLabel: "@main", agentProgress: { participantId: MAIN.id, messageId: "r1", activityEvents: liveEvents } });

  app = await attachApp({ port: 9592 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-cards");
  const shots = process.env.ACCORDAGENTS_QA_SHOTS;
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(shots, name), Buffer.from(data, "base64"));
  };

  // --- running: words, steps, the card, words, the live line ----------------------
  const live = `[...${row("r1")}.querySelectorAll(".message-copy > .message-content > *")].map((node) =>
    node.classList.contains("control-card-answered") ? "card:" + node.dataset.cardId : node.classList.contains("message-live-words") ? "words:" + node.textContent.trim()
      : node.classList.contains("live-steps") ? "live" : node.classList.contains("live-steps-run") ? "steps" : "?:" + node.className)`;
  await app.waitFor(`${live}.includes("card:card-size")`, "the running reply's card among its pieces", 30_000);
  assert.deepEqual(await app.evaluate(live), ["words:Working on it.", "steps", "card:card-size", "words:Now building.", "live"],
    "the card after the step it was asked in, the work under it, the live line last");
  assert.equal(await app.evaluate(`${row("r1")}.querySelectorAll('[data-card-id="card-size"]').length`), 1, "not also at the end of the row");
  await app.evaluate(`${row("r1")}.scrollIntoView({ block: "end" })`);
  await shot("phone-running.png");

  // --- finished, closed: its words, each block folded, the card where it was asked --
  const piecesOf = `[...${row("r0")}.querySelectorAll(".sessions-worked-pieces > *")].map((node) =>
    node.classList.contains("control-card-answered") ? "card:" + node.dataset.cardId : node.classList.contains("message-live-words") ? "words:" + node.textContent.trim()
      : node.classList.contains("live-steps-run") ? "fold:" + node.querySelector(".sessions-worked-toggle").textContent.trim() + (node.classList.contains("is-open") ? ":open" : "")
      : node.classList.contains("sessions-activity") ? "steps:" + [...node.querySelectorAll(".sessions-activity-row")].map((line) => line.textContent.trim()).join("|") : "?")`;
  await app.waitFor(`${piecesOf}.includes("card:card-color")`, "the finished reply's card in its turn", 30_000);
  assert.deepEqual(await app.evaluate(piecesOf), ["words:First text.", "fold:Ran 2 shell commands", "card:card-color", "words:Second text.", "fold:Ran 1 shell command"],
    "the card stays visible where it was asked, never inside a folded block");
  assert.equal(await app.evaluate(`${row("r0")}.querySelectorAll('[data-card-id="card-color"]').length`), 1, "not also at the end of the row");
  await app.evaluate(`${row("r0")}.scrollIntoView({ block: "start" })`);
  await shot("phone-finished.png");

  // --- finished, one block opened: only that block ------------------------------------
  await app.evaluate(`${row("r0")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${piecesOf}.some((piece) => piece.endsWith(":open"))`, "the first block opened");
  assert.deepEqual(await app.evaluate(piecesOf), ["words:First text.", "fold:Ran 2 shell commands:open", "card:card-color", "words:Second text.", "fold:Ran 1 shell command"]);
  assert.equal(await app.evaluate(`${row("r0")}.querySelectorAll(".live-steps-run.is-open .sessions-activity-row").length`) > 0, true, "its rows stand under its line, in place");
  assert.equal(await app.evaluate(`${row("r0")}.querySelectorAll(".live-steps-run:not(.is-open) .sessions-activity-row").length`), 0, "the other block has none");
  await shot("phone-finished-open.png");
});
