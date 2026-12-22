/**
 * The main session's turn that answers a member reads on the phone like any
 * other reply: its words between its steps, its folded step blocks and its
 * answered cards, each in place, running and finished; only its answer to the
 * member (the words after its last step or card) is the "Replied" row at the
 * end (the User, 2026-12-13: «нахера в ответ участнику писать что-то для
 * меня?»). A block made only of the question is not drawn above its own card.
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
const DREW = member("drew", { id: "p-drew" });
const BASE = Date.now() - 30 * 60_000;
const at = (seconds) => new Date(BASE + seconds * 1000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
let sequence = 0;
const step = (kind, label, detail, afterContentLength, second) => ({ id: `a${++sequence}`, sequence, kind, label, detail, createdAt: at(second), afterContentLength });

const QUESTION = (header, options) => ({ questions: [{ id: "q1", header, question: `Pick a ${header.toLowerCase()}`, options: options.map((label) => ({ label })), multiSelect: false, allowsOther: true }] });
const answered = (id, runId, trigger, second, header, pick, options) => ({
  id, conversationId: "conv-replied", requesterParticipantId: MAIN.id, requesterHandle: "main", requesterRoleConfigId: MAIN.roleConfigId,
  toolName: "app_tool_permission", capability: "permissions.request", status: "approved", summary: header,
  request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: QUESTION(header, options) },
  questionAnswers: { q1: { selected: [pick] } }, resumeContext: { runId, triggerMessageId: trigger }, createdAt: at(second), updatedAt: at(second + 2)
});
const ask = (id, second, prompt, status, extra = {}) => ({
  id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content: `@main ${prompt}`, status: "done", createdAt: at(second),
  metadata: { participantRequest: { id: `batch-${id}`, requesterParticipantId: DREW.id, requesterHandle: "drew", source: "mcp", resumeRequester: true, status: "running",
    depth: 1, createdAt: at(second), updatedAt: at(second), items: [{ targetParticipantId: MAIN.id, targetHandle: "main", prompt, status, createdAt: at(second), updatedAt: at(second), ...extra }] } }
});

const WORDS = "Checking the palette.";
const ANSWER = "Use the blue one.";
const JOINED = "It is not one of ours.";
const LIVE_WORDS = "Looking at it.";
const LIVE_ASK = "I'll ask her.";
const LIVE = `${LIVE_WORDS}\n\n${LIVE_ASK}\n\nUse the darker one.`;

test("a turn that answers a member shows its words, steps and cards, and only its answer is the Replied row", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8433, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-replied-turn-");
  const chrome = launchChrome({ port: 9593, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const finishedEvents = [step("command", "Running command", "cat palette.css", WORDS.length, 3), step("command", "AskUserQuestion", "Pick a shade", WORDS.length, 4)];
  // The question is a block of its own (words before it): its card stands for it.
  const liveEvents = [step("command", "Running command", "ls src", LIVE_WORDS.length, 42), step("tool", "AskUserQuestion", "Pick a size", LIVE_WORDS.length + 2 + LIVE_ASK.length, 44)];
  await hub.createChat("conv-replied", {
    title: "Replied", participants: [MAIN, DREW], createdAt: at(0),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [
      ask("q0", 1, "Which shade?", "answered", { replyMessageId: "r0" }),
      { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: ANSWER, status: "done", createdAt: at(2),
        metadata: { runId: "run-0", sourceMessageId: "q0", workedMs: 20_000, processingTranscript: { content: `${WORDS}\n\n${ANSWER}`, capturedAt: at(20) }, activityEvents: finishedEvents } },
      // Her message joined the turn answering drew, which went on after a
      // compaction of its own: its last reply closes drew's request too. The
      // app's line it goes on from is not sent to the phone.
      ask("q2", 22, "Add the address?", "answered", { replyMessageId: "r2" }),
      { id: "r2-first", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Looking.", status: "done", createdAt: at(23),
        metadata: { runId: "run-2", sourceMessageId: "q2", turnContinues: true } },
      { id: "u2", role: "user", content: "Whose address is it?", status: "done", createdAt: at(24), metadata: { askedParticipantIds: [MAIN.id] } },
      { id: "line2", role: "system", content: "@main goes on after the compaction it asked for.\nYour context was compacted.", status: "done", createdAt: at(26), metadata: { sourceMessageId: "u2" } },
      { id: "r2", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: JOINED, status: "done", createdAt: at(27), metadata: { runId: "run-2b", sourceMessageId: "line2" } },
      // Her message joined this one before it wrote a word to drew.
      ask("q3", 30, "Which font?", "answered", { replyMessageId: "r3" }),
      { id: "r3-first", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "done", createdAt: at(31),
        metadata: { runId: "run-3", sourceMessageId: "q3", turnContinues: true, activityEvents: [step("command", "Running command", "ls fonts", 0, 32)] } },
      { id: "u3", role: "user", content: "Keep the font.", status: "done", createdAt: at(33), metadata: { askedParticipantIds: [MAIN.id] } },
      { id: "r3", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Kept.", status: "done", createdAt: at(34), metadata: { runId: "run-3b", sourceMessageId: "u3" } },
      ask("q1", 40, "Which size?", "running"),
      { id: "r1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(41),
        metadata: { runId: "run-1", sourceMessageId: "q1" } }
    ]
  });
  for (const approval of [answered("card-shade", "run-0", "q0", 5, "Shade", "Blue", ["Blue", "Green"]), answered("card-size", "run-1", "q1", 45, "Size", "Small", ["Small", "Large"])]) {
    await hub.raiseApproval("conv-replied", { ...approval, status: "pending" }, { participantId: MAIN.id });
    await hub.settleCard("conv-replied", approval.id, { result: "applied", approval });
  }
  await hub.settle();
  await hub.progress("conv-replied", "run-1", LIVE, { participantLabel: "@main", agentProgress: { participantId: MAIN.id, messageId: "r1", activityEvents: liveEvents } });

  app = await attachApp({ port: 9593 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-replied");
  const shots = process.env.ACCORDAGENTS_QA_SHOTS;
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await app.send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(shots, name), Buffer.from(data, "base64"));
  };
  const kindOf = `(node) => node.classList.contains("control-card-answered") ? "card:" + node.dataset.cardId
    : node.classList.contains("message-live-words") ? "words:" + node.textContent.trim()
    : node.classList.contains("sessions-replies") ? "replied:" + (node.querySelector(".sessions-delegation-result")?.textContent ?? "")
    : node.classList.contains("live-steps") ? "live"
    : node.classList.contains("live-steps-run") ? "fold:" + node.querySelector(".sessions-worked-toggle").textContent.trim()
    : "?:" + node.className`;

  // --- running: words, steps, words, the card, the Replied row last --------------
  const live = `[...${row("r1")}.querySelectorAll(".message-copy > .message-content > *")].map(${kindOf})`;
  await app.waitFor(`${live}.includes("card:card-size") && ${live}.some((piece) => piece.startsWith("replied:"))`, "the running answer's turn and its Replied row", 30_000);
  assert.deepEqual(await app.evaluate(live), [`words:${LIVE_WORDS}`, "fold:1 step", `words:${LIVE_ASK}`, "card:card-size", "replied:Use the darker one."],
    "its words, its steps and its card in place; the question's own block is not drawn; the answer only in the Replied row");
  assert.doesNotMatch(await app.evaluate(`${row("r1")}.textContent`), /AskUserQuestion/, "no question step row above its card");

  // --- finished: its words, folded steps and card in "Worked for"; its answer is the Replied row ---
  const worked = `[...${row("r0")}.querySelectorAll(".sessions-worked-pieces > *")].map(${kindOf})`;
  await app.waitFor(`${worked}.includes("card:card-shade")`, "the finished answer's turn in its fold", 30_000);
  assert.deepEqual(await app.evaluate(worked), [`words:${WORDS}`, "fold:Read 1 file, ran 1 shell command", "card:card-shade"], "its words, its steps and its card");
  const content = `${row("r0")}.querySelector(".message-copy > .message-content")`;
  assert.equal(await app.evaluate(`${content}.querySelector(".sessions-replies .sessions-delegation-result")?.textContent ?? ""`), ANSWER, "the answer is the Replied row's line");
  assert.equal(await app.evaluate(`${content}.querySelector(":scope > .message-live-words, :scope > p") === null`), true, "not also as text");
  // --- her reply that closed drew's request too: whole, never a Replied row ---
  assert.equal(await app.evaluate(`${row("r2")}.querySelector(".message-copy > .message-content").textContent.trim()`), JOINED);
  assert.equal(await app.evaluate(`${row("r2")}.querySelector(".sessions-replies") === null`), true, "it answers the User");
  assert.equal(await app.evaluate(`${row("r2-first")}.querySelector(".sessions-replies") !== null`), true, "what it said to drew before her message is its Replied row");
  assert.deepEqual(await app.evaluate(`[${row("r3-first")}.querySelector(".sessions-replies") === null, ${row("r3-first")}.querySelector(".sessions-worked-toggle")?.textContent.trim()]`), [true, "Listed 1 directory"],
    "a part that wrote nothing keeps its steps, with no empty Replied row");
  await app.evaluate(`${row("r2")}.scrollIntoView({ block: "center" })`);
  await shot("phone-joined-reply.png");
  await app.evaluate(`${row("r0")}.scrollIntoView({ block: "start" })`);
  await shot("phone-replied-turn.png");
});
