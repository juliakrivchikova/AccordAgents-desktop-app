/** Pairing: with her server from a code, with another one, what an earlier build left on the phone, and a phone taken off the server. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import QRCode from "qrcode";
import { startMobileHub } from "./mobile-hub-fixture.mjs";
import { heldByPhone, KEY_AS_TEXT, layDown, pairedBefore, pairedByRelay, waitingMessage } from "./phone-earlier.mjs";
import { asked, eventually, FIRST_SCREEN, member, minutesAgo, PAIRING_SCREEN, reads, stays, withPhone, writes } from "./phone-suite.mjs";

const DREW = member("drew");
const ASKS_FOR_A_CODE = /^Scan the code from your computer \(Settings → Device Pairing\) to connect this phone\./;
const PAIRED_THE_OLD_WAY = "This phone was paired the old way. Pair it again from Settings on your computer.";
const REMOVED = "This phone was removed from your server. Pair it again from your computer.";
const LOST_ITS_KEY = "This phone has lost its pairing key. Pair it again from your computer.";
const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const mine = (id, minutes, content) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes) });
const reply = (id, minutes, content) => ({ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content, status: "done", createdAt: minutesAgo(minutes) });
const chatOn = (hub, title, messages = []) => hub.createChat(title.toLowerCase().replaceAll(" ", "-"), { title, participants: [DREW], messages });

/** Every chat the phone lists, once each, by its title. */
const listed = async (phone) => [...new Set((await phone.chats.sections()).flatMap(({ chats }) => chats.map(({ title }) => title)))].sort();
const lists = (phone, ...titles) => eventually(async () => assert.deepEqual(await listed(phone), titles));
const says = (phone, note) => eventually(async () => assert.match(await phone.pairing.note(), note));
const asks = (phone, ...hosts) => eventually(async () => {
  const question = await phone.pairing.question();
  for (const host of hosts) assert.ok(question?.includes(host), `the question names ${host}: ${question}`);
  return question;
});
const hostOf = (hub) => new URL(hub.base).host;
const enrolled = (hub) => hub.requests.filter(({ method, path: at }) => method === "POST" && at === "/v1/phone/enroll").length;
const deviceIds = async (hub) => (await hub.phones()).map(({ deviceId }) => deviceId);
const takenOffTheServer = async (hub) => {
  const [{ inviteId }] = await hub.phones();
  await hub.call("PUT", "/v1/roster", { devices: [{ deviceId: hub.owner.originId, publicKeyDerBase64: hub.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }], resolvedInviteIds: [inviteId] });
};
/** Nothing stands beside a note that takes the place of the chats: neither search nor New chat. */
const nothingBeside = async (phone) => assert.deepEqual([await phone.chats.canSearch(), await phone.newChat.canStart()], [false, false], "no search and no New chat beside it");

/** The same, with another person's server beside hers. */
async function withTwoServers(options, scenario) {
  const other = await startMobileHub();
  try {
    await chatOn(other, "On the other server");
    await withPhone({ ...options, otherHubs: [other] }, (all) => scenario({ ...all, other }));
  } finally {
    await other.close();
  }
}

