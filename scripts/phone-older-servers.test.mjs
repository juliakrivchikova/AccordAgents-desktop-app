/**
 * The new phone app with a server older than itself: a phone updates by
 * itself, her server when she updates her computer. The server of each
 * release here runs from its own sources, taken from its tag, and the phone
 * comes to it from today's app, as an update brings it.
 *
 * Not in `npm run test:phone`, because it needs the tags:
 * `npm run test:phone:older-servers`. This is Playwright's Chromium, not the
 * installed phone.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { member, pairPage, startMobileHub } from "./mobile-hub-fixture.mjs";
import { handsOnNew, NEW_APP, startPhone, until } from "./phone-builds.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const UNKNOWN = "Unknown operation kind.";
const NO_FILES = "Your server runs an older program that cannot store attached files yet. Update your server on your computer and try again.";
/** What each release lacks; what is not named here works as with today's server. */
const RELEASES = [
  // The oldest server today's app works with.
  { tag: "v1.11.4", refuses: ["turn.edit", "request.stop"], files: false, forks: false, callFrom: "Your server answered 404: Not found." },
  { tag: "v1.11.23", refuses: ["turn.edit"], files: true, forks: true, callFrom: "taken" }
];

const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const DREW = member("drew");
const TAYLOR = member("taylor");
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const user = (id, minutesAgo, content, target) => ({ id, role: "user", content, status: "done", createdAt: at(minutesAgo), metadata: { deliveryTargets: [target.id] } });
const reply = (id, minutesAgo, who, content, metadata = {}, status = "done") =>
  ({ id, role: "participant", participantId: who.id, participantLabel: `@${who.handle}`, content, status, createdAt: at(minutesAgo), metadata });
const running = (id, minutesAgo, who, sourceMessageId, metadata) => reply(id, minutesAgo, who, "", { runId: `turn-${sourceMessageId}-${who.id}`, sourceMessageId, ...metadata }, "pending");

