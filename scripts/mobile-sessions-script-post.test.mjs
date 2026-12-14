/**
 * A scheduled task's post on the phone's sessions view, through the real PWA
 * against a real hub: one folded line as a used card (its first line, the
 * task's name and time), opened in place to its whole text, a quote drawn as
 * a quote; while its member has not taken it, the line stays under the
 * running reply with Send now and take back, as her own waiting message
 * (the User, 2026-12-14: a long post read as the agent's own words and
 * pushed the running reply off the screen).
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
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const row = (id) => `document.querySelector('#message-list .message-row[data-thread-root="${id}"]')`;
const POST = ["@main PR watcher: Cobra#2015 has 2 new comments", "", "> ### Review", "> - fix the flaky test", "> - rename the helper", "", "Check them."].join("\n");

const scriptPost = (id, minutes) => ({
  id, role: "script", participantLabel: "PR watcher", content: POST, status: "done", createdAt: at(minutes),
  metadata: { scriptName: "PR watcher", threadId: id, deliveryTargets: [MAIN.id] }
});

test("a scheduled task's post on the phone: one folded line, opened in place with its quote; waiting under the running reply with Send now", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: 8421, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-script-post-");
  const chrome = launchChrome({ port: 9571, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await hub.createChat("conv-script", {
    title: "Script", participants: [MAIN], createdAt: at(31),
    metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [
      scriptPost("s0", 30),
      { id: "r0", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Fixed both.", status: "done", createdAt: at(29),
        metadata: { sourceMessageId: "s0", workedMs: 4_000 } },
      { id: "u1", role: "user", content: "Fix the login page", status: "done", createdAt: at(3), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "r1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "Working on it", status: "pending", createdAt: at(2),
        metadata: { runId: "run-main", sourceMessageId: "u1" } },
      scriptPost("s1", 1),
      { id: "q1", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "", status: "pending", createdAt: at(0.9),
        metadata: { runId: "run-queued", sourceMessageId: "s1", turnQueued: true } }
    ]
  });
  app = await attachApp({ port: 9571 });
  // A phone's width: a long first line once pushed the line past the screen's edge.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  await openChat(app, "conv-script");
  await app.waitFor(`Boolean(${row("r0")}) && Boolean(${row("s1")}?.querySelector(".message-waiting"))`, "the timeline with the waiting post");

  // --- one folded line, in place of the text ---------------------------------
  const line = (id) => `(() => { const node = ${row(id)}; return { kind: node.dataset.sessionsKind, preview: node.querySelector(".card-row-preview")?.textContent,
    outcome: node.querySelector(".card-row-outcome")?.textContent, open: node.querySelector(".card-row")?.getAttribute("aria-expanded"),
    body: Boolean(node.querySelector(".used-card-body")), icon: Boolean(node.querySelector(".card-row > svg.card-row-icon")),
    rawText: node.textContent.includes("fix the flaky test") }; })()`;
  const folded = await app.evaluate(line("s0"));
  assert.equal(folded.kind, "script-post");
  assert.equal(folded.preview, "PR watcher: Cobra#2015 has 2 new comments", "its first line as written, the main session's mention left out");
  const fit = await app.evaluate(`(() => { const list = document.getElementById("message-list").getBoundingClientRect(); const node = ${row("s0")};
    const line = node.querySelector(".script-post").getBoundingClientRect(); const end = node.querySelector(".card-row-chevron").getBoundingClientRect();
    return { inside: line.right <= list.right + 0.5 && end.right <= list.right + 0.5, cut: getComputedStyle(node.querySelector(".card-row-preview")).textOverflow }; })()`);
  assert.deepEqual(fit, { inside: true, cut: "ellipsis" }, "the line keeps to the screen, its first line cut short, the task's name, time and chevron in view");
  assert.match(folded.outcome, /^PR watcher · \S/, "the task's name and when");
  assert.deepEqual({ open: folded.open, body: folded.body, icon: folded.icon, rawText: folded.rawText }, { open: "false", body: false, icon: true, rawText: false },
    "folded: no body, none of its text below the line");

  // --- opened in place: its whole text, the quote drawn as a quote -----------
  await app.evaluate(`${row("s0")}.querySelector(".card-row").click()`);
  await app.waitFor(`Boolean(${row("s0")}.querySelector(".used-card-body"))`, "the opened post");
  const opened = await app.evaluate(`(() => { const body = ${row("s0")}.querySelector(".used-card-body"); const quote = body.querySelector("blockquote.markdown-quote");
    return { open: ${row("s0")}.querySelector(".card-row").getAttribute("aria-expanded"), items: [...(quote?.querySelectorAll("li") || [])].map((item) => item.textContent),
      bar: quote ? getComputedStyle(quote).borderLeftStyle : "", raw: body.textContent.includes("> "), after: body.textContent.includes("Check them.") }; })()`);
  assert.deepEqual(opened, { open: "true", items: ["fix the flaky test", "rename the helper"], bar: "solid", raw: false, after: true });
  // A redraw (a new message arrives) keeps it open.
  await hub.addMessages("conv-script", [{ id: "u2", role: "user", content: "And the footer", status: "done", createdAt: at(0.5), metadata: { deliveryTargets: [MAIN.id] } }]);
  await app.waitFor(`Boolean(${row("u2")})`, "the new message");
  assert.equal(await app.evaluate(`${row("s0")}.querySelector(".card-row").getAttribute("aria-expanded")`), "true", "still open after a redraw");
  await app.evaluate(`${row("s0")}.querySelector(".card-row").click()`);
  await app.waitFor(`!${row("s0")}.querySelector(".used-card-body")`, "folded again");

  // --- waiting: under the running reply, with Send now and take back --------
  const order = await app.evaluate(`[...document.querySelectorAll("#message-list > .message-row")].map((node) => node.dataset.threadRoot || node.dataset.sessionsKind)`);
  assert.ok(order.indexOf("s1") > order.indexOf("r1"), `the waiting post stays under the running reply: ${order.join(",")}`);
  assert.equal((await app.evaluate(line("s1"))).kind, "script-post");
  assert.deepEqual(await app.evaluate(`[...${row("s1")}.querySelectorAll(".message-waiting button")].map((button) => button.getAttribute("aria-label"))`),
    ["Send this message now", "Take this message back"]);
});