test("PAIR-1: a code asks first and names the server, and another server gets nothing this phone kept", () => withTwoServers({
  paired: false, seed: (hub) => chatOn(hub, "On hers")
}, async ({ phone, hub, other, gate, site, page }) => {
  const code = await hub.invite();
  await phone.pairing.open(code.url(site.origin));
  await asks(phone, hostOf(hub));
  assert.equal(await phone.pairing.address(), phone.home, "the code has left the address");
  await stays(800, "the phone could pair by itself while it asks", () => assert.equal(hub.requests.length, 0, "the server hears nothing before the yes"));
  await phone.pairing.answer("Cancel");
  await says(phone, ASKS_FOR_A_CODE);
  assert.deepEqual(await hub.phones(), [], "Cancel pairs nothing");

  await phone.pairing.open((await hub.invite()).url(site.origin));
  await asks(phone, hostOf(hub));
  await phone.pairing.acceptTwice();
  await lists(phone, "On hers");
  await stays(800, "the answer to a second pairing could still take the place of the chats", async () => assert.deepEqual(await listed(phone), ["On hers"]));
  assert.equal(enrolled(hub), 1, "two taps on the yes pair once");
  const [phoneOnHers] = await deviceIds(hub);
  const { words, keys } = await heldByPhone(page);
  assert.ok(keys.length > 0 && keys.every((key) => key === "cannot be read out"), `the phone's key: ${keys}`);
  assert.ok(!words.includes(KEY_AS_TEXT), "nor is it kept as text anywhere");

  // What waits for her server is hers alone.
  gate.drop(writes());
  await phone.openChat("On hers");
  await phone.composer.send("@drew a secret for her server");
  await eventually(() => assert.equal(asked(hub, "message.create").length, 1));

  const used = await other.invite();
  await phone.pairing.open(used.url(site.origin));
  assert.match(await asks(phone, hostOf(hub), hostOf(other)), /The chats on this phone and anything not sent yet are cleared/, "it says what replacing the pairing costs");
  await phone.pairing.answer("Keep current pairing");
  await eventually(async () => assert.equal(await phone.pairing.question(), undefined));
  await phone.goToChats();
  await lists(phone, "On hers");
  assert.equal(other.requests.length, 0, "the other server heard nothing");
  await phone.openChat("On hers");
  await phone.chat.says("a secret for her server");
  assert.equal((await phone.chat.message("a secret for her server")).faded, true, "the message still waits for her server");

  await phone.pairing.open((await other.invite()).url(site.origin));
  await asks(phone, hostOf(hub), hostOf(other));
  await phone.pairing.answer("Replace pairing");
  await lists(phone, "On the other server");
  assert.ok(!(await heldByPhone(page)).words.includes("a secret for her server"), "nothing kept for her server is left on the phone");
  await stays(1_500, "what still waited would go out with the first tries", () => assert.ok(!JSON.stringify(other.requests).includes("a secret"), "her message never reaches the other server"));
  const known = await deviceIds(other);
  assert.equal(known.length, 1);
  assert.notEqual(known[0], phoneOnHers, "another server gets another key");
}));

