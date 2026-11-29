/**
 * The chat header's way to the members (the User, 2026-11-01): a button with
 * people and how many, at the header's end, opening the same sheet the title
 * opens. Driven through the real PWA in a browser against a real hub.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { attachApp, launchChrome, member, openChat, pairPage, serveMobileShell, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const shown = (id) => `(() => { const node = document.getElementById(${JSON.stringify(id)}); return Boolean(node && !node.hidden && node.offsetParent !== null); })()`;

test("the chat header shows how many members there are, and the button opens them", { timeout: 120_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8365, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-members-");
  const chrome = launchChrome({ port: 9505, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-team", { title: "Team", participants: [member("drew"), member("taylor"), member("gera")] });
  await hub.createChat("conv-solo", { title: "Solo", participants: [member("drew")] });
  app = await attachApp({ port: 9505 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });

  await openChat(app, "conv-team");
  await app.waitFor(`${shown("chat-members-button")} && document.getElementById("chat-members-count").textContent === "3"`, "the members button with 3");
  assert.equal(await app.evaluate(`document.getElementById("chat-members-button").getAttribute("aria-label")`), "Members: 3 members");
  assert.equal(await app.evaluate(`document.getElementById("send-log-spacer").hidden`), true, "the button takes the spacer's place");
  // At the header's end, beside the title.
  const placed = await app.evaluate(`(() => { const header = document.querySelector("#timeline-screen .mobile-chat-header").getBoundingClientRect();
    const button = document.getElementById("chat-members-button").getBoundingClientRect();
    const title = document.getElementById("chat-members-toggle").getBoundingClientRect();
    return { right: Math.round(header.right - button.right), afterTitle: button.left >= title.right - 1, height: Math.round(button.height) }; })()`);
  assert.ok(placed.right <= 20 && placed.afterTitle && placed.height >= 44, `placed at the header's end: ${JSON.stringify(placed)}`);

  // A tap where a finger lands opens the members sheet.
  const point = await app.evaluate(`(() => { const box = document.getElementById("chat-members-button").getBoundingClientRect();
    const x = box.left + box.width / 2; const y = box.top + box.height / 2; const hit = document.elementFromPoint(x, y);
    return { x, y, onTop: Boolean(hit && hit.closest("#chat-members-button")) }; })()`);
  assert.equal(point.onTop, true, "nothing covers the button");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await app.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
  }
  await app.waitFor(`${shown("members-sheet")} && document.getElementById("members-sheet-title").textContent === "3 members" &&
    document.querySelectorAll("#members-sheet-list .members-sheet-row").length === 3`, "the members sheet");
  assert.equal(await app.evaluate(`document.getElementById("chat-members-button").getAttribute("aria-expanded")`), "true");
  await app.evaluate(`document.getElementById("members-sheet-close").click()`);
  await app.waitFor(`!${shown("members-sheet")} && document.getElementById("chat-members-button").getAttribute("aria-expanded") === "false"`, "the sheet closed");

  // The title still opens it, as before.
  await app.evaluate(`document.getElementById("chat-members-toggle").click()`);
  await app.waitFor(shown("members-sheet"), "the members sheet from the title");
  await app.evaluate(`document.getElementById("members-sheet-close").click()`);

  // Another chat says its own number.
  await app.evaluate(`document.getElementById("back-to-chats").click()`);
  await app.waitFor(`document.getElementById("chats-screen").classList.contains("is-active") && document.getElementById("chat-members-button").hidden === true`,
    "no members button once the chat is left");
  await openChat(app, "conv-solo");
  await app.waitFor(`document.getElementById("chat-members-count").textContent === "1" &&
    document.getElementById("chat-members-button").getAttribute("aria-label") === "Members: 1 member"`, "the other chat's one member");
});

// A member whose turn is over while its task waits on a request it made
// (the User, 2026-11-28): its line says whom it waits for, with Stop, in the
// classic view too, as on the computer (2026-11-29). Waiting in two tasks, it
// names the oldest one's, and its Stop stops both (the releaser's review).
test("the classic view's members sheet says whom a member waits for, and its Stop stops every task it waits in", { timeout: 120_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8366, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-members-wait-");
  const chrome = launchChrome({ port: 9506, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const item = (target, handle, status, extra = {}) => ({ targetParticipantId: target, targetHandle: handle, prompt: "…", status, createdAt: at(5), updatedAt: at(4), ...extra });
  const batch = (id, requester, handle, items, extra = {}) => ({ id, requesterParticipantId: requester, requesterHandle: handle, source: "mcp", resumeRequester: true, status: "running",
    depth: 1, createdAt: at(5), updatedAt: at(4), items, ...extra });
  await hub.createChat("conv-wait", {
    title: "Waiting", participants: [member("lead"), member("worker"), member("helper")],
    messages: [
      { id: "u1", role: "user", content: "@lead pick a colour", status: "done", createdAt: at(6) },
      { id: "task", role: "participant", participantId: "p-lead", participantLabel: "@lead", content: "@worker Pick a colour.", status: "done", createdAt: at(5),
        metadata: { sourceMessageId: "u1", participantRequest: batch("task-batch", "p-lead", "lead", [item("p-worker", "worker", "running", { replyMessageId: "interim" })]) } },
      { id: "interim", role: "participant", participantId: "p-worker", participantLabel: "@worker", content: "I asked @helper; I go on once it answers.", status: "done", createdAt: at(4.5),
        metadata: { sourceMessageId: "task", requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } } },
      { id: "own", role: "participant", participantId: "p-worker", participantLabel: "@worker", content: "@helper Which shade?", status: "done", createdAt: at(4.4),
        metadata: { sourceMessageId: "task", participantRequest: batch("own-batch", "p-worker", "worker", [item("p-helper", "helper", "running")], { servesRequestId: "task" }) } },
      { id: "helper-run", role: "participant", participantId: "p-helper", participantLabel: "@helper", content: "Looking", status: "pending", createdAt: at(4),
        metadata: { sourceMessageId: "own", runId: "run-helper" } },
      // A second task, given later, in which it waits on @lead.
      { id: "task-2", role: "participant", participantId: "p-lead", participantLabel: "@lead", content: "@worker Pick a size.", status: "done", createdAt: at(3),
        metadata: { sourceMessageId: "u1", participantRequest: batch("task-2-batch", "p-lead", "lead", [item("p-worker", "worker", "running", { replyMessageId: "interim-2" })]) } },
      { id: "interim-2", role: "participant", participantId: "p-worker", participantLabel: "@worker", content: "I asked @lead.", status: "done", createdAt: at(2.5),
        metadata: { sourceMessageId: "task-2", requestAnswer: { requestMessageId: "task-2", state: "interim", waitingOn: ["own-2"] } } },
      { id: "own-2", role: "participant", participantId: "p-worker", participantLabel: "@worker", content: "@lead Which size?", status: "done", createdAt: at(2.4),
        metadata: { sourceMessageId: "task-2", participantRequest: batch("own-2-batch", "p-worker", "worker", [item("p-lead", "lead", "running")], { servesRequestId: "task-2" }) } }
    ]
  });
  app = await attachApp({ port: 9506 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-wait");
  await app.waitFor(shown("chat-members-button"), "the members button");
  await app.evaluate(`document.getElementById("chat-members-button").click()`);
  const workerRow = `document.querySelector('#members-sheet-list .members-sheet-row[data-handle="worker"]')`;
  await app.waitFor(`${shown("members-sheet")} && ${workerRow}?.dataset.waiting === "1"`, "the worker's line in the classic members sheet");
  assert.deepEqual(await app.evaluate(`(() => { const row = ${workerRow}; const stop = row.querySelector("[data-stop-wait]");
    return { status: row.querySelector(".members-sheet-status")?.textContent ?? "", stop: stop?.textContent ?? "", label: stop?.getAttribute("aria-label") ?? "", disabled: stop?.disabled ?? null,
      helperStop: document.querySelector('#members-sheet-list .members-sheet-row[data-handle="helper"] [data-stop-wait]') !== null }; })()`),
    { status: "Waiting for @helper", stop: "Stop", label: "Stop @worker", disabled: false, helperStop: false });
  await app.evaluate(`${workerRow}.querySelector("[data-stop-wait]").click()`);
  let stops = [];
  for (let tries = 0; tries < 100 && stops.length < 2; tries += 1) {
    stops = await hub.phoneOps("request.stop");
    if (stops.length < 2) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(stops.map((stop) => ({ requestMessageId: stop.effect.requestMessageId, participantId: stop.effect.participantId })),
    [{ requestMessageId: "task", participantId: "p-worker" }, { requestMessageId: "task-2", participantId: "p-worker" }], "a Stop of each task it waits in reached the server");
  await app.waitFor(`${workerRow}.querySelector(".members-sheet-status")?.textContent === "Stopping…" && ${workerRow}.querySelector("[data-stop-wait]") === null`,
    "Stopping… and no Stop until the task ends, as on the computer");
  // The device that wrote the tasks ends them: the line and its Stop go.
  await hub.updateMessages("conv-wait", [{ id: "task", role: "participant", participantId: "p-lead", participantLabel: "@lead", content: "@worker Pick a colour.", status: "done", createdAt: at(5),
    metadata: { sourceMessageId: "u1", participantRequest: batch("task-batch", "p-lead", "lead", [item("p-worker", "worker", "interrupted", { replyMessageId: "interim", error: "Stopped by User." })], { status: "completed" }) } },
  { id: "task-2", role: "participant", participantId: "p-lead", participantLabel: "@lead", content: "@worker Pick a size.", status: "done", createdAt: at(3),
    metadata: { sourceMessageId: "u1", participantRequest: batch("task-2-batch", "p-lead", "lead", [item("p-worker", "worker", "interrupted", { replyMessageId: "interim-2", error: "Stopped by User." })], { status: "completed" }) } }]);
  await app.waitFor(`${workerRow} && !${workerRow}.dataset.waiting && ${workerRow}.querySelector("[data-stop-wait]") === null`, "no wait once the task ended");
});

// A chat archived on the computer while the phone has it open (the User's QA,
// 2026-11-29): the page says it is archived and shows what the archive
// stopped, as the desktop does; its title and members stay; the list drops it.
test("a chat archived while it is open says Archived, keeps its members, and shows the turn the archive stopped", { timeout: 120_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8367, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-members-archive-");
  const chrome = launchChrome({ port: 9507, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const running = { id: "y-run", role: "participant", participantId: "p-y", participantLabel: "@y", content: "", status: "pending", createdAt: at(1),
    metadata: { sourceMessageId: "u1", runId: "run-y" } };
  await hub.createChat("conv-archive", {
    title: "Sleep test", participants: [member("y")],
    messages: [{ id: "u1", role: "user", content: "@y sleep then say ok", status: "done", createdAt: at(2) }, running]
  });
  await hub.createChat("conv-other", { title: "Other", participants: [member("z")] });
  app = await attachApp({ port: 9507 });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-archive");
  await app.waitFor(`document.getElementById("chat-members-count").textContent === "1" && document.getElementById("connection-state").textContent !== "Archived"`, "the open chat");

  // The computer archives it: it stops @y and says so.
  await hub.changeChat("conv-archive", [{ type: "conversation.updated", metadata: { archived: true } }]);
  await hub.updateMessages("conv-archive", [{ ...running, content: "Interrupted: the chat was archived.", status: "error" }]);
  await hub.addMessages("conv-archive", [{ id: "archive-note", role: "system", content: "@y was interrupted: the chat was archived.", status: "done", createdAt: at(0) }]);
  await app.waitFor(`document.getElementById("connection-state").textContent === "Archived"`, "the page says it is archived");
  await app.waitFor(`document.getElementById("timeline-screen").innerText.includes("Interrupted: the chat was archived.")`, "the reply the archive stopped says so");
  assert.deepEqual(await app.evaluate(`({ title: document.getElementById("chat-title").textContent,
    members: document.getElementById("chat-members-count").textContent, running: /Thinking|Running/.test(document.getElementById("timeline-screen").innerText) })`),
  { title: "Sleep test", members: "1", running: false });
  // Out of the list, as from the desktop's Recents.
  await app.evaluate(`document.getElementById("back-to-chats").click()`);
  await app.waitFor(`document.getElementById("chats-screen").classList.contains("is-active") && document.getElementById("chat-list").innerText.includes("Other")`, "the chat list");
  assert.equal(await app.evaluate(`document.getElementById("chat-list").innerText.includes("Sleep test")`), false, "the archived chat is not listed");
});
