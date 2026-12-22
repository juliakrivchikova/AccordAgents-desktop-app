/**
 * A running reply of the sessions view on the phone (the User, 2026-11-21),
 * through the real PWA against a real hub: T3 Code's turn in progress, a
 * quiet "Working for 4s" over a hairline, then its steps folded into one
 * live line naming the step in progress, shimmering, which a tap opens to
 * one muted row per step with an outline icon by its kind (thinking, web
 * search, shell, file read, edit, other tools) and folds again (the User,
 * 2026-11-27); no Running label, no "Thinking" word, no Stop on the reply
 * (the composer's button is Stop). Live steps arrive with its progress. Once
 * done, its "Worked for …" opens to the same rows; a part of a turn her next
 * message joined folds them into "N steps". The classic view's running reply
 * has the same live line in place of "Thinking". Its words and steps come in
 * the order they were made, the live line at the bottom (the User,
 * 2026-11-28).
 *
 * Desktop Chrome, not the installed phone: supporting evidence for the phone
 * check, not a stand-in for it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const require = createRequire(import.meta.url);
const chatChanges = require("../dist/main/main/services/chatChanges.js");
const { withPickedElements } = require("../dist/main/shared/pickedElements.js");
for (const key of ["mainSessionParticipantId", "chatView"]) {
  if (!chatChanges.SHARED_CONVERSATION_METADATA_KEYS.includes(key)) chatChanges.SHARED_CONVERSATION_METADATA_KEYS.push(key);
}

const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
const step = (n, kind, label, detail) => ({ id: `a${n}`, sequence: n, kind, label, createdAt: at(1), ...(detail ? { detail } : {}) });

/** The main session on Codex: its steps are a row each. */
const CODEX_MAIN = { ...MAIN, kind: "codex-cli" };

/** The same member in a chat made before the main session (it had another
 *  role there): such a chat has the classic view only. */
const OLD_MAIN = { ...CODEX_MAIN, roleConfigId: "administrator" };
/** Messages copied into that chat, their ids, what they answer and their
 *  runs marked apart: a run id is one message's (turn-<message>-<member>),
 *  never shared by two chats, and the phone relies on that (with one run id
 *  in both chats the live words of the first never showed). */
const classicCopy = (list) => list.map((message) => ({ ...message, id: `c-${message.id}`,
  metadata: { ...message.metadata, ...(message.metadata?.sourceMessageId ? { sourceMessageId: `c-${message.metadata.sourceMessageId}` } : {}),
    ...(message.metadata?.runId ? { runId: `c-${message.metadata.runId}` } : {}) } }));
/** Back to the chat list, then into another chat. */
async function showChat(app, conversationId) {
  await app.evaluate(`document.getElementById("back-to-chats").click()`);
  await openChat(app, conversationId);
}

/** A turn as T3 Code's work log shows it. */
const WORK = [
  step(1, "tool", "Thinking", "I need the current exchange rate, so I'll run a standard web search."),
  step(2, "web", "Using web search", "EUR to USD exchange rate today"),
  // In the member's CLI's own words (cliToolActivity.ts); the others are
  // stored rows in the app's old words, which show their detail.
  step(3, "command", "Running npm test -- --grep login second line", "npm test -- --grep login\nsecond line"),
  step(4, "tool", "Reading file", "src/login.ts"),
  step(5, "file-edit", "Updating files", "src/login.css"),
  step(6, "tool", "accord_agents - app_chat_get_context (MCP)", "{}")
];
const WORK_ROWS = [
  ["thinking", "I need the current exchange rate, so I'll run a standard web search."],
  ["web", "EUR to USD exchange rate today"],
  ["shell", "Running npm test -- --grep login second line"],
  ["read", "src/login.ts"],
  ["edit", "src/login.css"],
  ["tool", "accord_agents - app_chat_get_context (MCP)"]
];

const running = (fields = {}) => ({ id: "r1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(0.2),
  ...fields, metadata: { runId: "run-main", sourceMessageId: "u1", ...(fields.metadata || {}) } });

function messages() {
  return [
    { id: "u0", role: "user", content: "What is the rate?", status: "done", createdAt: at(30), metadata: { deliveryTargets: [MAIN.id] } },
    { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "The rate is 1.08.", status: "done", createdAt: at(29),
      metadata: { sourceMessageId: "u0", workedMs: 4_000, activityEvents: WORK } },
    { id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(1), metadata: { deliveryTargets: [MAIN.id] } },
    running()
  ];
}

const rowsOf = (selector) => `[...${selector}.querySelectorAll(".sessions-activity-row:not(.live-step)")].map((node) => [node.dataset.activityKind, node.textContent, node.classList.contains("is-current") ? "current" : ""])`;
const stepRows = (selector) => `${selector}.querySelectorAll(".sessions-activity-row:not(.live-step)").length`;
/** A row's own words: its text without the live line, the folded runs and the notices drawn among them (liveOrder.js). */
const wordsOf = (selector) => `(() => { const content = ${selector}?.querySelector(".message-copy > .message-content:not(.message-interim-post)");
  if (!content) return ""; const copy = content.cloneNode(true); copy.querySelectorAll(".live-steps, .live-steps-run, .sessions-activity").forEach((node) => node.remove());
  return copy.textContent.trim(); })()`;
