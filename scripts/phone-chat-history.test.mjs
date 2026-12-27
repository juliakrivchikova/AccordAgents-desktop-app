/** What an open chat holds: its own messages only, however slow the reads; what the phone kept, while the server is silent; its earlier pages, faces and pictures; the chat put away while it is open. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { PNG } from "pngjs";
import { eventually, everything, member, minutesAgo, reads, SLOW_ANSWERS, slowAnswers, stays, withPhone } from "./phone-suite.mjs";

const { defaultChatAvatarId } = createRequire(import.meta.url)("../dist/main/shared/chatAvatarCatalog.js");
const DREW = member("drew", { kind: "codex-cli", avatarId: "codex-cat" });
const TAYLOR = member("taylor", { avatarId: "claude-logo" });
const TIME = /^\d\d:\d\d$/;

const mine = (id, minutes, content) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes) });
const reply = (id, minutes, author, content, extra = {}) => ({ id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: minutesAgo(minutes), ...extra });
const running = (id, minutes, author, runId) => reply(id, minutes, author, "", { status: "pending", metadata: { runId } });
const png = (width, height) => PNG.sync.write(new PNG({ width, height }));

const wordsOf = async (phone) => (await phone.chat.messages()).map(({ words }) => words);
/** Every row of the list: a chat stands among the recent ones and in its project. */
const listed = async (phone) => (await phone.chats.sections()).flatMap(({ chats }) => chats);
const pageOf = (chat) => (request) => reads("timeline")(request) && request.query.conversationId === chat;

const twoChats = async (hub) => {
  await hub.createChat("a", { title: "Chat A", participants: [DREW], messages: [reply("a1", 5, DREW, "Only in A")] });
  await hub.createChat("b", { title: "Chat B", participants: [DREW], messages: [reply("b1", 4, DREW, "Only in B")] });
};

test("LIVE-6: an answer about one chat that comes late, or never, is not shown in another, nor over what came after it", () => withPhone({ seed: twoChats, onEveryPage: SLOW_ANSWERS }, async ({ phone, hub, gate, page }) => {
  const late = slowAnswers(page);
  const onlyB = async () => assert.deepEqual([await phone.screen(), await phone.chat.title(), await wordsOf(phone)], ["chat", "Chat B", ["Only in B"]]);
  await late.start("conversationId=a");
  await phone.openChat("Chat A", { read: false });
  await late.given();
  await phone.openChat("Chat B");
  await eventually(onlyB);
  // While A's old page is on its way, A gets something newer.
  await hub.updateMessages("a", [reply("a1", 5, DREW, "Only in A, rewritten")]);
  await late.letGo();
  await stays(1_000, "the late page is drawn within moments of its arrival", onlyB);

  await phone.openChat("Chat A");
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["Only in A, rewritten"]));
  await late.start("conversationId=a");
  await hub.updateMessages("a", [reply("a1", 5, DREW, "Only in A, twice rewritten")]);
  await late.given();
  await phone.openChat("Chat B");
  await hub.updateMessages("a", [reply("a1", 5, DREW, "Only in A, newest")]);
  await late.end();
  await phone.openChat("Chat A", { read: false });
  await phone.chat.says("newest");
  await late.letGo();
  await stays(1_000, "as above", async () => assert.deepEqual(await wordsOf(phone), ["Only in A, newest"]));

  await late.start("conversationId=a");
  await hub.updateMessages("a", [reply("a1", 5, DREW, "Only in A, unseen")]);
  await late.given();
  await phone.goToChats();
  await late.letGo();
  await stays(1_000, "as above", async () => assert.equal(await phone.screen(), "chats", "a chat that was left does not come back"));

  await phone.openChat("Chat B");
  await phone.relaunch();
  const answersAboutB = gate.hold(pageOf("b"));
  await phone.openChat("Chat A");
  await phone.openChat("Chat B", { read: false });
  assert.ok((await wordsOf(phone)).every((words) => words === "Only in B"), "a chat's name never stands over another's messages");
  answersAboutB();
  await eventually(onlyB);
}));