/** The server of a release, compiled from its sources: the directory `startMobileHub` takes. */
async function serverOf(tag) {
  // By its real path: esbuild places what it writes by it.
  const folder = await mkdtemp(path.join(await realpath(tmpdir()), `aa-server-${tag}-`));
  const sources = execFileSync("git", ["archive", tag, "src"], { cwd: repoRoot, maxBuffer: 1024 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", folder], { input: sources });
  await symlink(path.join(repoRoot, "node_modules"), path.join(folder, "node_modules"));
  const dist = path.join(folder, "dist/main");
  await build({ entryPoints: ["hub", "main", "shared"].map((part) => path.join(folder, `src/${part}/**/*.ts`)), outbase: path.join(folder, "src"), outdir: dist, format: "cjs", platform: "node", logLevel: "error" });
  return { dist, remove: () => rm(folder, { recursive: true, force: true }) };
}

async function fillServer(hub) {
  await hub.createChat("team", { title: "Team", participants: [DREW, TAYLOR], messages: [user("t1", 5, "@drew check the tests", DREW), running("t1-r", 4, DREW, "t1")] });
  await hub.claimTurn("team", "t1", DREW.id);
  await hub.raiseApproval("team", { id: "permission", conversationId: "team", requesterParticipantId: TAYLOR.id, requesterHandle: "taylor", requesterRoleConfigId: TAYLOR.roleConfigId,
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Run npm test",
    request: { kind: "toolPermission", agentMode: "default", toolName: "Bash", toolInput: { command: "npm test" } }, createdAt: at(1), updatedAt: at(1) });
  await hub.raiseChoice("team", reply("asks", 1, TAYLOR, "Which?", { pendingChoice: { id: "choice", question: "Which?", options: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }], status: "pending", createdAt: at(1) } }));

  await hub.createChat("site", { title: "Site", participants: [MAIN], metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: [
    user("u1", 3, "Fix the login page", MAIN), running("r1", 2.9, MAIN, "u1"),
    user("u2", 2, "And the signup page", MAIN), running("q-u2", 1.9, MAIN, "u2", { turnQueued: true }), user("u3", 1, "Then the tests", MAIN), running("q-u3", 0.9, MAIN, "u3", { turnQueued: true })
  ] });
  for (const id of ["u1", "u2", "u3"]) await hub.claimTurn("site", id, MAIN.id);

  // One turn far above the newest page of its chat, and a request that waits for its answer.
  const item = { targetParticipantId: TAYLOR.id, targetHandle: "taylor", prompt: "...", status: "running", createdAt: at(199), updatedAt: at(199) };
  await hub.createChat("long", { title: "Long", participants: [DREW, TAYLOR], messages: [
    user("l1", 200, "Do the big thing", DREW), running("far", 199, DREW, "l1"),
    ...Array.from({ length: 90 }, (_, index) => reply(`n${index}`, 190 - index, TAYLOR, `Note ${index}`)),
    reply("task", 5, DREW, "@taylor Pick a colour.", { participantRequest: { id: "b1", requesterParticipantId: DREW.id, requesterHandle: "drew", source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: at(5), updatedAt: at(5), items: [item] } })
  ] });
  await hub.claimTurn("long", "l1", DREW.id);
  await hub.createChat("quiet", { title: "Quiet", participants: [DREW], messages: [reply("q1", 60, DREW, "Hello")] });
  await hub.publishCatalog({ newChat: { projects: [{ path: "/Users/u/site", label: "site" }], assistant: { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" }, members: [] } });
}

for (const release of RELEASES) test(`the new phone app works with the server of ${release.tag}`, { timeout: 120_000 }, async (t) => {
  const { dist, remove } = await serverOf(release.tag);
  t.after(remove);
  const hub = await startMobileHub({ dist });
  t.after(() => hub.close());
  const phone = await startPhone({ engine: chromium, hub });
  t.after(() => phone.close());
  const { app } = phone;
  const now = handsOnNew(app);
  const rows = () => app.evaluate("phone.rows.get()");
  const row = async (id) => (await rows()).find((item) => item.id === id);
  const asked = (call) => app.evaluate(`phone.server.${call}.then(() => "taken", (error) => failureOf(error).reason)`);

  await fillServer(hub);
  await phone.openToday();
  await app.evaluate("navigator.serviceWorker.ready.then(() => true)");
  await pairPage(app, { hub, siteOrigin: phone.origin });
  phone.deploy(NEW_APP);
  await phone.openNew();
  await app.waitFor(`document.body.innerText.includes("Team")`, "the chats are on screen");
  await phone.updated();
  await phone.openHarness();
  await now.listed();

  await t.test("chats and pages are read, answers are followed as they are written and to their end", async () => {
    assert.deepEqual((await now.chats()).map((chat) => chat.title).sort(), ["Long", "Quiet", "Site", "Team"]);
    assert.deepEqual(await now.unread(), []);
    await now.openChat("team");
    await hub.progress("team", `turn-t1-${DREW.id}`, "Half of the ans", { agentProgress: { messageId: "t1-r" } });
    await until("the words being written", async () => (await row("t1-r")).content === "Half of the ans");
    await hub.rewriteMessage("team", reply("t1-r", 4, DREW, "The whole answer", { sourceMessageId: "t1", runId: `turn-t1-${DREW.id}` }));
    await until("the finished answer", async () => (await row("t1-r")).status === "done" && (await row("t1-r")).content === "The whole answer");
    await hub.writeMessage("quiet", reply("q2", 0, DREW, "Something new"));
    await until("the other chat is marked", async () => (await now.unread()).join() === "quiet");

    await now.openChat("long");
    await app.evaluate(`phone.data.readEarlier("long")`);
    await until("the earlier page", async () => (await row("far"))?.status === "pending");
    await hub.rewriteMessage("long", reply("far", 199, DREW, "All of it is done", { sourceMessageId: "l1", runId: `turn-l1-${DREW.id}` }));
    await hub.finishTurn("long", "l1", DREW.id);
    await until("its end", async () => (await row("far")).content === "All of it is done");
  });

  await t.test("all she does is taken, or refused with a reason", async () => {
    const turn = (id) => `operations.turnOf(phone.rows.get().find((row) => row.id === ${JSON.stringify(id)}), phone.chat.get().members)`;
    const card = (id) => `phone.data.opened.get().team.page.cards.find((card) => card.id === ${JSON.stringify(id)})`;
    const message = (payload) => `operations.sendMessage(phone.chat.get(), phone.rows.get(), ${payload})`;
    const acts = [
      ["team", `operations.answerCard(${card("permission")}, { option: "allow" })`],
      ["team", `operations.answerCard(${card("choice")}, { option: "a", note: "for now" })`],
      ["team", message(`{ content: "@taylor and @nobody look" }`)],
      ["team", message(`{ content: "@taylor a picture", attachments: [{ dataBase64: "iVBORw0KGgo=", mimeType: "image/png", filename: "shot.png", width: 1, height: 1 }] }`)],
      ["site", `operations.editQueued("site", [${turn("q-u2")}], { editId: "edit-1", action: "hold" })`],
      ["site", `operations.sendNow("site", ${turn("r1")}, ${turn("q-u3")})`],
      ["site", `operations.stopTurn("site", { ...${turn("q-u2")}, memberStop: true })`],
      ["long", `operations.stopRequest("long", "task", ${JSON.stringify(TAYLOR.id)})`],
      ["quiet", `operations.removeNote("quiet", "q1")`],
      ["quiet", `operations.pinChat("quiet", true)`],
      ["quiet", `operations.pinChat("quiet", false)`],
      ["quiet", `operations.startChat({ title: "Fresh", participants: [${JSON.stringify(member("drew", { id: "t-new" }))}] }, { content: "Hello" })`]
    ];
    for (const [chat, entries] of acts) {
      await now.openChat(chat);
      await now.add(entries);
    }
    await until("everything is answered", async () => (await now.entries()).every((entry) => entry.status !== "queued"));
    const refused = (await now.entries()).filter((entry) => entry.status !== "acked");
    assert.deepEqual(refused.map((entry) => [entry.kind, entry.lastError]).sort(), release.refuses.map((kind) => [kind, UNKNOWN]).sort());
    assert.deepEqual([(await hub.card("permission")).answer.approve, (await hub.card("choice")).answer], [true, { selectedOptionId: "a", note: "for now" }]);
    const { messages } = await hub.storage.getConversation("team");
    assert.equal(messages.find((item) => item.content === "@taylor a picture").metadata.imageAttachments.length, 1);
  });

  await t.test("a file waits, saying why, until the server can keep it", async () => {
    await now.openChat("team");
    const [id] = await now.add(`operations.sendMessage(phone.chat.get(), phone.rows.get(), { content: "@taylor a file", attachments: [{ kind: "file", dataBase64: btoa("hello"), mimeType: "text/plain", filename: "a.txt" }] })`);
    const entry = async () => (await now.entries()).find((item) => item.eventId === id);
    if (release.files) return until("it is taken", async () => (await entry()).status === "acked");
    await until("it says why", async () => (await entry()).lastError?.includes(NO_FILES));
    assert.equal((await entry()).status, "queued");
    assert.equal(await app.evaluate("phone.server.health().then((health) => Boolean(health.fileAttachmentsSupported))"), false, "the composer can know it before she sends");
  });

  await t.test("what the server does not know yet is told apart from a failure", async () => {
    const offer = await app.evaluate(`phone.server.newChat({ conversationId: "quiet", participantId: ${JSON.stringify(DREW.id)} })`);
    assert.deepEqual([offer.options.projects.length, offer.fork !== undefined], [1, release.forks]);
    assert.equal(await asked("machineStarts()"), "Your server answered 404: Not found.");
    assert.equal(await asked("alertCallFrom()"), release.callFrom);
    assert.match(await asked(`newestPage("no-such-chat")`), /^This chat is not on your server\.$/);
  });

  await t.test("a push names its chat", async () => {
    await phone.allowNotifications();
    // The page itself hears nothing meanwhile, so it has not seen it already.
    hub.setGate((request) => request.path === "/v1/phone/notices" ? undefined : { drop: true });
    await hub.raiseApproval("quiet", { id: "later", conversationId: "quiet", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId,
      toolName: "Bash", capability: "shell", status: "pending", request: { command: "ls" }, summary: "Use Bash", createdAt: at(0), updatedAt: at(0) });
    await phone.push();
    const shown = () => app.evaluate("navigator.serviceWorker.ready.then((registration) => registration.getNotifications()).then((all) => all.map(({ body, data }) => ({ body, chat: data.conversationId })))");
    await until("the notification", async () => (await shown()).some((one) => one.body === "Approval needed in Quiet" && one.chat === "quiet"));
    assert.deepEqual(phone.faults, []);
  });
});
