/**
 * The update of a phone in use to the new app, the way back to today's, and
 * the update again: both real builds on one address, against a real hub, in
 * Chrome's engine and in the iPhone's. Whatever she left unsent arrives once
 * and in her order, the phone stays paired, nothing turns unread and a card
 * she answered does not ask again.
 *
 * Not an installed app: the pages are tabs of Playwright's browsers.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { member, pairPage, startMobileHub } from "./mobile-hub-fixture.mjs";
import { handsOnNew, handsOnToday, NEW_APP, startPhone, TODAYS_APP, until } from "./phone-builds.mjs";

const DREW = member("drew");
const REFUSAL = "Only a member of this chat writes here.";
const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const reply = (id, minutesAgo, content) => ({ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content, status: "done", createdAt: at(minutesAgo) });

async function fillServer(hub) {
  for (const id of ["team", "news", "quiet"]) await hub.createChat(id, { title: `The ${id} chat`, participants: [DREW], messages: [reply(`${id}-1`, 30, `Hello from ${id}`)] });
  for (const id of ["card-1", "card-2", "card-3"]) {
    await hub.raiseApproval("team", { id, conversationId: "team", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId,
      toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Run npm test",
      request: { kind: "toolPermission", agentMode: "default", toolName: "Bash", toolInput: { command: "npm test" } }, createdAt: at(1), updatedAt: at(1) });
  }
  await hub.publishCatalog({ roles: { "software-engineer": "Engineer", administrator: "Chat Assistant" },
    newChat: { projects: [], assistant: { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" }, members: [] } });
}

for (const engine of [chromium, webkit]) {
  // CI installs the engines itself (release.yml): without one there it fails instead of proving nothing.
  const skip = process.env.CI || existsSync(engine.executablePath()) ? false : `Playwright's ${engine.name()} is not installed`;
  test(`in ${engine.name()} a phone in use survives the update, the way back and the update again`, { skip, timeout: 230_000 }, async (t) => {
    for (let tries = 1; ; tries += 1) {
      const hub = await startMobileHub();
      const phone = await startPhone({ engine, hub });
      try {
        return await survives({ hub, phone });
      } catch (error) {
        // Where the engine fell the run proves nothing, and is made anew; anything else that failed has failed.
        if (tries === 3 || !phone.engineBroke()) throw error;
        t.diagnostic(`made anew, for the engine itself fell: ${error.message}`);
      } finally {
        await phone.close();
        await hub.close();
      }
    }
  });
}

async function survives({ hub, phone }) {
  /** Each step stands on the one before it. */
  const step = async (name, run) => {
    try {
      await run();
    } catch (error) {
      error.message = `${name}: ${error.message}`;
      throw error;
    }
  };
  const { app } = phone;
  const today = handsOnToday(app);
  const now = handsOnNew(app);
  const writes = ({ method, path }) => (method === "POST" && path === "/v3/ops") || (method === "PUT" && path.startsWith("/v1/blobs/"));
  const nothingGoes = () => hub.setGate((request) => writes(request) ? { drop: true } : undefined);
  /** The server refuses the message with this text, and takes nothing else. */
  const refuseOnly = (text) => hub.setGate((request) => !writes(request) ? undefined
    : request.ops?.every((op) => op.message?.content === text) ? { status: 200, body: { results: request.ops.map(({ opId }) => ({ opId, status: "rejected", reason: REFUSAL })) } } : { drop: true });
  /** Her messages of a chat on the server, in its order. */
  const hers = async (id) => (await hub.storage.getConversation(id)).messages.filter((message) => message.role === "user").map((message) => message.content);
  const owed = async (hands) => (await hands.entries()).filter((entry) => entry.status === "queued").map((entry) => entry.eventId);
  /** What reached the server, and what it answered. */
  const arrived = () => hub.opsRequests.flatMap(({ ops, results }) => ops.map(({ opId }) => [opId, results.find((result) => result.opId === opId)?.status]));
  /** A page that went away before it was answered: the next one sends the same again, and the server says that it has it. */
  const isUnheard = (id) => hub.requests.some(({ ops, isAnswered }) => isAnswered === false && ops?.some(({ opId }) => opId === id));
  const takenOnce = (ids) => assert.deepEqual(arrived().filter(([id, said]) => ids.includes(id) && !(said === "duplicate" && isUnheard(id))).sort(), [...ids].sort().map((id) => [id, "accepted"]));
  const sent = [];
  /** All of it reached the server and was taken, each once. */
  const arrivesOnce = async (ids) => {
    await until("all of it arrives", () => ids.every((id) => arrived().some(([one]) => one === id)), 45_000);
    await phone.keptAsTaken(ids);
    takenOnce(ids);
    sent.push(...ids);
  };
  const picturesOf = async (content) => (await hub.storage.getConversation("team")).messages.find((message) => message.content === content).metadata.imageAttachments?.length;
  const isAllowed = async (id) => { const { state, answer } = await hub.card(id); return state === "answered" && answer.approve; };
  const isPinned = async (id) => (await hub.storage.getConversation(id)).metadata.pinned;
  /** The marks of the chats she sent nothing to: her own message, gone out while the list was on screen, marks its chat in both apps. */
  const news = async (hands) => (await hands.unread()).filter((id) => ["news", "quiet"].includes(id));
  const chatNamed = async (title) => (await hub.storage.listConversations()).find((chat) => chat.title === title);

  await fillServer(hub);
  await phone.openToday();
  // WebKit may never end a first install that the page leaves at once, as pairing does; an installed app updates whatever happens.
  await app.evaluate("navigator.serviceWorker.ready.then(() => true)");
  await pairPage(app, { hub, siteOrigin: phone.origin });

  let left;
  await step("today's app is left with all that can wait", async () => {
    // It misses what is written between its first look at the list and its first question for changes.
    await until("today's app listens", () => hub.requests.filter(({ path }) => path === "/v1/phone/changes").length >= 2);
    await hub.writeMessage("news", reply("news-2", 0, "Something new"));
    await until("the chat is marked", async () => (await today.unread()).includes("news"));
    await today.openChat("team");
    refuseOnly("Refused before the update");
    await today.write("Refused before the update");
    await until("it is refused", async () => (await today.entries()).some((entry) => entry.status === "refused" && entry.lastError === REFUSAL));
    nothingGoes();
    await today.write("First");
    await today.write("Second, with a picture", { picture: true });
    await today.allow("card-1");
    await today.back();
    await today.pin("quiet");
    await today.startChat("Started before the update");
  });

  await step("its page, still open during the update, goes on", async () => {
    phone.deploy(NEW_APP);
    await phone.update();
    await today.back();
    await today.openChat("team");
    await today.write("Third, on the old page");
    left = await owed(today);
    assert.equal(left.length, 8);
  });

  await step("the new app first starts without a connection", async () => {
    phone.siteIsDown(true);
    hub.setGate(() => ({ drop: true }));
    await phone.openNew();
    for (const title of ["The team chat", "Started before the update"]) await app.waitFor(`document.body.innerText.includes(${JSON.stringify(title)})`, title);
  });

  await step("once there is one, all of it arrives by itself", async () => {
    phone.siteIsDown(false);
    hub.setGate(undefined);
    await arrivesOnce(left);
    assert.deepEqual(await hers("team"), ["First", "Second, with a picture", "Third, on the old page"]);
    assert.equal(await picturesOf("Second, with a picture"), 1);
    assert.equal(await isAllowed("card-1"), true);
    assert.equal(await isPinned("quiet"), true);
    assert.deepEqual(await hers((await chatNamed("Started before the update")).id), ["Started before the update"]);
    await phone.openHarness();
    await now.listed();
    assert.deepEqual(await news(now), ["news"]);
    assert.deepEqual((await now.entries()).filter((entry) => entry.status !== "acked").map((entry) => [entry.payload.content, entry.lastError]), [["Refused before the update", REFUSAL]]);
    assert.equal((await hub.phones()).length, 1);
  });

  await step("the new app is left with all that can wait, and is open while today's comes back", async () => {
    await now.openChat("news");
    await now.back();
    await hub.writeMessage("quiet", reply("quiet-2", 0, "Something new here"));
    await until("the chat is marked", async () => (await news(now)).join() === "quiet");
    await now.openChat("team");
    refuseOnly("Refused in the new app");
    await now.write("Refused in the new app");
    await until("it is refused", async () => (await now.entries()).filter((entry) => entry.status === "refused").length === 2);
    nothingGoes();
    await now.write("Fourth, in the new app");
    await now.write("Fifth, with a picture", { picture: true });
    await now.allow("card-2");
    await now.pin("news");
    await now.startChat("Started in the new app", [member("drew", { id: "t-new" })]);
    phone.deploy(TODAYS_APP);
    await phone.update();
    await now.write("Sixth, on the new page");
    left = await owed(now);
    assert.equal(left.length, 8);
  });

  await step("today's app has all of it, and sends it", async () => {
    hub.setGate(() => ({ drop: true }));
    await phone.openToday();
    assert.deepEqual((await owed(today)).sort(), [...left].sort());
    await until("its list", async () => (await today.chats()).some((chat) => chat.title === "Started in the new app"));
    await today.openChat("team");
    await until("the messages it had kept", async () => (await today.words()).includes("Hello from team"));
    await today.back();
    nothingGoes();
    await today.openChat("team");
    await until("the card she has not answered asks", () => today.asks("card-3"));
    for (const id of ["card-1", "card-2"]) assert.equal(await today.asks(id), false, `${id} was answered`);
    hub.setGate(undefined);
    await arrivesOnce(left);
    assert.deepEqual((await hers("team")).slice(3), ["Fourth, in the new app", "Fifth, with a picture", "Sixth, on the new page"]);
    assert.equal(await picturesOf("Fifth, with a picture"), 1);
    assert.equal(await isAllowed("card-2"), true);
    assert.equal(await isPinned("news"), true);
    assert.deepEqual(await hers((await chatNamed("Started in the new app")).id), ["Started in the new app"]);
    await hub.quiet();
    assert.deepEqual(await news(today), ["quiet"]);
    assert.equal(await today.asks("card-2"), false);
  });

  await step("closed for the next update, the phone goes on where it was", async () => {
    nothingGoes();
    await today.write("Seventh, back in today's app");
    await today.allow("card-3");
    left = await owed(today);
    await phone.shut();
    phone.deploy(NEW_APP);
    hub.setGate(undefined);
    await phone.openNew();
    await arrivesOnce(left);
    await phone.updated();
    assert.equal((await hers("team")).at(-1), "Seventh, back in today's app");
    assert.equal(await isAllowed("card-3"), true);
    await phone.openHarness();
    await now.listed();
    assert.deepEqual(await news(now), ["quiet"]);
    assert.equal((await hub.phones()).length, 1);
    await hub.quiet();
    takenOnce(sent);
    assert.deepEqual(phone.faults, []);
  });
}