test("LIVE-6: a chat that cannot be read shows nothing of the one before it, and messages coming to both at once are each in their own chat, once", () => withPhone({ seed: twoChats }, async ({ phone, hub, gate }) => {
  await hub.addMessages("a", [running("live", 0, DREW, "run-a")]);
  await phone.openChat("Chat A");
  await hub.progress("a", "run-a", "Being written in A", { participantLabel: "@drew" });
  await phone.chat.says("Being written in A");
  await hub.quiet();
  await phone.chat.openLive("Being written in A");
  const readsAgain = gate.refuse(pageOf("b"), 500, "The hub could not answer.");
  await phone.notifications.tap({ chat: "b" });
  await eventually(async () => assert.deepEqual([await phone.screen(), await phone.chat.title()], ["chat", "Chat B"], "the reply being read is closed with its chat"));
  await stays(1_000, "the refused read ends within moments", async () => {
    const messages = await phone.chat.messages();
    assert.doesNotMatch(messages.map(({ words }) => words).join(), / A/);
    assert.ok(messages.every(({ running, stop }) => !running && !stop), "and nothing of its turn");
  });
  for (const time of ["first", "second"]) {
    await phone.chat.readAgain();
    await eventually(async () => assert.ok(await phone.chat.canReadAgain(), `the ${time} try that fails says so, and can be made again`));
  }
  readsAgain();

  await phone.goToChats();
  for (const [chat, id] of [["b", "b2"], ["a", "a2"], ["b", "b3"], ["a", "a3"]]) await hub.addMessages(chat, [reply(id, 0, DREW, `News ${id}`)]);
  await hub.updateMessages("a", [{ ...running("live", 0, DREW, "run-a"), status: "done", content: "Written in A" }]);
  const eachHasItsOwn = async (why) => {
    for (const [title, words] of [["Chat A", ["Only in A", "Written in A", "News a2", "News a3"]], ["Chat B", ["Only in B", "News b2", "News b3"]]]) {
      await phone.openChat(title);
      await eventually(async () => assert.deepEqual((await wordsOf(phone)).sort(), [...words].sort(), why));
    }
  };
  await eachHasItsOwn("at once");
  const answersAgain = gate.drop(reads());
  await phone.relaunch();
  await eachHasItsOwn("after a start, as the phone kept them");
  answersAgain();
  await eachHasItsOwn("after a start, read again");
}));

test("LIVE-7: while the server does not answer, a chat opens after a start with what the phone kept, a reply in progress included", () => withPhone({
  seed: (hub) => hub.createChat("kept", { title: "Kept", participants: [DREW], messages: [mine("ask", 3, "@drew write it"), running("live", 2, DREW, "run-1")] })
}, async ({ phone, hub, gate }) => {
  await phone.openChat("Kept");
  await hub.progress("kept", "run-1", "Half of the answer", { participantLabel: "@drew" });
  await phone.chat.says("Half of the answer");
  await hub.quiet();
  const answersAgain = gate.hold(everything);
  const closedAt = Date.now();
  await phone.relaunch();
  await phone.openChat("Kept", { read: false });
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["@drew write it", "Half of the answer"]));
  await phone.chat.openLive("Half of the answer");
  assert.equal((await phone.chat.live()).words, "Half of the answer");
  assert.ok(hub.requests.some((request) => request.at > closedAt && reads("chats", "timeline")(request)), "it did ask the server");
  answersAgain();
  await hub.updateMessages("kept", [{ ...running("live", 2, DREW, "run-1"), status: "done", content: "Half of the answer, and the rest." }]);
  await eventually(async () => assert.deepEqual([(await phone.chat.live()).state, (await phone.chat.live()).words], ["Done", "Half of the answer, and the rest."]));
}));