/** A running reply's pieces top to bottom (liveOrder.js): its folded runs, words, live line, notices and posts. */
const orderOf = (selector) => `[...${selector}.querySelector(".message-copy > .message-content:not(.message-interim-post)").children].map((node) => {
  const line = node.querySelector(".live-step");
  if (node.classList.contains("live-steps")) return "live:" + (line ? line.textContent + (line.getAttribute("aria-expanded") === "true" ? " open" : "") : "");
  if (node.classList.contains("live-steps-run")) return "fold:" + node.querySelector(".sessions-worked-toggle").textContent + (node.classList.contains("is-open") ? " open" : "");
  if (node.classList.contains("message-live-words")) return "words:" + node.textContent.trim();
  if (node.classList.contains("message-interim-post")) return "post:" + node.textContent.trim();
  if (node.classList.contains("sessions-activity")) return "notice:" + node.textContent.trim();
  return "?" + node.className; })`;
const liveLineOf = (selector) => `(() => { const line = ${selector}.querySelector(".live-step");
  return line ? [line.dataset.activityKind, line.textContent, line.classList.contains("is-current") ? "current" : "", line.getAttribute("aria-expanded")] : []; })()`;

test("a running reply on the phone: Working for, one shimmering live line naming the step in progress, which a tap opens to every step; finished, each block of its steps is one folded line that opens to the same rows", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8395, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-sessions-activity-");
  const chrome = launchChrome({ port: 9545, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-work", {
    title: "Work", participants: [CODEX_MAIN], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: messages()
  });
  await hub.createChat("conv-work-classic", { title: "Work classic", participants: [OLD_MAIN], createdAt: at(32), metadata: {}, messages: classicCopy(messages()) });
  app = await attachApp({ port: 9545 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-work");
  await app.waitFor(`Boolean(${row("r1")}?.querySelector(".sessions-working"))`, "the running reply's Working for");

  // --- before its first step: the header alone, no Thinking, no Running, no Stop
  const fresh = await app.evaluate(`(() => { const node = ${row("r1")};
    return { head: node.querySelector(".sessions-working-head").textContent, rows: node.querySelectorAll(".sessions-activity-row").length,
      text: node.innerText, stop: node.querySelectorAll(".message-stop").length,
      order: [...node.querySelector(".message-copy").children].filter((child) => child.offsetParent !== null).map((child) => child.className.split(" ")[0]),
      rule: getComputedStyle(node.querySelector(".sessions-working-head")).borderBottomWidth }; })()`);
  assert.match(fresh.head, /^Working for \d+s$/);
  assert.equal(fresh.rows, 0);
  assert.doesNotMatch(fresh.text, /Thinking|Running|is running/, "no placeholder word, no status label");
  assert.equal(fresh.stop, 0, "no Stop on the reply: the composer's button is Stop");
  assert.equal(fresh.order[0], "sessions-working", "nothing above it (no meta line)");
  assert.equal(fresh.rule, "1px", "the hairline under the header");
  assert.equal(await app.evaluate(`document.getElementById("send-button").getAttribute("aria-label")`), "Stop");

  // --- a chat in the classic view is as it was: its Thinking and its status, no sessions rows
  await showChat(app, "conv-work-classic");
  await app.waitFor(`document.querySelectorAll("#message-list .message-row.is-sessions").length === 0 && Boolean(${row("c-r1")}?.querySelector(".thinking-label"))`, "the classic timeline");
  assert.deepEqual(await app.evaluate(`[${row("c-r1")}.querySelector(".thinking-label").textContent, ${row("c-r1")}.querySelector(".message-status").textContent,
    document.querySelectorAll("#message-list .sessions-working, #message-list .sessions-activity-row").length]`), ["Thinking", "Running", 0]);
  await showChat(app, "conv-work");
  await app.waitFor(`Boolean(${row("r1")}?.querySelector(".sessions-working")) && document.querySelectorAll("#message-list .message-row.is-sessions").length > 0`, "the sessions chat again");

  // --- its steps arrive with its progress, one row each, the newest current
  // Marked once the reopened chat's own redraw has settled (a loaded machine
  // can redraw once more after it): what is checked is that the progress
  // keeps the row in place.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await app.evaluate(`${row("r1")}.__kept = true`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (await app.evaluate(`${row("r1")}.__kept === true`)) break;
  }
  await hub.progress("conv-work", "run-main", "", { participantLabel: "@main", agentProgress: { activity: "Using mcp__accord_agents__app_chat_get_context", activityEvents: WORK } });
  await app.waitFor(`Boolean(${row("r1")}.querySelector(".live-step"))`, "the live line");
  assert.deepEqual(await app.evaluate(liveLineOf(row("r1"))), ["tool", "accord_agents - app_chat_get_context (MCP)", "current", "false"], "one line: the step in progress");
  assert.equal(await app.evaluate(stepRows(row("r1"))), 0, "no row per step");
  const live = await app.evaluate(`(() => { const node = ${row("r1")};
    const current = node.querySelector(".live-step .sessions-activity-text");
    return { kept: node.__kept === true, words: ${wordsOf("node")},
      icon: node.querySelectorAll(".live-step svg.sessions-activity-icon").length, shimmer: getComputedStyle(current).animationName,
      groups: node.querySelectorAll(".chat-inline-activity-group, .thinking-label").length }; })()`);
  assert.deepEqual(live, { kept: true, words: "", icon: 1, shimmer: "thinking-transfusion", groups: 0 },
    "kept in place; the step in progress is the line, not the reply's words; its kind's outline icon; it shimmers; no boxed groups");
  // A tap opens it to every step so far, which keeps growing while open.
  await app.evaluate(`${row("r1")}.querySelector(".live-step").click()`);
  await app.waitFor(`${stepRows(row("r1"))} === 6`, "the live line open");
  assert.deepEqual(await app.evaluate(rowsOf(row("r1"))), WORK_ROWS.map((entry) => [...entry, ""]));
  assert.equal(await app.evaluate(liveLineOf(row("r1")) + "[3]"), "true");
  const MORE = [...WORK, step(7, "command", "Running npm run build", "npm run build")];
  await hub.progress("conv-work", "run-main", "", { participantLabel: "@main", agentProgress: { activity: "Running npm run build", activityEvents: MORE } });
  await app.waitFor(`${stepRows(row("r1"))} === 7`, "the open list grows");
  assert.deepEqual(await app.evaluate(liveLineOf(row("r1"))), ["shell", "Running npm run build", "current", "true"], "the newest step replaces the line");
  await app.evaluate(`${row("r1")}.querySelector(".live-step").click()`);
  await app.waitFor(`${stepRows(row("r1"))} === 0`, "a tap folds it again");

  // --- a chat in the classic view: the same live line in place of Thinking --
  await hub.progress("conv-work-classic", "c-run-main", "", { participantLabel: "@main", agentProgress: { activity: "Running npm run build", activityEvents: MORE } });
  await showChat(app, "conv-work-classic");
  await app.waitFor(`document.querySelectorAll("#message-list .message-row.is-sessions").length === 0 && Boolean(${row("c-r1")}?.querySelector(".live-step"))`, "the classic timeline's live line");
  const classic = await app.evaluate(`(() => { const node = ${row("c-r1")};
    return { line: node.querySelector(".live-step").textContent, thinking: node.querySelectorAll(".thinking-label").length,
      words: ${wordsOf("node")},
      status: node.querySelector(".message-status").textContent }; })()`);
  assert.deepEqual(classic, { line: "Running npm run build", thinking: 0, words: "", status: "Running" }, "the line says what it is doing, once");
  await app.evaluate(`${row("c-r1")}.querySelector(".live-step").click()`);
  await app.waitFor(`${stepRows(row("c-r1"))} === 7`, "the classic live line open");
  await app.evaluate(`${row("c-r1")}.querySelector(".live-step").click()`);
  await app.waitFor(`${stepRows(row("c-r1"))} === 0`, "and folded");
  // The chat changes meanwhile: its page's copy of the running reply (the
  // placeholder, no live mark) must not turn the step on the line into the
  // reply's words as well, not even until the next live copy.
  await app.evaluate(`(() => { window.__doubled = false; const node = ${row("c-r1")};
    window.__sampler = setInterval(() => { const words = node.isConnected ? node : ${row("c-r1")};
      const text = ${wordsOf("words")};
      if (text.includes("npm run build")) window.__doubled = true; }, 25); })()`);
  await hub.addMessages("conv-work-classic", [{ id: "u-aside", role: "user", content: "Noted.", status: "done", createdAt: at(0.1), metadata: { deliveryTargets: [] } }]);
  await app.waitFor(`Boolean(${row("u-aside")})`, "the chat's page with the change");
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.equal(await app.evaluate(`(() => { clearInterval(window.__sampler); return window.__doubled; })()`), false, "the step is never the reply's words too");
  assert.equal(await app.evaluate(`${row("c-r1")}.querySelector(".live-step")?.textContent`), "Running npm run build");
  // Only a notice about the run so far: Thinking, and the notice once.
  const STALLED = "@main has produced no provider output for 5 minutes.";
  await hub.progress("conv-work-classic", "c-run-main", "", { participantLabel: "@main", agentProgress: { activity: STALLED, activityEvents: [step(30, "status", STALLED)] } });
  await app.waitFor(`!${row("c-r1")}.querySelector(".live-step") && Boolean(${row("c-r1")}.querySelector(".thinking-label"))`, "Thinking with only a notice");
  assert.equal(await app.evaluate(`${row("c-r1")}.innerText.split(${JSON.stringify(STALLED)}).length - 1`), 1, "the notice once, as its row");
  await hub.progress("conv-work-classic", "c-run-main", "", { participantLabel: "@main", agentProgress: { activity: "Running npm run build", activityEvents: MORE } });
  await app.waitFor(`Boolean(${row("c-r1")}.querySelector(".live-step"))`, "the steps again");
  await showChat(app, "conv-work");
  await app.waitFor(`Boolean(${row("r1")}?.querySelector(".sessions-working")) && document.querySelectorAll("#message-list .message-row.is-sessions").length > 0`, "the sessions chat again");

  // --- its words, then done: the Worked for opens to the same rows
  await hub.progress("conv-work", "run-main", "The login form is fixed.", { participantLabel: "@main", agentProgress: { activityEvents: WORK } });
  await app.waitFor(`${row("r1")}.querySelector(".message-copy > .message-content:not(.message-interim-post)").textContent.includes("The login form is fixed.")`, "its words");
  await hub.updateMessages("conv-work", [running({ status: "done", content: "The login form is fixed.", metadata: { workedMs: 12_000, activityEvents: WORK } })]);
  await app.waitFor(`${row("r1")}?.dataset.status === "Done"`, "the reply is done");
  const done = await app.evaluate(`(() => { const node = ${row("r1")};
    return { working: node.querySelectorAll(".sessions-working").length, label: node.querySelector(".sessions-worked-label")?.textContent || "", toggle: node.querySelector(".live-steps-run > .sessions-worked-toggle")?.textContent || "",
      rows: node.querySelectorAll(".sessions-activity-row").length }; })()`);
  assert.deepEqual(done, { working: 0, label: "Worked for 12s", toggle: "6 steps", rows: 0 }, "once it is done: the duration, and its steps folded in one line of their own");
  await app.evaluate(`${row("r1")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r1")}.querySelectorAll(".sessions-activity-row").length === 6`, "the fold open");
  assert.deepEqual(await app.evaluate(rowsOf(row("r1"))), WORK_ROWS.map((entry) => [...entry, ""]), "the same rows, none shimmering");

  // --- an earlier finished reply reads the same, from the page --------------
  await app.evaluate(`${row("r0")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r0")}.querySelectorAll(".sessions-activity-row").length === 6`, "the earlier reply's fold");
  assert.equal(await app.evaluate(`${row("r0")}.querySelector(".sessions-worked-label").textContent`), "Worked for 4s");

  // --- a part of a turn her next message joined: "N steps", no Worked for --
  await app.evaluate(`${row("r0")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r0")}.querySelectorAll(".sessions-activity-row").length === 0`, "the earlier reply's fold closed again");
  await hub.updateMessages("conv-work", [{ ...messages()[1], metadata: { sourceMessageId: "u0", turnContinues: true, activityEvents: WORK } }]);
  await app.waitFor(`${row("r0")}.querySelector(".sessions-worked.is-turn") !== null && !${row("r0")}.querySelector(".sessions-worked-label")`, "the earlier reply as a part its turn went on from");
  const part = await app.evaluate(`(() => { const node = ${row("r0")};
    return { toggle: node.querySelector(".live-steps-run > .sessions-worked-toggle")?.textContent || "", rows: node.querySelectorAll(".sessions-activity-row").length,
      text: node.querySelector(".message-copy > .message-content")?.textContent || "" }; })()`);
  assert.deepEqual(part, { toggle: "6 steps", rows: 0, text: "The rate is 1.08." }, "its steps folded into one quiet line, no Worked for of its own (the turn's is on its last part)");
  await app.evaluate(`${row("r0")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r0")}.querySelectorAll(".sessions-activity-row").length === 6`, "a tap opens its steps");

  // --- such a part with no words of its own: its steps still fold ----------
  await hub.addMessages("conv-work", [{ id: "r0b", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "done", createdAt: at(28.5),
    metadata: { runId: "run-r0b", sourceMessageId: "u0", turnContinues: true, activityEvents: WORK } }]);
  await app.waitFor(`Boolean(${row("r0b")}?.querySelector(".sessions-worked.is-turn"))`, "a part with steps and no words");
  assert.equal(await app.evaluate(`${row("r0b")}.querySelector(".live-steps-run > .sessions-worked-toggle").textContent`), "6 steps", "its steps, folded");

  // --- such a part that gave tasks: its steps fold, its tasks stay in view -
  const task = { targetParticipantId: "p-olga", targetHandle: "olga", prompt: "Summarise the report", status: "running", createdAt: at(27.5), updatedAt: at(27.5) };
  await hub.addMessages("conv-work", [
    { id: "u4", role: "user", content: "Read the report too", status: "done", createdAt: at(28), metadata: { deliveryTargets: [MAIN.id] } },
    { id: "r4", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Asked for a summary.", status: "done", createdAt: at(27.8),
      metadata: { runId: "run-r4", sourceMessageId: "u4", turnContinues: true, activityEvents: WORK } },
    { id: "rq4", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "@olga Summarise the report", status: "done", createdAt: at(27.5),
      metadata: { sourceMessageId: "u4", participantRequest: { id: "batch-rq4", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true,
        status: "running", depth: 1, createdAt: at(27.5), updatedAt: at(27.5), triggerMessageId: "u4", items: [task] } } }
  ]);
  await app.waitFor(`Boolean(${row("r4")}?.querySelector(".sessions-delegation"))`, "the part with its task");
  const withTasks = await app.evaluate(`(() => { const node = ${row("r4")};
    return { toggle: node.querySelector(".live-steps-run > .sessions-worked-toggle")?.textContent || "", rows: node.querySelectorAll(".sessions-activity-row").length,
      tasks: node.querySelectorAll(".sessions-delegation").length }; })()`);
  assert.deepEqual(withTasks, { toggle: "6 steps", rows: 0, tasks: 1 }, "its steps folded as on the computer, its task in view");
  await app.evaluate(`${row("r4")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r4")}.querySelectorAll(".sessions-activity-row").length === 6`, "a tap opens its steps");
  assert.equal(await app.evaluate(`${row("r4")}.querySelectorAll(".sessions-delegation").length`), 1, "its task still there");
});

