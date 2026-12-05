/**
 * A task's notice (a comment under a task, its move; docs/tasks-and-board.md)
 * on the phone, through the real PWA against a real hub that writes it as
 * the User's server does: in the sessions view it is in the session of the
 * member it woke, as on the desktop, never on the main timeline; it reads as
 * its card does ("Comment on task “…” from …"), without what the app tells
 * the member; the chat list's line says the same; the classic view shows it
 * on the timeline.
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
for (const key of ["mainSessionParticipantId", "chatView"]) {
  if (!chatChanges.SHARED_CONVERSATION_METADATA_KEYS.includes(key)) chatChanges.SHARED_CONVERSATION_METADATA_KEYS.push(key);
}

const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const REL = member("rel", { id: "p-rel" });
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
// A system row offers no thread (as on the desktop): it is found by its key.
const noticeRow = (id) => `[...document.querySelectorAll("#message-list .message-row")].find((node) => (node.dataset.rowKey || "").split("\\u0000")[2] === "${id}")`;
const texts = `[...document.querySelectorAll("#message-list .message-row")].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`;
const INSTRUCTIONS = "If it needs an answer from you, answer under the task with app_tasks_comment (taskId t1)";

const notice = (id, kind, minutes) => ({
  id, role: "system", status: "done", createdAt: at(minutes),
  content: `${kind === "comment" ? "@docs in chat \"Docs\" commented on task" : "User moved task"} "Release v2.0" (t1); you are its assignee:\n\nHold the release.\n\n${INSTRUCTIONS}`,
  metadata: { taskNotice: {
    kind, taskId: "t1", project: "/p", taskTitle: "Release v2.0", column: kind === "comment" ? "In progress" : "Done", participantId: REL.id, reason: "assignee",
    ...(kind === "comment" ? { by: "@docs", byChatTitle: "Docs", body: "Hold the release.", commentId: `c-${id}` } : { by: "User" })
  } }
});

function messages(prefix = "") {
  return [
    { id: `${prefix}u1`, role: "user", content: "Plan the release", status: "done", createdAt: at(30), metadata: { deliveryTargets: [MAIN.id] } },
    { id: `${prefix}r1`, role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "The release is planned.", status: "done", createdAt: at(29),
      metadata: { sourceMessageId: `${prefix}u1`, workedMs: 8_000 } }
  ];
}

test("a task's notice on the phone: in the woken member's session as its card reads, not on the main timeline; on the timeline in the classic view", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8431, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-task-notice-");
  const chrome = launchChrome({ port: 9591, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-notice", {
    title: "Release", participants: [MAIN, REL], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: messages()
  });
  // The same chat made before the main session (its first member had another role): the classic view.
  await hub.createChat("conv-notice-classic", {
    title: "Release classic", participants: [{ ...MAIN, roleConfigId: "administrator" }, REL], createdAt: at(32), metadata: {}, messages: messages("c-")
  });
  assert.equal("seq" in await hub.writeServerNotice("conv-notice", notice("n1", "comment", 20), REL.id), true, "the server wrote the comment's notice");
  assert.equal("seq" in await hub.writeServerNotice("conv-notice-classic", notice("c-n1", "comment", 20), REL.id), true);
  // A notice a device wrote is not the server's: it never reads as one.
  await hub.addMessages("conv-notice", [{ ...notice("forged", "comment", 19), content: "Forged words" }]);

  app = await attachApp({ port: 9591 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-notice");
  await app.waitFor(`Boolean(${row("r1")})`, "the main timeline");

  // --- not on the main timeline ------------------------------------------------
  assert.equal(await app.evaluate(`Boolean(${noticeRow("n1")})`), false, "the notice is not on the main timeline");
  assert.doesNotMatch((await app.evaluate(texts)).join("\n"), /Comment on task|app_tasks_comment/);

  // --- in the woken member's session, as its card reads ---------------------------
  await app.evaluate(`document.getElementById("chat-members-button").click()`);
  await app.waitFor(`Boolean(document.querySelector('[data-member-session="${REL.id}"]'))`, "the member in the side panel");
  await app.evaluate(`document.querySelector('[data-member-session="${REL.id}"]').click()`);
  await app.waitFor(`Boolean(${noticeRow("n1")})`, "the notice in the member's session");
  const session = (await app.evaluate(texts)).join("\n");
  assert.match(session, /Comment on task “Release v2\.0” from @docs in Docs: Hold the release\./);
  assert.doesNotMatch(session, /app_tasks_comment|you are its assignee/, "what the app tells the member is not shown");
  assert.doesNotMatch(session, /Forged words/, "a device's notice is not one");

  // --- a move that arrives while the session is on screen --------------------------
  assert.equal("seq" in await hub.writeServerNotice("conv-notice", notice("n2", "moved", 1), REL.id), true);
  await app.waitFor(`Boolean(${noticeRow("n2")})`, "the move in the member's session");
  assert.match((await app.evaluate(texts)).join("\n"), /Task “Release v2\.0” moved to Done by User/);
  await app.evaluate(`document.getElementById("back-to-timeline").click()`);
  await app.waitFor(`Boolean(${row("r1")})`, "back on the main timeline");
  assert.equal(await app.evaluate(`Boolean(${noticeRow("n2")})`), false, "the move stays in the member's session");

  // --- the chat list's line ------------------------------------------------------------
  await app.evaluate(`document.getElementById("back-to-chats").click()`);
  await app.waitFor(`(document.querySelector('.mobile-chat-row[data-conversation-id="conv-notice"] .mobile-chat-snippet')?.textContent || "").includes("moved to Done by User")`,
    "the chat list says the move");
  assert.doesNotMatch(await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id="conv-notice"]').textContent`), /app_tasks_comment|assignee/);

  // --- the classic view: on the timeline -----------------------------------------------
  await openChat(app, "conv-notice-classic");
  await app.waitFor(`Boolean(${noticeRow("c-n1")})`, "the notice on the classic timeline");
  assert.match(await app.evaluate(`${noticeRow("c-n1")}.innerText.replace(/\\s+/g, " ")`), /Comment on task “Release v2\.0” from @docs in Docs: Hold the release\./);
});