test("LIVE-8: news of a turn that comes late takes nothing back: not the text already written, not its end", () => withPhone({
  onEveryPage: SLOW_ANSWERS,
  async seed(hub) {
    await twoChats(hub);
    await hub.addMessages("a", [running("live-a", 1, DREW, "run-a")]);
    await hub.addMessages("b", [running("live-b", 1, DREW, "run-b")]);
  }
}, async ({ phone, hub, page }) => {
  const late = slowAnswers(page);
  const last = async () => { const { words, running: going } = (await phone.chat.messages()).at(-1); return [words, going]; };
  await phone.openChat("Chat A");
  await eventually(async () => assert.equal((await last())[1], true));

  // The page of the chat, asked before anything was written, comes after the text.
  await late.start("/v1/phone/timeline");
  await hub.updateMessages("a", [reply("a1", 5, DREW, "Only in A, rewritten")]);
  await late.given();
  await hub.progress("a", "run-a", "Written so far", { participantLabel: "@drew" });
  await eventually(async () => assert.deepEqual(await last(), ["Written so far", true]));
  await late.letGo();
  await phone.chat.says("Only in A, rewritten");
  await hub.progress("a", "run-a", "@drew is running...", { participantLabel: "@drew" });
  await stays(3_500, "the phone asks after a running reply every 1.5 s", async () => assert.deepEqual(await last(), ["Written so far", true]));

  await phone.openChat("Chat B");
  await eventually(async () => assert.equal((await last())[1], true));
  assert.doesNotMatch((await wordsOf(phone)).join(), /Written so far/, "the same member's turn in another chat has its own text");

  // What the reply said while it ran comes after it was cut off.
  await phone.openChat("Chat A");
  await late.start("/v1/phone/progress");
  await late.given();
  await hub.updateMessages("a", [{ ...running("live-a", 1, DREW, "run-a"), status: "error", content: "Interrupted before completion." }]);
  await eventually(async () => assert.deepEqual(await last(), ["Interrupted before completion.", false]));
  await late.letGo();
  await stays(2_000, "it would be drawn within moments", async () => {
    assert.deepEqual(await last(), ["Interrupted before completion.", false]);
    assert.equal((await phone.chat.messages()).length, 2, "one row for one turn");
  });
}));

test("LIVE-9: earlier messages are offered while there are any, come above in their order, also when they come late, and are not news", () => withPhone({
  onEveryPage: SLOW_ANSWERS,
  // The server gives eighty at a time; most of these are lines the phone does not show.
  seed: (hub) => hub.createChat("long", { title: "Long", participants: [DREW], createdAt: minutesAgo(700), messages: [
    mine("m1", 600, "Two pages earlier."), ...Array.from({ length: 79 }, (_, i) => ({ id: `e${i}`, role: "system", content: "", status: "done", createdAt: minutesAgo(550 - i) })),
    mine("m2", 400, "Two earlier."), reply("m3", 390, DREW, "One earlier."), ...Array.from({ length: 78 }, (_, i) => ({ id: `f${i}`, role: "system", content: "", status: "done", createdAt: minutesAgo(300 - i) })),
    mine("m4", 20, "Latest question?"), reply("m5", 10, DREW, "Latest answer.")
  ] })
}, async ({ phone, hub, page }) => {
  const askedBefore = () => hub.requests.filter(pageOf("long")).map(({ query }) => query.beforeMessageId);
  await phone.openChat("Long");
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["Latest question?", "Latest answer."]));
  assert.ok((await phone.chat.messages()).every(({ mark }) => TIME.test(mark)), "hers and a member's finished one say only when");
  assert.equal(await phone.chat.canShowEarlier(), true);
  await phone.chat.showEarlier();
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["Two earlier.", "One earlier.", "Latest question?", "Latest answer."]));
  assert.equal(askedBefore().at(-1), "f0", "asked for what is before the oldest it was given");

  const late = slowAnswers(page);
  await late.start("beforeMessageId");
  await phone.chat.showEarlier();
  await late.given();
  await phone.goToChats();
  await late.letGo();
  await stays(1_000, "the late page is taken in within moments", async () => assert.ok((await listed(phone)).every(({ mark }) => mark === "none")));
  await phone.openChat("Long");
  const whole = ["Two pages earlier.", "Two earlier.", "One earlier.", "Latest question?", "Latest answer."];
  await eventually(async () => assert.deepEqual(await wordsOf(phone), whole));

  // The newest page, read again, says there is more before it: the phone has that already.
  const before = askedBefore().length;
  await phone.chat.scroll(260);
  await eventually(() => assert.ok(askedBefore().length > before));
  await hub.quiet();
  assert.deepEqual([await phone.chat.canShowEarlier(), await wordsOf(phone)], [false, whole]);
}));