/** What the phone's camera sees all the time: this code. */
async function cameraOn(file, text) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "L" }).modules;
  const [width, height, dot] = [640, 480, Math.floor(440 / size)];
  const light = Buffer.alloc(width * height, 255);
  for (let y = 0; y < size * dot; y += 1) for (let x = 0; x < size * dot; x += 1) {
    if (data[Math.floor(y / dot) * size + Math.floor(x / dot)]) light[(y + 20) * width + x + 100] = 0;
  }
  await writeFile(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\nFRAME\n`), light, Buffer.alloc((width * height) / 2, 128)]));
}

test("PAIR-1: the installed app pairs from inside itself, by a pasted link or by its camera, and says why a code did not work", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "aa-phone-camera-"));
  const film = path.join(folder, "code.y4m");
  try {
    await withPhone({
      paired: false,
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${film}`],
      async seed(hub) {
        await chatOn(hub, "On hers");
        await cameraOn(film, (await hub.invite()).url("https://mobile.accordagents.com"));
      }
    }, async ({ phone, hub }) => {
      await says(phone, ASKS_FOR_A_CODE);
      await nothingBeside(phone);
      await phone.pairing.paste("https://mobile.accordagents.com/");
      await eventually(async () => assert.match(await phone.words(), /That link does not contain pairing details\./));

      const used = await hub.invite();
      await pairedBefore(hub, { sealed: true, code: used });
      await phone.pairing.paste(used.url("https://mobile.accordagents.com"));
      await asks(phone, hostOf(hub));
      await phone.pairing.answer("Pair");
      await says(phone, /already used or has expired\. Make a new one on your computer/);

      await phone.pairing.scan();
      await asks(phone, hostOf(hub));
      await phone.pairing.accept();
      await lists(phone, "On hers");
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("PAIR-2: a phone paired before keys were sealed stays paired and keeps its chats, and its key can no longer be read out", () => withPhone({
  paired: false, seed: (hub) => chatOn(hub, "Plans", [reply("d1", 8, "I need the shell.")])
}, async ({ phone, hub, gate, site, page }) => {
  const before = await pairedBefore(hub, { sealed: false });
  const { rows: { timeline }, local } = leftOnThePhone(before, []);
  await layDown(page, site, { version: 6, rows: { meta: before.meta, timeline }, local: { ...before.local, "chatList.v1": local["chatList.v1"].filter(({ id }) => id === "plans") } });
  assert.ok((await heldByPhone(page)).words.includes(KEY_AS_TEXT), "such a phone keeps its key as text");

  // The first start finds no server: it is paired and lists her chats. Their messages come with the server.
  const answersAgain = gate.drop(() => true);
  await phone.relaunch();
  await lists(phone, "Plans");
  answersAgain();
  await phone.relaunch();
  await lists(phone, "Plans");
  await eventually(async () => {
    const { words, keys } = await heldByPhone(page);
    assert.ok(!words.includes(KEY_AS_TEXT), "the text is gone");
    assert.ok(keys.length > 0 && keys.every((key) => key === "cannot be read out"), `the key: ${keys}`);
  });
  const relaunchedAt = Date.now();
  await phone.relaunch();
  await phone.openChat("Plans");
  await phone.chat.says("I need the shell.");
  await hub.quiet();
  const since = hub.requests.filter(({ at }) => at >= relaunchedAt);
  assert.ok(since.length > 0 && since.every(({ status }) => status === undefined || status < 400), `every request of the sealed key is taken: ${JSON.stringify(since.filter(({ status }) => status >= 400))}`);
  assert.deepEqual(await deviceIds(hub), [before.deviceId], "the same phone, not paired again");
}));

test("PAIR-3: the code leaves the address, pairing again is the same phone, and an old relay pairing is cleared and said once", () => withPhone({
  paired: false, seed: (hub) => chatOn(hub, "Hygiene")
}, async ({ phone, hub, site, page }) => {
  const relayKey = "a".repeat(43);
  await phone.pairing.open(`${site.origin}/?rid=rv-old&route=route-old&cap=CAP-OLD#k=${relayKey}`);
  await says(phone, ASKS_FOR_A_CODE);
  await nothingBeside(phone);
  assert.equal(await phone.pairing.address(), phone.home, "a link made the old way leaves the address too");
  assert.ok(!(await heldByPhone(page)).words.includes(relayKey), "and pairs nothing");

  const relay = pairedByRelay("of-the-relay");
  await layDown(page, site, relay);
  for (const launch of ["the first launch", "every one until it is paired"]) {
    await phone.relaunch(PAIRING_SCREEN);
    await eventually(async () => assert.equal(await phone.pairing.note(), PAIRED_THE_OLD_WAY, launch));
    await nothingBeside(phone);
  }
  await eventually(async () => assert.ok(!(await heldByPhone(page)).words.includes("of-the-relay"), "nothing of the old pairing is kept"));

  const pair = async () => {
    await phone.pairing.open((await hub.invite()).url(site.origin));
    await asks(phone, hostOf(hub));
    await phone.pairing.accept();
    await lists(phone, "Hygiene");
    assert.equal(await phone.pairing.address(), phone.home, "the code has left the address");
    assert.equal(await phone.pairing.note(), "", "no note is left");
    return deviceIds(hub);
  };
  const first = await pair();
  assert.equal(first.length, 1);
  assert.deepEqual(await pair(), first, "paired again it is the same phone, not a second one");

  // A phone that is paired with the server and still holds the old pairing drops it without a word.
  const before = await pairedBefore(hub, { sealed: true });
  await layDown(page, site, { version: 7, rows: { ...relay.rows, meta: [...relay.rows.meta, ...before.meta] }, local: { ...relay.local, ...before.local } });
  await phone.relaunch();
  await phone.goToChats();
  await lists(phone, "Hygiene");
  await eventually(async () => assert.ok(!(await heldByPhone(page)).words.includes("of-the-relay")));
  assert.ok(!(await phone.words()).includes("the old way"));
}));

/** What a phone on the build of 2026-12-24 holds: `waits` for its server, an answered permission, an unread chat, and a row no chat owns, kept since much older builds. */
function leftOnThePhone(before, waits) {
  const row = (chat, id, minutes, content, extra) => ({ id: `${chat}:${id}`, sourceId: id, messageId: id, runId: id, conversationId: chat, role: "participant", participantLabel: "@drew", participantId: DREW.id, content, status: "done", createdAt: minutesAgo(minutes), receivedAt: minutesAgo(minutes), ...extra });
  const chat = (id, title, last, minutes) => ({ id, title, group: "AccordAgents", snippet: last, who: "drew:", updatedAt: minutesAgo(minutes), lastMessageAt: minutesAgo(minutes), running: false, participants: ["@drew"],
    members: [{ id: DREW.id, handle: "drew", mentionHandle: "drew", displayName: "@drew", roleLabel: "Software Engineer", kind: "claude-code", isAssistant: false, roleConfigId: "software-engineer", cloudRun: false, runtime: { effort: "Default effort", mode: "Manual" } }], activity: [] });
  const answer = { eventId: "answer-1", conversationId: "plans", kind: "card.answer", payload: { cardId: "perm", cardKind: "permission", answer: { approve: true, draftOverride: { command: "ls" } }, label: "Allow" },
    createdAt: minutesAgo(3), order: (Date.now() - 180_000) * 1_000, status: "queued", attempts: 2, updatedAt: minutesAgo(3), hub: true, hubServer: before.server, ops: 3, lastError: "Your server answered 503.", failedAt: minutesAgo(3) };
  const orphan = row("plans", "orphan", 60, "A row no chat owns.");
  delete orphan.conversationId;
  return {
    version: 7,
    rows: {
      meta: [...before.meta, { key: "chatTitles", titles: { plans: "Plans", other: "Other" } }, { key: "unreadConversations", ids: ["other"] }],
      outbox: [...waits, answer], timeline: [row("plans", "d1", 8, "I need the shell."), orphan],
      sendFailures: [{ entryId: "answer-1", kind: "card.answer", conversationId: "plans", text: "Allow", cause: "http", reason: "Your server answered 503.", attempt: 2, at: minutesAgo(3), chatTitle: "Plans" }]
    },
    local: {
      ...before.local, "chatList.v1": [chat("plans", "Plans", "I need the shell.", 8), chat("other", "Other", "News for you.", 6)], "chatListAt.v1": minutesAgo(3), "unreadConversationIds.v1": ["other"],
      "controlCards.v1": { plans: [{ id: "perm", kind: "permission", conversationId: "plans", title: "Use the shell", summary: "Use the shell", requesterLabel: "@drew", options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }],
        allowsCustomAnswer: false, allowsCancel: false, status: "pending", createdAt: minutesAgo(7), draftOverride: { command: "ls" }, requesterParticipantId: DREW.id, receivedAt: minutesAgo(7) }] },
      "controlCardSent.v1": { perm: { at: minutesAgo(3), eventId: "answer-1", outcome: "Allow", operationId: "answer-1" } },
      "queueOps.v1": "1", "internalSystemRowsDropped.v1": "1", "timelinePages.v1": { plans: { hasMoreBefore: false, beforeMessageId: "d1" } }
    }
  };
}