test("a running reply's words and steps on the phone in the order they came, in either view: each run folded above the words after it, the live line at the bottom, posts where they were made", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8405, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-sessions-order-");
  const chrome = launchChrome({ port: 9555, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const FIRST = "I ran the tests.";
  const TEXT = `${FIRST}\n\nThe file is fine.`;
  const at0 = (n, kind, label, detail, offset) => ({ ...step(n, kind, label, detail), afterContentLength: offset });
  const TURN = [at0(41, "command", "Running npm test", "npm test", 0), at0(42, "tool", "Reading file", "src/a.ts", FIRST.length),
    at0(43, "command", "Running npm run build", "npm run build", TEXT.length)];
  const post = { id: "post-1", content: "Build started.", createdAt: at(0.1), afterContentLength: TEXT.length, afterActivitySequence: 43 };
  await hub.createChat("conv-order", {
    title: "Order", participants: [CODEX_MAIN], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [{ id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(1), metadata: { deliveryTargets: [MAIN.id] } }, running()]
  });
  await hub.createChat("conv-order-classic", { title: "Order classic", participants: [OLD_MAIN], createdAt: at(32), metadata: {},
    messages: classicCopy([{ id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(1), metadata: { deliveryTargets: [MAIN.id] } }, running()]) });
  app = await attachApp({ port: 9555 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-order");
  await app.waitFor(`Boolean(${row("r1")}?.querySelector(".sessions-working"))`, "the running reply");

  await hub.progress("conv-order", "run-main", TEXT, { participantLabel: "@main", agentProgress: { activityEvents: TURN } });
  await app.waitFor(`Boolean(${row("r1")}.querySelector(".message-content .live-step"))`, "the live line among the words");
  assert.deepEqual(await app.evaluate(orderOf(row("r1"))), ["fold:1 step", `words:${FIRST}`, "fold:1 step", "words:The file is fine.", "live:Running npm run build"],
    "step, words, step, words, step: each run folded above the words after it, the step in progress last");
  const looks = await app.evaluate(`(() => { const node = ${row("r1")}; const text = node.querySelector(".live-step .sessions-activity-text");
    return { shimmer: getComputedStyle(text).animationName, head: node.querySelectorAll(".sessions-working .live-step").length,
      above: node.querySelector(".sessions-working").compareDocumentPosition(node.querySelector(".message-live-words")) & Node.DOCUMENT_POSITION_FOLLOWING ? "words under the head" : "?" }; })()`);
  assert.deepEqual(looks, { shimmer: "thinking-transfusion", head: 0, above: "words under the head" }, "it shimmers; nothing of it is left in the head");
  // A tap on a fold opens its rows; on the live line, its run.
  await app.evaluate(`${row("r1")}.querySelector(".live-steps-run .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r1")}.querySelector(".live-steps-run.is-open") !== null`, "the first fold open");
  assert.deepEqual(await app.evaluate(rowsOf(`${row("r1")}.querySelector(".live-steps-run")`)), [["shell", "Running npm test", ""]]);
  await app.evaluate(`${row("r1")}.querySelector(".live-step").click()`);
  await app.waitFor(`${row("r1")}.querySelector(".live-step").getAttribute("aria-expanded") === "true"`, "the live line open");

  // Its post comes after the step it was made after; words after the newest
  // step: no live line, the run that was live keeps its place, still open.
  await hub.updateMessages("conv-order", [running({ metadata: { interimPosts: [post] } })]);
  await hub.progress("conv-order", "run-main", `${TEXT}\n\nThe build passed.`, { participantLabel: "@main", agentProgress: { activityEvents: TURN } });
  await app.waitFor(`${row("r1")}.querySelector(".message-content .live-step") === null && ${row("r1")}.innerText.includes("The build passed.") && ${row("r1")}.innerText.includes("Build started.")`, "words after the newest step");
  assert.deepEqual(await app.evaluate(orderOf(row("r1"))),
    ["fold:1 step open", `words:${FIRST}`, "fold:1 step", "words:The file is fine.", "fold:1 step open", "post:Build started.", "words:The build passed."]);
  assert.equal(await app.evaluate(`${row("r1")}.querySelectorAll(".message-interim-posts").length`), 0, "the post once, in its place");

  // A chat in the classic view draws the same order (nothing opened there).
  await hub.updateMessages("conv-order-classic", classicCopy([running({ metadata: { interimPosts: [post] } })]));
  await hub.progress("conv-order-classic", "c-run-main", TEXT, { participantLabel: "@main", agentProgress: { activityEvents: TURN } });
  await showChat(app, "conv-order-classic");
  await app.waitFor(`document.querySelectorAll("#message-list .message-row.is-sessions").length === 0 && Boolean(${row("c-r1")}?.querySelector(".message-content .live-step"))`, "the classic timeline");
  assert.deepEqual(await app.evaluate(orderOf(row("c-r1"))),
    ["fold:1 step", `words:${FIRST}`, "fold:1 step", "words:The file is fine.", "live:Running npm run build", "post:Build started."]);
  assert.deepEqual(await app.evaluate(`[${row("c-r1")}.querySelectorAll(".message-copy > .live-steps, .thinking-label").length, ${row("c-r1")}.querySelector(".message-status").textContent]`),
    [0, "Running"], "no line of its own above the words, no Thinking");

  // A long reply: its oldest runs come with their count only (the newest
  // runs get the rows), a line with nothing to open.
  let words = "";
  const many = [];
  for (let index = 0; index < 20; index += 1) {
    for (let k = 0; k < 3; k += 1) many.push(at0(100 + index * 3 + k, "command", "Running command", `command ${index}.${k}`, words.length));
    words += `Paragraph ${index}.\n\n`;
  }
  await hub.progress("conv-order-classic", "c-run-main", words, { participantLabel: "@main", agentProgress: { activityEvents: many } });
  await app.waitFor(`${row("c-r1")}.innerText.includes("Paragraph 19.")`, "the long reply");
  assert.deepEqual(await app.evaluate(`(() => { const runs = [...${row("c-r1")}.querySelectorAll(".live-steps-run")];
    return [runs.length, runs[0].textContent, runs[0].querySelector("button") === null, runs.at(-1).querySelector("button") !== null]; })()`),
    [20, "3 steps", true, true], "the oldest run cannot be opened to nothing; the newest can");
});

async function waitForOp(hub, matches, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    for (const request of hub.opsRequests) {
      const op = (request.ops || []).find(matches);
      if (op) return op;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the phone did not send the operation");
}

test("her messages no member has taken yet stand faded at the bottom on the phone, as Claude's queue: a tap shows copy, the pencil and ×, Send N now under the last; a running reply works for the time its own run took; a member's session stops that member", { timeout: 240_000 }, async (t) => {
  const DREW = member("drew", { id: "p-drew", kind: "codex-cli" });
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8396, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-sessions-queued-");
  const chrome = launchChrome({ port: 9546, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const runStarted = at(0.05);
  await hub.createChat("conv-queued", {
    title: "Queued", participants: [MAIN, DREW], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [
      { id: "u0", role: "user", content: "What is there?", status: "done", createdAt: at(5), metadata: { deliveryTargets: [MAIN.id] } },
      // A Claude Code member's steps are folded as its CLI folds them.
      { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Two pages.", status: "done", createdAt: at(4),
        metadata: { sourceMessageId: "u0", workedMs: 4_000, activityEvents: [step(1, "tool", "Reading src/login.ts"), step(2, "command", "Listing the pages", "node pages.mjs"), step(3, "file-edit", "Update(src/login.css)")] } },
      { id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(3), metadata: { deliveryTargets: [MAIN.id] } },
      // Made two minutes ago, its run on a machine began seconds ago.
      running({ createdAt: at(2), metadata: { remoteRunStatus: { phase: "waiting-for-response", label: "Working", startedAt: runStarted, updatedAt: runStarted } } }),
      { id: "u2", role: "user", content: "And the signup page", status: "done", createdAt: at(1), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "q1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(0.9),
        // What the User's server keeps of a queue: its shared word (queuedBehind stays on the device).
        metadata: { runId: "run-queued", sourceMessageId: "u2", turnQueued: true } },
      { id: "u3", role: "user", content: "Check the tests", status: "done", createdAt: at(0.8), metadata: { deliveryTargets: [DREW.id] } },
      { id: "d1", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "", status: "pending", createdAt: at(0.7),
        metadata: { runId: "run-drew", sourceMessageId: "u3" } },
      // A message to both, neither has taken it yet.
      { id: "u4", role: "user", content: "Both of you: the footer", status: "done", createdAt: at(0.6), metadata: { deliveryTargets: [MAIN.id, DREW.id] } },
      { id: "q4", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(0.5),
        metadata: { runId: "run-queued-main-4", sourceMessageId: "u4", turnQueued: true } },
      { id: "d4", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "", status: "pending", createdAt: at(0.5),
        metadata: { runId: "run-queued-drew-4", sourceMessageId: "u4", turnQueued: true } }
    ]
  });
  app = await attachApp({ port: 9546 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-queued");
  const queue = `[...document.querySelectorAll("#message-list .message-row.is-queued")]`;
  await app.waitFor(`Boolean(${row("r1")}?.querySelector(".sessions-working")) && ${queue}.length === 2`, "the running reply and her queue at the bottom");

  // --- a Claude Code member's steps: one line, no icon; an edit on its own
  await app.evaluate(`${row("r0")}.querySelector(".live-steps-run > .sessions-worked-toggle").click()`);
  await app.waitFor(`${row("r0")}.querySelectorAll(".sessions-activity-row").length === 2`, "its block of steps, opened");
  assert.deepEqual(await app.evaluate(`[...${row("r0")}.querySelectorAll(".sessions-activity-row")].map((node) => [node.dataset.activityKind, node.textContent, node.querySelectorAll("svg").length])`),
    [["status", "Read 1 file, ran 1 shell command", 0], ["edit", "Update(src/login.css)", 1]]);

  // --- its Working for counts from when its own run began, not when it was made
  const seconds = await app.evaluate(`Number((${row("r1")}.querySelector(".sessions-working-head").textContent.match(/(\\d+)s$/) || [])[1])`);
  assert.ok(Number.isFinite(seconds) && seconds < 60, `Working for ${seconds}s: from its run's start, not the two minutes since it was made`);

  // --- waiting: her messages no member has taken yet stand faded at the bottom, as Claude desktop's queue
  const actionsShown = `${queue}.map((node) => getComputedStyle(node.querySelector(".message-queued-actions")).display)`;
  assert.deepEqual(await app.evaluate(`({ queued: ${queue}.map((node) => node.dataset.threadRoot), replies: [${row("q1")}, ${row("q4")}].filter(Boolean).length,
    label: (document.getElementById("message-list").innerText.match(/Queued/g) || []).length, actions: ${actionsShown},
    sendAll: ${queue}.map((node) => node.querySelector(".message-queued-send button")?.textContent || "") })`),
  { queued: ["u2", "u4"], replies: 0, label: 0, actions: ["none", "none"], sendAll: ["", "Send 2 now"] });
  await app.evaluate(`${row("u2")}.querySelector(".message-bubble").click()`);
  assert.deepEqual(await app.evaluate(actionsShown), ["flex", "none"], "a tap shows its controls");
  assert.deepEqual(await app.evaluate(`[...${row("u2")}.querySelectorAll(".message-queued-actions button")].map((button) => [button.textContent, button.querySelectorAll("svg").length, button.getAttribute("aria-label"), button.getBoundingClientRect().height >= 36])`),
    [["", 1, "Copy message", true], ["", 1, "Edit", true], ["", 1, "Remove from queue", true]], "icons, as the desktop's, never words");
  assert.equal(await app.evaluate(`${row("u1")}.querySelectorAll(".message-waiting, .message-queued-actions").length`), 0, "a message being answered waits for nothing");
  assert.equal(await app.evaluate(`${row("r1")}.querySelectorAll(".message-stop").length`), 0, "the running reply still has no Stop of its own (the composer stops it)");
  await app.evaluate(`${row("u4")}.querySelector(".message-queued-send button").click()`);
  // Send now is a command of its own, never a Stop: each waiting message joins the running turn it waits behind.
  const interrupted = await waitForOp(hub, (op) => op.kind === "turn.sendNow" && op.messageId === "u1");
  assert.equal(interrupted.participantId, MAIN.id, "the turn being answered takes the message");
  assert.equal((await waitForOp(hub, (op) => op.kind === "turn.sendNow" && op.participantId === DREW.id)).messageId, "u3", "and drew's, the footer");
  assert.equal(hub.opsRequests.some((request) => (request.ops || []).some((op) => op.kind === "turn.stop")), false, "nothing is stopped");
  await app.waitFor(`${row("u4")}.querySelector(".message-queued-send button").disabled`, "pressed once");

  // --- a member's session: its composer stops that member, typed or not -----
  await app.evaluate(`document.getElementById("chat-members-button").click()`);
  await app.waitFor(`Boolean(document.querySelector('#members-sheet-list .sessions-member-row[data-member-session="p-drew"]'))`, "drew in the side panel");
  await app.evaluate(`document.querySelector('#members-sheet-list .sessions-member-row[data-member-session="p-drew"]').click()`);
  await app.waitFor(`Boolean(document.querySelector('#message-list .message-row[data-thread-root="d1"]'))`, "drew's session");
  const sendMode = `document.getElementById("send-button").dataset.mode`;
  await app.waitFor(`${sendMode} === "stop"`, "the member's composer is its Stop");
  assert.equal(await app.evaluate(`document.getElementById("send-button").getAttribute("aria-label")`), "Stop this member");
  await app.evaluate(`(() => { const input = document.getElementById("composer-input"); input.value = "also the e2e ones"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  assert.deepEqual(await app.evaluate(`(() => { const node = document.getElementById("composer-stop-button"); return [!node.hidden, node.getAttribute("aria-label"), document.getElementById("send-button").dataset.mode]; })()`),
    [true, "Stop this member", "send"], "Stop beside Send for the member, Send still sends");
  await app.evaluate(`(() => { const input = document.getElementById("composer-input"); input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await app.evaluate(`document.getElementById("send-button").dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }))`);
  const stopDrew = await waitForOp(hub, (op) => op.kind === "turn.stop" && op.participantId === DREW.id);
  assert.equal(stopDrew.messageId, "u3", "the member's run, named by the message it answers");
});

test("the queue's pencil on the phone: her message edited where it stands, held by its member's device until Save; her draft is not touched; a refusal says why and keeps her edit", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8434, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-sessions-edit-");
  const chrome = launchChrome({ port: 9594, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const waitingFor = (messageId, minutesAgo) => ({ id: `q-${messageId}`, role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending",
    createdAt: at(minutesAgo), metadata: { runId: `turn-${messageId}-${MAIN.id}`, sourceMessageId: messageId, turnQueued: true } });
  const u2 = { id: "u2", role: "user", content: "And the signup page", status: "done", createdAt: at(1), metadata: { deliveryTargets: [MAIN.id] } };
  const picked = [{ url: "http://localhost:3000/pricing", selector: "#buy", html: "<button id=\"buy\">Buy now</button>" }];
  const u3 = { id: "u3", role: "user", content: withPickedElements("Then the tests", picked), status: "done", createdAt: at(0.8), metadata: { deliveryTargets: [MAIN.id] } };
  await hub.createChat("conv-edit", {
    title: "Edit", participants: [MAIN], createdAt: at(31), metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [{ id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(3), metadata: { deliveryTargets: [MAIN.id] } }, running({ createdAt: at(2) }),
      u2, waitingFor("u2", 0.9), u3, waitingFor("u3", 0.7)]
  });
  for (const id of ["u1", "u2", "u3"]) await hub.claimTurn("conv-edit", id, MAIN.id);
  app = await attachApp({ port: 9594 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-edit");
  const queue = `[...document.querySelectorAll("#message-list .message-row.is-queued")]`;
  const editor = (id) => `${row(id)}.querySelector(".message-queued-editor")`;
  const field = (id) => `${editor(id)}.querySelector("textarea")`;
  const typeIn = (id, text) => app.evaluate(`(() => { const input = ${field(id)}; input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const press = (id, className) => app.evaluate(`${row(id)}.querySelector(".${className}").click()`);
  const composer = `document.getElementById("composer-input").value`;
  await app.waitFor(`${queue}.length === 2`, "two messages queued");
  await app.evaluate(`(() => { const input = document.getElementById("composer-input"); input.value = "my half-written draft"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);

  // --- edited on the computer first: Copy takes the words it has now
  await hub.updateMessages("conv-edit", [{ ...u2, content: "And the sign-up page" }]);
  await app.waitFor(`${row("u2")}.querySelector(".message-content").textContent === "And the sign-up page"`, "the computer's edit");
  await app.evaluate(`Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.copiedText = text; } } })`);
  await press("u2", "is-copy");
  assert.equal(await app.evaluate("window.copiedText"), "And the sign-up page", "not those it had when its controls were drawn");
  await hub.updateMessages("conv-edit", [u2]);
  await app.waitFor(`${row("u2")}.querySelector(".message-content").textContent === "And the signup page"`, "as it was");

  // --- the pencil: her message edited where it stands, held where it waits
  await app.evaluate(`${row("u2")}.querySelector(".message-bubble").click()`);
  await press("u2", "is-edit");
  await app.waitFor(`${field("u2")}?.value === "And the signup page"`, "her message in its edit box");
  assert.equal(await app.evaluate(`getComputedStyle(${row("u2")}.querySelector(".message-bubble")).display`), "none");
  assert.deepEqual(await app.evaluate(`[...${editor("u2")}.querySelectorAll("button")].map((button) => button.textContent)`), ["\u24D8", "Cancel", "Save"]);
  const hold = await waitForOp(hub, (op) => op.kind === "turn.edit" && op.action === "hold");
  assert.deepEqual([hold.messageId, hold.runId, hold.participantId], ["u2", `turn-u2-${MAIN.id}`, MAIN.id], "asked of the member's device by its turn");

  // --- Save: the text goes to the member's device; the composer is not touched
  await typeIn("u2", "And the signup page, with the new logo");
  await press("u2", "is-save");
  const save = await waitForOp(hub, (op) => op.kind === "turn.edit" && op.action === "save");
  assert.deepEqual([save.messageId, save.editId, save.content], ["u2", hold.editId, "And the signup page, with the new logo"]);
  assert.equal(await app.evaluate(composer), "my half-written draft");
  assert.equal(hub.opsRequests.some((request) => (request.ops || []).some((op) => op.kind === "message.create" && /new logo/.test(op.message?.content || ""))), false, "nothing new sent");
  // Its device saved it, and her server wrote the text into her message.
  await hub.answerEdit("conv-edit", "u2", MAIN.id, save.editId, "saved", { content: save.content });
  await app.waitFor(`!${editor("u2")} && ${row("u2")}.querySelector(".message-content").textContent === "And the signup page, with the new logo"`, "the saved text, queued as it was");

  // --- refused by the member's device: why, and her edit stays to copy
  await app.evaluate(`${row("u3")}.querySelector(".message-bubble").click()`);
  await press("u3", "is-edit");
  const second = await waitForOp(hub, (op) => op.kind === "turn.edit" && op.action === "hold" && op.messageId === "u3");
  await typeIn("u3", "Then the tests, all of them");
  const reason = "Another edit of this agent's queued messages is still going on: try again once it is saved or cancelled.";
  await hub.answerEdit("conv-edit", "u3", MAIN.id, second.editId, "refused", { reason });
  await app.waitFor(`${editor("u3")}?.querySelector(".message-queued-editor-reason")?.textContent === ${JSON.stringify(reason)}`, "the refusal, in its edit box");
  assert.equal(await app.evaluate(`${field("u3")}.value`), "Then the tests, all of them", "her edit stays");
  await press("u3", "is-close");
  await app.waitFor(`!${editor("u3")} && Boolean(${row("u3")}.querySelector(".message-queued-actions .is-edit"))`, "the pencil again");

  // --- the element she picked on the computer is a chip, not code: an edit of her words keeps it
  assert.deepEqual(await app.evaluate(`[${row("u3")}.querySelector(".message-content").textContent, ...[...${row("u3")}.querySelectorAll(".message-file-chip.is-element span")].map((node) => node.textContent)]`),
    ["Then the tests", "<button> Buy now", "localhost:3000/pricing"]);
  await press("u3", "is-edit");
  await app.waitFor(`${field("u3")}?.value === "Then the tests"`, "her words alone in the edit box");
  assert.equal(await app.evaluate(`${editor("u3")}.querySelector(".message-file-chip.is-element").getBoundingClientRect().height > 0`), true, "with its chip");
  await typeIn("u3", "Then its tests");
  await press("u3", "is-save");
  const third = await waitForOp(hub, (op) => op.kind === "turn.edit" && op.action === "save" && op.messageId === "u3");
  assert.equal(third.content, withPickedElements("Then its tests", picked));
});

test("a running reply whose turn waits on the User's card says Waiting for you on the phone instead of Working for, and Working for again once she answers", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8397, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-sessions-held-");
  const chrome = launchChrome({ port: 9547, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-held", {
    title: "Held", participants: [MAIN], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: messages()
  });
  app = await attachApp({ port: 9547 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-held");
  const head = `(${row("r1")}?.querySelector(".sessions-working-head")?.textContent || "")`;
  await app.waitFor(`/^Working for \\d+s$/.test(${head})`, "the running reply's Working for");
  // Its CLI's question tool: a card that holds its turn.
  const now = new Date().toISOString();
  await hub.raiseApproval("conv-held", {
    id: "question-1", conversationId: "conv-held", requesterParticipantId: MAIN.id, requesterHandle: "main", requesterRoleConfigId: "main-session",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Which store?", createdAt: now, updatedAt: now,
    request: { kind: "toolPermission", toolName: "AskUserQuestion", userQuestion: { questions: [{ id: "Which store?", question: "Which store?",
      options: [{ label: "SQLite" }, { label: "Files" }], multiSelect: false, allowsOther: true }] } }
  }, { participantId: MAIN.id });
  await app.waitFor(`${head} === "Waiting for you"`, "held: Waiting for you");
  await hub.settleCard("conv-held", "question-1", { applied: true });
  await app.waitFor(`/^Working for \\d+s$/.test(${head})`, "answered: Working for again");
});
