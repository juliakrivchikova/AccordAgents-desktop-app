/**
 * The phone app's data in TypeScript over what the old app leaves on a phone,
 * against a real hub. The old app pairs, reads and is left with one of
 * everything that can wait for the server; the new code opens the same
 * database on the same address, sends each once, reads, follows and shows an
 * answer as it is written. Then back: what the new code left, the old app
 * sends.
 *
 * This is desktop Chrome, not the installed phone.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { attachApp, freePort, launchChrome, member, openChat, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";
import { buildOldPhoneApp } from "./old-phone-app.mjs";

const CDP_PORT = await freePort();
const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const DREW = member("drew");
const TAYLOR = member("taylor");
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const user = (id, minutesAgo, content, target) => ({ id, role: "user", content, status: "done", createdAt: at(minutesAgo), ...(target ? { metadata: { deliveryTargets: [target.id] } } : {}) });
const reply = (id, minutesAgo, who, content, metadata, status = "done") =>
  ({ id, role: "participant", participantId: who.id, participantLabel: `@${who.handle}`, content, status, createdAt: at(minutesAgo), metadata });
const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const until = async (what, check, timeoutMs = 20_000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`never happened: ${what}`);
};

async function fillServer(hub) {
  await hub.createChat("conv-team", { title: "Team", participants: [DREW, TAYLOR], messages: [
    user("ask", 40, "@taylor fix the button"),
    reply("reply", 39, TAYLOR, "Done: the button is no longer cut off.", { sourceMessageId: "ask" }),
    { id: "note", role: "system", content: "Done", status: "done", createdAt: at(38), metadata: { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "reply", participantId: TAYLOR.id, participantLabel: "@taylor" } } },
    user("t1", 5, "@drew check the tests", DREW),
    reply("t1-r", 4, DREW, "", { runId: `turn-t1-${DREW.id}`, sourceMessageId: "t1" }, "pending")
  ] });
  await hub.claimTurn("conv-team", "t1", DREW.id);
  for (const id of ["card-1", "card-2"]) {
    await hub.raiseApproval("conv-team", { id, conversationId: "conv-team", requesterParticipantId: TAYLOR.id, requesterHandle: "taylor", requesterRoleConfigId: TAYLOR.roleConfigId,
      toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Run npm test",
      request: { kind: "toolPermission", agentMode: "default", toolName: "Bash", toolInput: { command: "npm test" } }, createdAt: at(1), updatedAt: at(1) }, { participantId: TAYLOR.id });
  }

  const waiting = (messageId, minutesAgo) => reply(`q-${messageId}`, minutesAgo, MAIN, "", { runId: `turn-${messageId}-${MAIN.id}`, sourceMessageId: messageId, turnQueued: true }, "pending");
  await hub.createChat("conv-main", { title: "Site", participants: [MAIN], metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: [
    user("u1", 3, "Fix the login page", MAIN), reply("r1", 2.9, MAIN, "", { runId: `turn-u1-${MAIN.id}`, sourceMessageId: "u1" }, "pending"),
    user("u2", 2, "And the signup page", MAIN), waiting("u2", 1.9), user("u3", 1, "Then the tests", MAIN), waiting("u3", 0.9)
  ] });
  for (const id of ["u1", "u2", "u3"]) await hub.claimTurn("conv-main", id, MAIN.id);

  const item = (target, handle, extra = {}) => ({ targetParticipantId: target, targetHandle: handle, prompt: "...", status: "running", createdAt: at(5), updatedAt: at(4), ...extra });
  const batch = (id, who, items, extra = {}) => ({ id, requesterParticipantId: who.id, requesterHandle: who.handle, source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: at(5), updatedAt: at(4), items, ...extra });
  await hub.createChat("conv-wait", { title: "Waiting", participants: [DREW, TAYLOR], messages: [
    user("w1", 6, "@drew pick a colour"),
    reply("task", 5, DREW, "@taylor Pick a colour.", { sourceMessageId: "w1", participantRequest: batch("b1", DREW, [item(TAYLOR.id, "taylor", { replyMessageId: "interim" })]) }),
    reply("interim", 4.5, TAYLOR, "I asked @drew.", { sourceMessageId: "task", requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } }),
    reply("own", 4.4, TAYLOR, "@drew Which shade?", { sourceMessageId: "task", participantRequest: batch("b2", TAYLOR, [item(DREW.id, "drew")], { servesRequestId: "task" }) })
  ] });
  // One turn far above the newest page of its chat.
  await hub.createChat("conv-long", { title: "Long", participants: [MAIN, DREW], messages: [
    user("l1", 200, "Do the big thing", MAIN), reply("long", 199, MAIN, "", { runId: `turn-l1-${MAIN.id}`, sourceMessageId: "l1" }, "pending"),
    ...Array.from({ length: 90 }, (_, index) => reply(`n${index}`, 190 - index, DREW, `Note ${index}`, {}))
  ] });
  await hub.claimTurn("conv-long", "l1", MAIN.id);
  await hub.call("PUT", "/v1/catalog", { catalog: { version: 1, publishedAt: new Date().toISOString(), roles: { "software-engineer": "Engineer", administrator: "Chat Assistant" }, prompts: [], skills: [], avatars: {},
    newChat: { projects: [{ path: "/Users/u/site", label: "site" }], defaultProject: "/Users/u/site", assistant: { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" },
      members: [{ configId: "c-drew", uses: 4, participant: member("drew", { id: "t-drew", participantConfigId: "c-drew" }) }] } } });
}

/** One of everything she can do, through the old app, while operations do not reach the server. */
async function leaveOneOfEach(app) {
  const seen = (selector) => app.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector);
  const click = async (selector) => {
    await seen(selector);
    await app.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const queued = (kind, count = 1) => app.waitFor(`AccordAgentsMobile.listOutboxEntries().then((entries) => entries.filter((entry) => entry.kind === ${JSON.stringify(kind)}).length === ${count})`, `${count} ${kind} kept`);
  const type = (id, text) => app.evaluate(`(() => { const input = document.getElementById(${JSON.stringify(id)}); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const back = () => click("#back-to-chats");

  await openChat(app, "conv-team");
  await seen('[data-card-id="card-1"] button');
  await app.evaluate(`[...document.querySelectorAll('[data-card-id="card-1"] button')].find((button) => /allow/i.test(button.textContent)).click()`);
  await queued("card.answer");
  await click(".finished-note-close");
  await queued("message.remove");
  // What the Stop button calls; it stands on a row only while the row shows no steps.
  await app.evaluate(`AccordAgentsMobile.stopRunFromPhone("turn-t1-${DREW.id}", "conv-team")`);
  await queued("turn.stop");
  await app.evaluate(`AccordAgentsMobile.addPendingAttachments([new File([Uint8Array.from(atob(${JSON.stringify(PICTURE)}), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" })])`);
  await type("composer-input", "@taylor and @nobody look at this");
  await app.evaluate(`document.getElementById("composer-form").requestSubmit()`);
  await queued("message.system");
  await back();

  await openChat(app, "conv-main");
  const row = (id) => `#message-list .message-row[data-thread-root="${id}"]`;
  await seen(`${row("u3")}.is-queued`);
  await click(`${row("u3")} .message-queued-send button`);
  // One for each message that waits.
  await queued("turn.stop", 3);
  await click(`${row("u2")} .message-bubble`);
  await click(`${row("u2")} .is-edit`);
  await queued("turn.edit");
  await seen(`${row("u2")} .message-queued-editor textarea`);
  await app.evaluate(`document.querySelector(${JSON.stringify(`${row("u2")} .message-queued-editor textarea`)}).value = "And the signup page, too"`);
  await click(`${row("u2")} .is-save`);
  await queued("turn.edit", 2);
  await back();

  await openChat(app, "conv-wait");
  await click("#chat-members-button");
  await seen("#members-sheet-list [data-stop-wait]");
  await click("#members-sheet-list [data-stop-wait]");
  await queued("request.stop");
  await click("#members-sheet-close");
  await back();

  await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id="conv-wait"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
  await app.waitFor(`!document.getElementById("chat-actions-sheet").hidden`, "the chat's actions");
  await click("#chat-actions-pin");
  await queued("conversation.pin");

  await click("#new-chat-button");
  await seen('#new-chat-members-button');
  await app.waitFor(`document.getElementById("new-chat-start").disabled === false || document.getElementById("new-chat-input").offsetParent !== null`, "New chat is open");
  await type("new-chat-input", "start with the login page");
  await app.waitFor(`!document.getElementById("new-chat-start").disabled`, "she can start it");
  await click("#new-chat-start");
  await queued("conversation.create");
}

test("what the old app left waiting reaches the server once, and the chats are read, followed and shown", { timeout: 240_000 }, async (t) => {
  const hub = await startMobileHub();
  const old = await buildOldPhoneApp();
  const harness = await build({ entryPoints: [path.resolve(import.meta.dirname, "../src/mobile/page/harness.test-helpers.ts")], bundle: true, format: "iife", target: "es2022", write: false });
  // Beside the old app, and so under the policy the site sends with every page.
  await writeFile(path.join(old.root, "harness.html"), "<!doctype html><title>AccordAgents</title><script src=\"/harness.js\"></script>");
  await writeFile(path.join(old.root, "harness.js"), harness.outputFiles[0].text);
  const site = await serveMobileShell({ hubOrigins: [hub.base], root: () => old.root });
  const profile = await tempProfile("aa-phone-data-");
  const chrome = launchChrome({ port: CDP_PORT, profile, url: `${site.origin}/` });
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await old.remove();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const go = async (address, ready) => {
    await app.send("Page.navigate", { url: `${site.origin}${address}` });
    await app.waitFor(`location.pathname === ${JSON.stringify(address)} && Boolean(globalThis.${ready})`, `${address} is up`);
  };
  const listed = () => app.waitFor("phone.data.list.get().askedAt > new Date(performance.timeOrigin).toISOString()", "the list is read");
  const entries = () => app.evaluate("phone.queue.state.get().entries");
  const rows = () => app.evaluate("phone.rows.get()");
  const open = async (id) => {
    await app.evaluate(`phone.openChat(${JSON.stringify(id)})`);
    await app.waitFor(`phone.data.opened.get()[${JSON.stringify(id)}]?.newest.state === "idle" && Boolean(phone.data.opened.get()[${JSON.stringify(id)}].page)`, `${id} is read`);
  };
  const writes = (request) => request.path === "/v3/ops" || (request.method === "PUT" && request.path.startsWith("/v1/blobs/"));

  await fillServer(hub);
  app = await attachApp({ port: CDP_PORT });
  await pairPage(app, { hub, siteOrigin: site.origin, query: "qa=1" });
  hub.setGate((request) => writes(request) ? { drop: true } : undefined);
  await leaveOneOfEach(app);
  const left = await app.evaluate("AccordAgentsMobile.listOutboxEntries()");
  assert.deepEqual([...new Set(left.map((entry) => entry.kind))].sort(), ["card.answer", "conversation.create", "conversation.pin", "message.created", "message.remove", "message.system", "request.stop", "turn.edit", "turn.stop"]);
  assert.ok(left.every((entry) => entry.status === "queued"), "nothing reached the server yet");

  await t.test("before it is sent, all of it shows", async () => {
    await go("/harness.html", "phone");
    assert.deepEqual((await entries()).map((entry) => entry.eventId).sort(), left.map((entry) => entry.eventId).sort());
    await listed();
    const started = left.find((entry) => entry.kind === "conversation.create").conversationId;
    const chats = await app.evaluate("phone.chats.get().map((chat) => ({ id: chat.id, title: chat.title, snippet: chat.snippet, pinned: chat.pinned }))");
    assert.deepEqual(chats.find((chat) => chat.id === started), { id: started, title: "start with the login page", snippet: "start with the login page" });
    assert.equal(chats.find((chat) => chat.id === "conv-wait").pinned, true);
    await open("conv-team");
    const team = await rows();
    assert.equal(team.some((row) => row.id === "note"), false, "the note she removed stays away");
    const mine = team.find((row) => row.content === "@taylor and @nobody look at this");
    assert.deepEqual([mine.sending.status, mine.addressees, mine.attachments.length], ["queued", [TAYLOR.id], 1]);
    assert.deepEqual(team.at(-1), mine, "the line for @nobody is on no timeline");
  });

  await t.test("each reaches the server once", async () => {
    hub.setGate(undefined);
    await app.evaluate("phone.queue.send()");
    await app.waitFor(`phone.queue.state.get().entries.every((entry) => entry.status !== "queued")`, "everything is answered", 30_000);
    assert.deepEqual((await entries()).filter((entry) => entry.status !== "acked").map((entry) => [entry.kind, entry.lastError]), []);
    // In each chat in the order she did it, and a Send now as one: an older name of it would stop the turn.
    const byChat = (one, other) => one[0].localeCompare(other[0]);
    const arrived = hub.opsRequests.flatMap((request) => request.ops.map((op) => [op.conversationId, op.opId, op.kind === "turn.sendNow"]));
    const did = left.sort((one, other) => one.order - other.order).map((entry) => [entry.conversationId, entry.eventId, entry.payload.sendNow === true]);
    assert.deepEqual(arrived.sort(byChat), did.sort(byChat));
    const { messages } = await hub.storage.getConversation("conv-team");
    const sent = messages.find((message) => message.content === "@taylor and @nobody look at this");
    assert.deepEqual([sent.metadata.deliveryTargets, sent.metadata.imageAttachments.length], [[TAYLOR.id], 1]);
    await until("her message is on the page and not twice", async () => {
      const mine = (await rows()).filter((row) => row.id === sent.id);
      return mine.length === 1 && !mine[0].sending;
    });
  });

  await t.test("a page is read, the feed brings what changes, an answer shows as it is written", async () => {
    await open("conv-main");
    assert.deepEqual((await rows()).map((row) => row.id), ["u1", "r1", "u2", "q-u2", "u3", "q-u3"]);
    await hub.progress("conv-main", `turn-u1-${MAIN.id}`, "Half of the ans", { agentProgress: { messageId: "r1" } });
    await until("the words being written", async () => (await rows()).find((row) => row.id === "r1").content === "Half of the ans");
    assert.equal(await app.evaluate(`phone.data.opened.get()["conv-main"].page.events.find((event) => event.id === "r1").content`) !== "Half of the ans", true, "live words are not in what is kept");
    await hub.rewriteMessage("conv-main", reply("r1", 2.9, MAIN, "The whole answer", { sourceMessageId: "u1", runId: `turn-u1-${MAIN.id}` }));
    await until("the finished answer", async () => {
      const answer = (await rows()).find((row) => row.id === "r1");
      return answer.content === "The whole answer" && answer.status === "done";
    });
    await hub.writeMessage("conv-wait", reply("news", 0, DREW, "Blue it is.", { sourceMessageId: "w1" }));
    await until("the other chat is marked", async () => (await app.evaluate("phone.unread.ids.get()")).includes("conv-wait"));
    await open("conv-wait");
    assert.equal((await app.evaluate("phone.unread.ids.get()")).includes("conv-wait"), false);
  });

  await t.test("a turn far above ends on a phone that was closed meanwhile", async () => {
    await open("conv-long");
    await app.evaluate(`phone.data.readEarlier("conv-long")`);
    await until("the running answer", async () => (await rows()).find((row) => row.id === "long")?.status === "pending");
    await until("it is kept on the phone", () => app.evaluate(`new Promise((resolve, reject) => {
      const opening = indexedDB.open("accordagents-mobile-control");
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const asking = opening.result.transaction("pages").objectStore("pages").get("conv-long");
        asking.onsuccess = () => { opening.result.close(); resolve(Boolean(asking.result?.events.some((event) => event.id === "long"))); };
      };
    })`));
    await app.send("Page.navigate", { url: "about:blank" });
    await hub.rewriteMessage("conv-long", reply("long", 199, MAIN, "All of it is done", { sourceMessageId: "l1", runId: `turn-l1-${MAIN.id}` }));
    await hub.finishTurn("conv-long", "l1", MAIN.id);
    // The page comes while the list held still says that turn runs.
    hub.setGate((request) => request.path === "/v1/phone/chats" ? { delayMs: 1_000 } : undefined);
    try {
      await go("/harness.html", "phone");
      await open("conv-long");
      await until("its end", async () => (await rows()).find((row) => row.id === "long")?.content === "All of it is done");
    } finally {
      hub.setGate(undefined);
    }
  });

  await t.test("what the server refuses says why", async () => {
    const refused = (call) => app.evaluate(`phone.server.${call}.then(() => "taken", (error) => error.message)`);
    assert.match(await refused(`wakeMachine("no-such-machine")`), /no key to start that machine/);
    assert.match(await refused(`closeAlert("no-such-alert")`), /no such alert/i);
    assert.equal(await refused("alertCallFrom()"), "taken");
    await app.evaluate(`phone.openChat("no-such-chat")`);
    await app.waitFor(`phone.data.opened.get()["no-such-chat"].newest.failure?.cause === "no-chat"`, "the chat is not there");
  });

  await t.test("without a connection the chats open from the phone, and it says so", async () => {
    hub.setGate(() => ({ drop: true }));
    await go("/harness.html", "phone");
    await app.evaluate(`phone.openChat("conv-team")`);
    await app.waitFor(`phone.data.opened.get()["conv-team"]?.page?.cards.length > 0`, "the other kept chat, with its cards");
    await app.evaluate(`phone.openChat("conv-main")`);
    await until("the kept chat", async () => (await rows()).some((row) => row.content === "The whole answer"));
    assert.ok((await app.evaluate("phone.chats.get().map((chat) => chat.id)")).includes("conv-main"));
    await app.waitFor("phone.connected.get() === false", "not connected");
    hub.setGate(undefined);
    await app.waitFor("phone.connected.get() === true", "connected again", 15_000);
  });

  await t.test("back in the old app, what the new code left reaches the server once", async () => {
    hub.setGate((request) => writes(request) ? { drop: true } : undefined);
    const ids = await app.evaluate(`(async () => {
      const picture = { dataBase64: ${JSON.stringify(PICTURE)}, mimeType: "image/png", filename: "shot.png", width: 1, height: 1 };
      const card = phone.data.opened.get()["conv-team"].page.cards.find((item) => item.id === "card-2");
      const entries = [
        ...operations.sendMessage(phone.chats.get().find((chat) => chat.id === "conv-main"), phone.rows.get(), { content: "Written in the new app", attachments: [picture] }),
        ...operations.answerCard(card, { option: "allow" }),
        ...operations.startChat({ title: "Started in the new app", participants: [${JSON.stringify(member("drew", { id: "t-new" }))}] }, { content: "Hello" })
      ];
      await phone.queue.add(entries);
      return entries.map((entry) => entry.eventId);
    })()`);
    const started = await app.evaluate(`phone.chats.get().find((chat) => chat.title === "Started in the new app").id`);
    await go("/", "AccordAgentsMobile");
    await app.waitFor(`Boolean(document.querySelector('.mobile-chat-row[data-conversation-id="${started}"]'))`, "the chat the server has not made yet is in the list");
    await openChat(app, "conv-team");
    await app.waitFor(`document.querySelector('[data-card-id="card-2"]')?.classList.contains("control-card-folded")`, "the answered card does not ask again");
    hub.setGate(undefined);
    await app.waitFor(`AccordAgentsMobile.listOutboxEntries().then((all) => ${JSON.stringify(ids)}.every((id) => all.find((entry) => entry.eventId === id).status === "acked"))`, "the old app knows all of it was taken", 40_000);
    assert.deepEqual(hub.opsRequests.flatMap((request) => request.ops.map((op) => op.opId)).filter((id) => ids.includes(id)).sort(), [...ids].sort());
    const { messages } = await hub.storage.getConversation("conv-main");
    assert.equal(messages.find((message) => message.id === ids[0]).metadata.imageAttachments.length, 1);
  });
});
