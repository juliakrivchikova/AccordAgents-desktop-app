/**
 * The sessions view names nobody by handle on the phone either (the User,
 * 2026-11-21: "and so that I never see this crap '@main' anywhere in the UI").
 * What the app wrote — a failed or stopped reply, a task's failure, a
 * permission card, a document's note, Activity's rows — names a member by its
 * task and the main session by nothing; a classic chat keeps every handle.
 *
 * Driven through the real PWA in a browser against a real hub: supporting
 * evidence for the phone check, not a stand-in for it.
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
const DREW = member("drew", { id: "p-drew", kind: "codex-cli" });
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const HANDLES = /(^|[^A-Za-z0-9_@./-])@(main|drew)\b/i;

function chatMessages() {
  return [
    { id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(30), metadata: { deliveryTargets: [MAIN.id] } },
    { id: "r1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "I asked for help.", status: "done", createdAt: at(29),
      metadata: { sourceMessageId: "u1", workedMs: 30_000 } },
    { id: "req", role: "participant", participantId: MAIN.id, participantLabel: "@main", status: "done", createdAt: at(28),
      content: "@drew Restyle the login button",
      metadata: { sourceMessageId: "u1", participantRequest: {
        id: "batch-req", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
        createdAt: at(28), updatedAt: at(20), triggerMessageId: "u1",
        items: [{ targetParticipantId: DREW.id, targetHandle: "drew", prompt: "Restyle the login button", title: "Restyle the button", status: "failed",
          error: "@drew run failed before a response was produced: @drew belongs to another machine; no local session was started.", createdAt: at(28), updatedAt: at(20) }]
      } } },
    { id: "u2", role: "user", content: "Try again", status: "done", createdAt: at(10), metadata: { deliveryTargets: [MAIN.id] } },
    { id: "r2", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "@main stopped before it returned a response.", status: "error", createdAt: at(9),
      metadata: { sourceMessageId: "u2" } },
    { id: "note", role: "system", content: "@main revised [Login plan](#artifact:art-1) · v3", status: "done", createdAt: at(8),
      metadata: { appMessageSource: "app_artifact_note", artifactEventId: "e-note" } },
    // An Accord the main session started, with the member.
    { id: "launch", role: "participant", participantId: MAIN.id, participantLabel: "@main", status: "done", createdAt: at(7),
      content: ["@main /accord", "", "Subject:", "Pick the button colour", "", "Selected accord members: drew.",
        "Run the accord skill for exactly those selected members and this subject."].join("\n"),
      metadata: { accordLaunchByMainSession: true } }
  ];
}

const permission = (conversationId, requester, id) => ({
  id, conversationId, requesterParticipantId: requester.id, requesterHandle: requester.handle, requesterRoleConfigId: requester.roleConfigId,
  toolName: "app_tool_permission", capability: "permissions.request", status: "pending",
  request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: "npm test" } },
  summary: `Grant @${requester.handle} shell access`, createdAt: at(5), updatedAt: at(5)
});

test("a sessions-view chat names nobody by handle on the phone (failed replies, task rows, cards, notes, Activity); a classic chat keeps its handles", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8402, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-nohandles-");
  const chrome = launchChrome({ port: 9552, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-sessions", { title: "Login page", participants: [MAIN, DREW], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: chatMessages() });
  // A chat made before the main session (its first member had another role): the classic view.
  await hub.createChat("conv-classic", { title: "Login page classic", participants: [{ ...MAIN, roleConfigId: "administrator" }, DREW], createdAt: at(31),
    metadata: {}, messages: chatMessages().map((message) => ({ ...message, id: `c-${message.id}` })) });
  // A chat whose newest line is a document's note: its row in the chat list.
  await hub.createChat("conv-noted", { title: "Noted chat", participants: [MAIN, DREW], createdAt: at(40),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: [
      { id: "n-u", role: "user", content: "Write it down", status: "done", createdAt: at(39), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "n-note", role: "system", content: "@main created artifact [Plan](#artifact:art-9) · v1", status: "done", createdAt: at(38),
        metadata: { appMessageSource: "app_artifact_note", artifactEventId: "e-n" } }
    ] });
  await hub.raiseApproval("conv-sessions", permission("conv-sessions", MAIN, "card-main"), { participantId: MAIN.id });
  await hub.raiseApproval("conv-sessions", permission("conv-sessions", DREW, "card-drew"), { participantId: DREW.id });
  await hub.raiseApproval("conv-classic", permission("conv-classic", MAIN, "card-classic"), { participantId: MAIN.id });
  // A tool's request names someone in its command: shown exactly as written.
  await hub.raiseApproval("conv-sessions", { ...permission("conv-sessions", MAIN, "card-cmd"), summary: "Use Bash: echo @drew" }, { participantId: MAIN.id });
  app = await attachApp({ port: 9552 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });

  // --- the chat list: a sessions-view chat's app lines name nobody ---------
  await app.waitFor(`Boolean(document.querySelector('.mobile-chat-row[data-conversation-id="conv-noted"] .mobile-chat-snippet'))`, "the noted chat's row");
  const notedRow = await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id="conv-noted"] .mobile-chat-snippet').textContent`);
  assert.match(notedRow, /created artifact/i, "the row shows the note's line");
  assert.doesNotMatch(notedRow, HANDLES, notedRow);

  // --- the sessions view ---------------------------------------------------
  await openChat(app, "conv-sessions");
  await app.waitFor(`document.querySelector('#message-list .message-row[data-thread-root="r2"]') !== null && document.querySelector('[data-card-id="card-main"]') !== null`,
    "the failed reply and the main session's card");
  const shown = await app.evaluate(`(() => {
    const row = document.querySelector('#message-list .message-row[data-thread-root="r2"]');
    const card = document.querySelector('[data-card-id="card-main"]');
    return { failed: row.querySelector(".message-content").textContent.trim(), card: card.innerText, who: card.querySelector(".control-card-who")?.textContent ?? "",
      note: document.querySelector(".artifact-note-title")?.textContent ?? "",
      list: (() => { const copy = document.getElementById("message-list").cloneNode(true); copy.querySelectorAll('[data-card-id="card-cmd"]').forEach((node) => node.remove()); document.body.append(copy); const text = copy.innerText; copy.remove(); return text; })(),
      labels: [...document.querySelectorAll("#message-list [title], #message-list [aria-label]")].filter((node) => !node.closest('[data-card-id="card-cmd"]')).map((node) => (node.getAttribute("title") || "") + " " + (node.getAttribute("aria-label") || "")).join("\\n") };
  })()`);
  assert.equal(shown.failed, "Stopped before it returned a response.", "the main session's failure without a name");
  assert.equal(shown.who, "", "the main session's card names nobody");
  assert.doesNotMatch(shown.card, HANDLES, shown.card);
  assert.match(shown.note, /^Revised/, "the main session's note without a name");
  assert.doesNotMatch(shown.list, HANDLES, shown.list);
  assert.doesNotMatch(shown.labels, HANDLES, shown.labels);
  assert.doesNotMatch(shown.list, /Main session/, "no label for the main session");
  assert.doesNotMatch(shown.list, /led by main|the main session/, "the Accord names the main session by nothing");
  await app.waitFor(`document.querySelector('[data-card-id="card-cmd"]') !== null`, "the tool request's card");
  assert.match(await app.evaluate(`document.querySelector('[data-card-id="card-cmd"] .control-card-title').textContent`), /^Use Bash: echo @drew$/,
    "a command on a card is never reworded");
  // The task's failure in its row inside the reply's Worked fold, the member by its task.
  await app.evaluate(`document.querySelector('#message-list .message-row[data-thread-root="r1"] .sessions-worked-toggle')?.click()`);
  await app.waitFor(`document.querySelector('#message-list .sessions-delegation .sessions-delegation-result') !== null`, "the failed task's row");
  const task = await app.evaluate(`document.querySelector('#message-list .sessions-delegation .sessions-delegation-result').textContent`);
  assert.equal(task, "“Restyle the button” run failed before a response was produced: “Restyle the button” belongs to another machine; no local session was started.");
  await app.waitFor(`document.querySelector('[data-card-id="card-drew"] .control-card-who')?.textContent === "Restyle the button"`, "the member's card, by its task");
  const drewCard = await app.evaluate(`document.querySelector('[data-card-id="card-drew"]').innerText`);
  assert.doesNotMatch(drewCard, HANDLES, drewCard);
  // Activity: the main session by nothing, a member by its task.
  await app.evaluate(`document.getElementById("timeline-back")?.click()`);
  await app.waitFor(`(() => { const dock = document.getElementById("home-dock"); return Boolean(dock && !dock.hidden); })()`, "the bottom bar");
  await app.evaluate(`document.querySelector('[data-home-tab="activity"]').click()`);
  await app.evaluate(`document.querySelector('[data-activity-tab="pending"]')?.click()`);
  await app.waitFor(`document.querySelectorAll("#activity-list .act-row[data-card-id]").length >= 4`, "the Pending list");
  const rows = await app.evaluate(`[...document.querySelectorAll("#activity-list .act-row")].map((row) => ({ card: row.dataset.cardId || "", text: row.innerText.replace(/\\s+/g, " ").trim() }))`);
  t.diagnostic(`pending rows: ${JSON.stringify(rows)}`);
  const sessionsRows = rows.filter((row) => row.card === "card-main" || row.card === "card-drew");
  assert.ok(sessionsRows.length >= 2, "both cards of the sessions-view chat are listed");
  for (const row of sessionsRows) assert.doesNotMatch(row.text, HANDLES, row.text);
  // No avatars in the sessions view: its rows show their member's provider logo.
  const marks = await app.evaluate(`[...document.querySelectorAll("#activity-list .act-row[data-card-id]")].map((row) => ({ card: row.dataset.cardId,
    glyph: row.querySelector(".act-avatar-glyph .provider-logo")?.dataset.providerKind ?? "", avatar: Boolean(row.querySelector(".mobile-chat-avatar")) }))`);
  const kinds = { "card-main": MAIN.kind, "card-cmd": MAIN.kind, "card-drew": DREW.kind };
  for (const mark of marks.filter((item) => item.card !== "card-classic")) assert.deepEqual({ glyph: mark.glyph, avatar: mark.avatar }, { glyph: kinds[mark.card], avatar: false }, mark.card);
  assert.equal(marks.find((item) => item.card === "card-classic")?.avatar, true, "a classic chat's row keeps its avatar");
  const classicRow = rows.find((row) => row.card === "card-classic");
  assert.ok(classicRow, "the classic chat's card is listed");
  assert.match(classicRow.text, /@main/, "a classic chat keeps the handle in Activity");

  // --- the classic view keeps its handles ---------------------------------
  await app.evaluate(`document.querySelector('[data-home-tab="chats"]').click()`);
  await openChat(app, "conv-classic");
  await app.waitFor(`document.querySelector('#message-list .message-row[data-row-key="c-r2"], #message-list .message-row[data-thread-root="c-r2"]') !== null`, "the classic chat's failed reply");
  const classic = await app.evaluate(`document.getElementById("message-list").innerText`);
  assert.match(classic, /@main stopped before it returned a response\./);
});

test("a sessions-view chat the phone has not opened names its members by their kept task title, else Agent, never by handle", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8403, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-closed-names-");
  const chrome = launchChrome({ port: 9553, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const titled = member("drew", { id: "p-drew", kind: "codex-cli", taskTitle: "Fix the footer" });
  const untitled = member("ana", { id: "p-ana" });
  // A title the main session gave that names a handle: the word, no "@".
  const named = member("lee", { id: "p-lee", taskTitle: "First, ask @main (with the tool)" });
  await hub.createChat("conv-closed", { title: "Footer", participants: [MAIN, titled, untitled, named], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: [
      { id: "c-u", role: "user", content: "Fix the footer", status: "done", createdAt: at(30), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "c-r", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "I've asked @lee, who will relay it to @drew.", status: "done",
        createdAt: at(29), metadata: { sourceMessageId: "c-u", workedMs: 3_000 } }
    ] });
  await hub.raiseApproval("conv-closed", permission("conv-closed", titled, "card-titled"), { participantId: titled.id });
  await hub.raiseApproval("conv-closed", permission("conv-closed", untitled, "card-untitled"), { participantId: untitled.id });
  await hub.raiseApproval("conv-closed", permission("conv-closed", named, "card-named"), { participantId: named.id });
  app = await attachApp({ port: 9553 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  // Activity, with the chat never opened on this phone.
  await app.waitFor(`(() => { const dock = document.getElementById("home-dock"); return Boolean(dock && !dock.hidden); })()`, "the bottom bar");
  await app.evaluate(`document.querySelector('[data-home-tab="activity"]').click()`);
  await app.evaluate(`document.querySelector('[data-activity-tab="pending"]')?.click()`);
  await app.waitFor(`document.querySelectorAll("#activity-list .act-row[data-card-id]").length >= 3`, "the Pending list");
  const rows = await app.evaluate(`Object.fromEntries([...document.querySelectorAll("#activity-list .act-row[data-card-id]")].map((row) => [row.dataset.cardId, row.innerText.replace(/\\s+/g, " ").trim()]))`);
  t.diagnostic(`pending rows: ${JSON.stringify(rows)}`);
  assert.match(rows["card-titled"], /Fix the footer/, rows["card-titled"]);
  assert.match(rows["card-untitled"], /\bAgent\b/, rows["card-untitled"]);
  assert.match(rows["card-named"], /First, ask main \(with the tool\)/, rows["card-named"]);
  assert.doesNotMatch(rows["card-named"], /@/, rows["card-named"]);
  for (const text of Object.values(rows)) assert.doesNotMatch(text, /(^|[^A-Za-z0-9_@./-])@?(drew|ana)\b/i, text);
  // Opened: a member's chip in the main session's reply is its title, and a
  // handle the title names is a word, no "@".
  await app.evaluate(`document.querySelector('[data-home-tab="chats"]').click()`);
  await openChat(app, "conv-closed");
  await app.waitFor(`document.querySelectorAll('#message-list .sessions-member-chip').length >= 2`, "the members' chips");
  const chips = await app.evaluate(`[...document.querySelectorAll('#message-list .sessions-member-chip')].map((chip) => [chip.dataset.openMember, chip.textContent.trim()])`);
  assert.deepEqual(chips, [["p-lee", "First, ask main (with the tool)"], ["p-drew", "Fix the footer"]]);
  const reply = await app.evaluate(`document.querySelector('#message-list .message-row[data-thread-root="c-r"] .message-content').textContent`);
  assert.doesNotMatch(reply, /@/, reply);
});