test("PAIR-4: a phone on the build of today opens the new one still paired, what it had not sent goes out once, and an answered card is not asked again", () => withPhone({
  paired: false,
  async seed(hub) {
    await chatOn(hub, "Plans", [reply("d1", 8, "I need the shell.")]);
    await chatOn(hub, "Other", [reply("o1", 6, "News for you.")]);
    await hub.raiseApproval("plans", { id: "perm", conversationId: "plans", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId, toolName: "Bash", capability: "shell",
      status: "pending", request: { command: "ls" }, summary: "Use the shell", createdAt: minutesAgo(7), updatedAt: minutesAgo(7) });
  }
}, async ({ phone, hub, gate, site, page }) => {
  const before = await pairedBefore(hub, { sealed: true });
  const waiting = { server: before.server, chat: "plans", targets: [DREW.id] };
  await layDown(page, site, leftOnThePhone(before, [
    waitingMessage({ ...waiting, id: "wait-1", words: "@drew written before the update", minutes: 5, tried: true }),
    waitingMessage({ ...waiting, id: "wait-2", words: "@drew and this picture", minutes: 4, picture: DOT })
  ]));

  // The first start on the new build finds no server: what the phone holds is all it has.
  const answersAgain = gate.drop(() => true);
  await phone.relaunch();
  await phone.goToChats();
  await lists(phone, "Other", "Plans");
  const marks = async () => Object.fromEntries((await phone.chats.sections()).flatMap(({ chats }) => chats.map(({ title, mark }) => [title, mark])));
  assert.deepEqual(await marks(), { Other: "unread", Plans: "none" }, "what was read stays read");
  await phone.openChat("Plans");
  const hers = async () => (await phone.chat.messages()).filter(({ from }) => from === "me").map(({ words, faded }) => [words, faded]);
  await eventually(async () => assert.deepEqual(await hers(), [["@drew written before the update", true], ["@drew and this picture", true]], "both wait in their chat"));
  // The new app has no cards of the one before it: until it has read them again there is none, and so none that asks.
  await (async () => assert.deepEqual(await phone.cards.waiting(), [], "the permission is answered already and does not ask again"))();

  answersAgain();
  await phone.putAway();
  await phone.comeBack();
  await eventually(async () => assert.deepEqual((await hers()).map(([, faded]) => faded), [false, false]));
  await hub.quiet();
  const { messages } = await hub.storage.getConversation("plans");
  assert.deepEqual(messages.filter(({ role }) => role === "user").map(({ id, content }) => [id, content]), [["wait-1", "@drew written before the update"], ["wait-2", "@drew and this picture"]], "each once, in order, as the old build named it");
  assert.equal(messages.find(({ id }) => id === "wait-2").metadata.imageAttachments.length, 1, "with its picture");
  const [answer, ...more] = (await hub.phoneOps()).filter(({ opId }) => opId === "answer-1");
  assert.ok(answer && more.length === 0, "her answer reached the server once");
  assert.deepEqual(asked(hub, "card.answer").map(({ opId, answer: given }) => [opId, given.approve]), [["answer-1", true]]);
  await stays(1_000, "a card the server still lists could ask again after the read", async () => assert.deepEqual((await phone.cards.waiting()).flatMap(({ answers }) => answers), []));
  assert.deepEqual((await phone.chat.messages()).filter(({ running }) => !running).map(({ words }) => words), ["I need the shell.", "@drew written before the update", "@drew and this picture"], "only what the server has");
  assert.deepEqual(await deviceIds(hub), [before.deviceId], "never paired again");
  assert.equal(enrolled(hub), 1, "nor asked to be");
}));