test("LIVE-9: members have the faces they have on the computer, and a picture in a message opens at its full size", () => {
  const GERA = member("gera", { kind: "codex-cli", avatarId: "custom:drawn-1" });
  const MORGAN = member("morgan");
  const ADMIN = member("admin", { kind: "codex-cli", roleConfigId: "administrator" });
  return withPhone({
    async seed(hub) {
      const [face, shot] = [await hub.putBlob(png(8, 8)), await hub.putBlob(png(900, 600))];
      await hub.publishCatalog({ avatars: { "custom:drawn-1": { mimeType: "image/png", blob: face } } });
      await hub.createChat("faces", { title: "Faces", participants: [DREW, TAYLOR, MORGAN, GERA, ADMIN], messages: [
        reply("f1", 9, DREW, "A picture chosen for it."), reply("f2", 8, TAYLOR, "Its model's logo."), reply("f3", 7, MORGAN, "Nothing chosen."), reply("f4", 6, GERA, "One drawn for it."), reply("f5", 5, ADMIN, "The assistant.", { participantLabel: "Chat Assistant" }),
        { ...reply("f6", 4, DREW, "Not a member any more."), participantId: undefined, participantLabel: "@claude-reviewer" },
        reply("f7", 3, GERA, "Look at this.", { metadata: { imageAttachments: [{ id: "shot", filename: "shot.png", mimeType: "image/png", sizeBytes: 900, width: 900, height: 600, storageKey: "attachments/shot.png", createdAt: minutesAgo(3), hubBlob: shot }] } })
      ] });
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Faces");
    await eventually(async () => assert.deepEqual(await phone.replies.faces(), {
      "@drew": "codex-cat", "@taylor": "claude-logo", "@morgan": defaultChatAvatarId("claude-code", MORGAN.id), "@gera": "drawn", "Chat Assistant": "accordagents-mark", "@claude-reviewer": "claude-logo"
    }));
    assert.equal(hub.requests.filter(reads("avatar")).length, 1, "a drawn face is fetched once, however many messages show it");

    await eventually(async () => assert.equal((await phone.chat.message("Look at this.")).pictures, 1));
    await phone.chat.openPicture("Look at this.");
    await eventually(async () => assert.deepEqual(await phone.replies.picture(), [900, 600]));
    await phone.back();
    assert.equal(await phone.screen(), "chat");
  });
});

test("LIVE-9: a chat archived while it is open says so, keeps its name and members, and shows the turn that was stopped with it", () => {
  const turn = running("turn", 1, DREW, "run-1");
  return withPhone({
    async seed(hub) {
      await hub.createChat("sleep", { title: "Sleep test", participants: [DREW], messages: [mine("ask", 2, "@drew sleep then say ok"), turn] });
      await hub.createChat("other", { title: "Other", participants: [TAYLOR] });
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Sleep test");
    await eventually(async () => assert.equal((await phone.chat.messages()).at(-1).running, true));
    assert.notEqual(await phone.chat.connection(), "Archived");
    await hub.changeChat("sleep", [{ type: "conversation.updated", metadata: { archived: true } }]);
    await hub.updateMessages("sleep", [{ ...turn, content: "Interrupted: the chat was archived.", status: "error" }]);
    await hub.addMessages("sleep", [{ id: "note", role: "system", content: "@drew was interrupted: the chat was archived.", status: "done", createdAt: minutesAgo(0) }]);
    await eventually(async () => {
      assert.equal(await phone.chat.connection(), "Archived");
      assert.equal((await phone.chat.message("Interrupted: the chat was archived.")).running, false);
    });
    assert.equal(await phone.chat.title(), "Sleep test");
    assert.match(await phone.members.button(), /^Members, 1$/);
    assert.ok((await phone.chat.messages()).every((message) => !message.running));
    await phone.goToChats();
    await eventually(async () => assert.ok((await listed(phone)).every(({ title }) => title === "Other")));
  });
});

test("LIVE-9: a turn that ends on a message kept out of the chat still ends, and leaves no row", () => withPhone({ seed: twoChats }, async ({ phone, hub }) => {
  const turn = running("turn", 0, DREW, "run-1");
  await phone.openChat("Chat A");
  await hub.addMessages("a", [turn]);
  await eventually(async () => assert.equal((await phone.chat.messages()).at(-1).running, true));
  await hub.updateMessages("a", [{ ...turn, content: "Awaiting user approval.", status: "done" }]);
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["Only in A"]));
}));

test("a table in a message is read as a table, and a break written in a cell is a break, except in code", () => withPhone({
  seed: (hub) => hub.createChat("table", { title: "Table", participants: [DREW], messages: [
    reply("t1", 5, DREW, ["Intro", "| Task | State |", "| --- | :---: |", "| one<br>two | `a<br>b` |", "After"].join("\n"))
  ] })
}, async ({ phone }) => {
  await phone.openChat("Table");
  await eventually(async () => assert.deepEqual(await wordsOf(phone), ["Intro Task State one two a<br>b After"]));
}));