test("PAIR-4: a phone whose key is gone from its storage says so in place of its chats, and paired again it has them back", () => withPhone({
  paired: false, seed: (hub) => chatOn(hub, "Alpha")
}, async ({ phone, hub, site, page }) => {
  const before = await pairedBefore(hub, { sealed: true });
  await layDown(page, site, { version: 7, rows: { meta: before.meta.filter(({ key }) => key === "hub-pairing") }, local: before.local });
  await phone.relaunch(PAIRING_SCREEN);
  await eventually(async () => assert.equal(await phone.pairing.note(), LOST_ITS_KEY));
  await nothingBeside(phone);
  await phone.pairing.paste((await hub.invite()).url("https://mobile.accordagents.com"));
  await asks(phone, hostOf(hub));
  await phone.pairing.accept();
  await lists(phone, "Alpha");
}));

test("PAIR-4: a server older than the app works with is said on a paired phone, whose chats stay, and is not paired with", () => withPhone({
  seed: (hub) => chatOn(hub, "Alpha")
}, async ({ phone, hub, gate, site }) => {
  gate.answer(({ path: at }) => at === "/v1/health", { hubId: hub.hubId, protocol: 1 });
  await phone.relaunch();
  await eventually(async () => assert.match(await phone.words(), /Update AccordAgents on your computer/));
  await phone.openChat("Alpha");
  await phone.pairing.open((await hub.invite()).url(site.origin));
  await asks(phone, hostOf(hub));
  await phone.pairing.answer("Pair again");
  await eventually(async () => assert.match(await phone.words(), /Update AccordAgents on your computer, then pair this phone again\./));
  assert.equal(enrolled(hub), 1, "its code is not spent");
}));

/** On a removed phone, by a new code pasted in the app. */
async function pairAgain(phone, hub) {
  await phone.pairing.paste((await hub.invite()).url("https://mobile.accordagents.com"));
  await asks(phone, hostOf(hub));
  await phone.pairing.answer("Pair again");
  await eventually(async () => assert.equal((await hub.phones()).length, 1));
  // The server knows the phone before the phone has its answer and goes to its chats.
  await eventually(async () => assert.notEqual(await phone.screen(), PAIRING_SCREEN));
}

for (const where of ["on New chat", "with the search open"]) {
  test(`PAIR-5: a phone taken off the server ${where} says so in place of all else, now and at its next start`, () => withPhone({
    async seed(hub) {
      await chatOn(hub, "Alpha");
      await chatOn(hub, "Beta");
    }
  }, async ({ phone, hub }) => {
    if (where === "on New chat") {
      await phone.newChat.open();
    } else {
      await phone.chats.search("alpha");
      await lists(phone, "Alpha");
    }
    const [removed] = await deviceIds(hub);
    await takenOffTheServer(hub);
    await phone.putAway();
    await phone.comeBack();
    const saysSo = async () => {
      await eventually(async () => assert.equal(await phone.pairing.note(), REMOVED));
      assert.equal(await phone.screen(), PAIRING_SCREEN);
      await nothingBeside(phone);
      assert.deepEqual(await listed(phone), []);
      assert.ok(!(await phone.words()).includes("alpha"), "the search is closed and empty");
    };
    await saysSo();
    await phone.relaunch(PAIRING_SCREEN);
    await saysSo();
    await pairAgain(phone, hub);
    assert.ok(!(await deviceIds(hub)).includes(removed), "the key that was taken off is not used again");
    await phone.relaunch();
    await phone.goToChats();
    await lists(phone, "Alpha", "Beta");
  }));
}

test("PAIR-5: what a removed phone holds is kept and not offered again and again; paired again, it goes out once", () => withPhone({
  seed: (hub) => chatOn(hub, "Alpha")
}, async ({ phone, hub }) => {
  await phone.openChat("Alpha");
  await hub.quiet();
  await takenOffTheServer(hub);
  await phone.composer.send("@drew after the removal");
  await eventually(async () => assert.equal(await phone.pairing.note(), REMOVED));
  const tries = () => hub.requests.filter(writes("message.create")).length;
  const tried = tries();
  assert.ok(tried > 0);
  await stays(6_000, "an unanswered message is tried again after 2 and after 4 seconds", () => assert.equal(tries(), tried, "a server that no longer knows the phone is not asked again"));

  await pairAgain(phone, hub);
  await eventually(async () => assert.deepEqual((await hub.storage.getConversation("alpha")).messages.map(({ content }) => content), ["@drew after the removal"]));
  assert.equal(asked(hub, "message.create").length, 1);
  await phone.openChat("Alpha");
  assert.equal(await phone.sendLog.offered(), undefined, "nothing waits any more");
}));

test("PAIR-5: the link of a new code asks on a removed phone as it does on any other", () => withPhone({ seed: (hub) => chatOn(hub, "Alpha") }, async ({ phone, hub, site }) => {
  await takenOffTheServer(hub);
  await phone.pairing.open((await hub.invite()).url(site.origin));
  await stays(2_000, "the server refuses the removed key after the question is drawn", () => eventually(async () => assert.ok((await phone.pairing.question())?.includes(hostOf(hub)), "the question stands"), { timeoutMs: 1_000 }));
}));

test("PAIR-5: paired again from inside the app, the chats are back at once", () => withPhone({ seed: (hub) => chatOn(hub, "Alpha") }, async ({ phone, hub }) => {
  await takenOffTheServer(hub);
  await phone.putAway();
  await phone.comeBack();
  await eventually(async () => assert.equal(await phone.pairing.note(), REMOVED));
  await pairAgain(phone, hub);
  await phone.goToChats();
  await eventually(async () => assert.deepEqual(await listed(phone), ["Alpha"]), { timeoutMs: 4_000 });
}));

test("PAIR-5: a key that was taken off is not used again when a send was the first to learn of it", () => withPhone({ seed: (hub) => chatOn(hub, "Alpha") }, async ({ phone, hub }) => {
  await phone.openChat("Alpha");
  await hub.quiet();
  const [removed] = await deviceIds(hub);
  await takenOffTheServer(hub);
  await phone.composer.send("@drew after the removal");
  await eventually(async () => assert.equal(await phone.pairing.note(), REMOVED));
  await pairAgain(phone, hub);
  assert.ok(!(await deviceIds(hub)).includes(removed), "another key");
}));

test("PAIR-6: pairing with another server from Settings lands on its chats, and the start after that is an ordinary one", () => withTwoServers({
  seed: (hub) => chatOn(hub, "On hers")
}, async ({ phone, hub, other, site }) => {
  await phone.openSettings();
  await hub.quiet();
  const newChatReads = () => hub.requests.filter(reads("new-chat")).length;
  const before = newChatReads();
  await phone.pairing.open((await other.invite()).url(site.origin));
  await asks(phone, hostOf(hub), hostOf(other));
  assert.equal(await phone.screen(), PAIRING_SCREEN, "nothing covers the question");
  await nothingBeside(phone);
  assert.equal(newChatReads(), before, "New chat is not opened under it");
  await phone.pairing.answer("Replace pairing");
  await lists(phone, "On the other server");
  await stays(1_000, "New chat opens a moment after an ordinary start", async () => assert.equal(await phone.screen(), "chats"));
  await phone.relaunch(FIRST_SCREEN);
}));
