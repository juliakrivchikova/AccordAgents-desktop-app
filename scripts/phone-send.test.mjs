/** Sending from the phone: what became of a message, the queue of messages no member has taken yet, what travels with one. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { asked, eventually, everything, member, minutesAgo, reads, SLOW_ANSWERS, slowAnswers, stays, withPhone, writes } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { withPickedElements } = require("../dist/main/shared/pickedElements.js");
const { hubTurnRunId } = require("../dist/main/shared/hubOps.js");
const DREW = member("drew");
const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const TIME = /^\d\d:\d\d$/;

const mine = (id, minutes, content, targets) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes), ...(targets ? { metadata: { deliveryTargets: targets.map((one) => one.id) } } : {}) });
const reply = (id, minutes, author, content, extra = {}) => ({ id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: minutesAgo(minutes), ...extra });
const running = (id, minutes, author, sourceMessageId, metadata) => reply(id, minutes, author, "", { status: "pending", metadata: { runId: `run-${id}`, sourceMessageId, ...metadata } });
/** A chat led by a main session, its messages given by the scenario. */
const ledByMain = (title, participants, messages) => ({ title, participants: [MAIN, ...participants], createdAt: minutesAgo(31), messages, metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" } });

const messagesOf = async (hub, chat) => (await hub.storage.getConversation(chat)).messages;
/** What the chat shows of her own messages. */
const myMessages = async (phone) => (await phone.chat.messages()).filter(({ from }) => from === "me").map(({ words, mark, faded }) => ({ words, mark, faded }));
const sentPlainly = (words) => (row) => row.words === words && TIME.test(row.mark) && !row.faded;
/** It is all she has written in this chat: there once, as any message. */
const standsOnce = async (phone, words, why) => assert.deepEqual((await myMessages(phone)).map((row) => [row.words, sentPlainly(words)(row)]), [[words, true]], why);
/** What stands under a message of hers, line by line: what it waits for, with what she can do about it. */
const under = (page, words) => page.run((see, text) => {
  const row = see.message(text);
  const lines = [];
  for (let at = see.one("article", row); at !== row; at = at.parentElement) for (let next = at.nextElementSibling; next; next = next.nextElementSibling) lines.push(see.words(next));
  return lines.filter((line) => line && line !== "Open its thread");
}, words);
const WAITS_TO_GO = ["Waiting to send Stop"];
const WAITS_FOR_DREW = ["Waiting for your computer to start it… (@drew) Stop"];
/** Counts the messages the phone draws from now until something she did leaves it: under each it writes a time. */
const countDrawn = (page) => page.run(() => {
  const { get } = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
  const { fetch } = globalThis;
  let hasLeft = false;
  globalThis.drawnBefore = 0;
  Object.defineProperty(Intl.DateTimeFormat.prototype, "format", { configurable: true, get() { if (!hasLeft) globalThis.drawnBefore += 1; return get.call(this); } });
  globalThis.fetch = (...request) => { hasLeft ||= String(request[0].url || request[0]).includes("/v3/ops"); return fetch(...request); };
});

test("SEND-1: a message sent while another is still going out waits its turn, and drawing a long chat holds neither back", () => withPhone({
  seed: (hub) => hub.createChat("long", { title: "Long chat", participants: [DREW], messages: Array.from({ length: 40 }, (_, index) => (
    index % 2 ? reply(`h${index}`, 60 - index, DREW, `Earlier line ${index}`) : mine(`h${index}`, 60 - index, `Earlier line ${index}`))) })
}, async ({ phone, hub, gate, page }) => {
  await phone.openChat("Long chat");
  await phone.chat.says("Earlier line 39");
  await phone.chat.drawSlowly();
  await phone.composer.type("@drew the first");
  await countDrawn(page);
  const letThrough = gate.hold(writes());
  const tapped = Date.now();
  await phone.composer.send();
  await eventually(() => assert.equal(asked(hub, "message.create").length, 1));
  const leftAt = hub.requests.find(writes("message.create")).at;
  assert.ok(leftAt - tapped < 1_000, `it left ${leftAt - tapped} ms after the tap`);
  const drawn = await page.run(() => globalThis.drawnBefore);
  assert.ok(drawn <= 1, `nothing but the message itself is drawn before it leaves: ${drawn} were`);

  await phone.composer.send("@drew the second");
  await eventually(async () => assert.deepEqual((await myMessages(phone)).slice(-2).map(({ words, faded }) => [words, faded]), [["@drew the first", true], ["@drew the second", true]]));
  assert.equal(asked(hub, "message.create").length, 1, "the second waits on the phone");
  letThrough();
  await eventually(async () => assert.deepEqual((await messagesOf(hub, "long")).slice(-2).map(({ content }) => content), ["@drew the first", "@drew the second"]));
}));

test("SEND-2: while the server is down a message fades and says that it waits, each failed try is in the log with its reason, and it is taken once when the server is back", () => withPhone({
  seed: (hub) => hub.createChat("marks", { title: "Marks", participants: [DREW] })
}, async ({ phone, hub, gate, page }) => {
  await phone.openChat("Marks");
  assert.equal(await phone.sendLog.offered(), undefined, "nothing failed yet");
  const answersAgain = gate.drop(everything);
  await phone.composer.send("@drew are you there?");
  await eventually(async () => {
    assert.equal(await phone.chat.connection(), "Not connected");
    assert.deepEqual((await myMessages(phone)).map(({ words, mark, faded }) => [words, TIME.test(mark), faded]), [["@drew are you there?", true, true]]);
    assert.deepEqual(await under(page, "@drew are you there?"), WAITS_TO_GO);
  });
  const failures = async () => (await phone.sendLog.read()).tries;
  await eventually(async () => assert.match((await failures())[0].count, /^\d+ tries, \d\d:\d\d(–\d\d:\d\d)?$/, "tried again by itself, tries that failed alike in one line"));

  const takesAgain = gate.refuse(writes(), 503, "The hub could not answer.");
  answersAgain();
  await eventually(async () => assert.equal((await failures())[0].why, "Your server answered 503: The hub could not answer."), { timeoutMs: 40_000 });
  // Chrome itself repeats a request at once when a kept connection breaks under it: that is one try.
  const triedAt = hub.requests.filter(writes("message.create")).map(({ at }) => at).filter((at, index, all) => index === 0 || at - all[index - 1] > 500);
  const pauses = triedAt.slice(1).map((at, index) => at - triedAt[index]);
  assert.ok(pauses[0] >= 1_500 && pauses.at(-1) > 1.5 * pauses[0], `each pause is longer than the one before: ${pauses} ms`);
  const { summary, tries } = await phone.sendLog.read();
  assert.equal(summary, "1 thing you sent has not reached your server yet. It is tried again while the app is open.");
  assert.deepEqual([...new Set(tries.map(({ what }) => what))], ["Message “@drew are you there?”"]);
  assert.ok(tries.every(({ when }) => /^\d\d:\d\d .*Marks$/.test(when)), "when, and in which chat");
  assert.ok(tries.at(-1).why.startsWith("Could not reach your server"), tries.at(-1).why);

  takesAgain();
  // The pauses between tries grow; coming back to the app ends them.
  await phone.putAway();
  await phone.comeBack();
  await eventually(async () => {
    assert.deepEqual((await messagesOf(hub, "marks")).map(({ content }) => content), ["@drew are you there?"], "one message, however many tries");
    await standsOnce(phone, "@drew are you there?");
    assert.deepEqual(await under(page, "@drew are you there?"), WAITS_FOR_DREW);
    assert.equal(await phone.chat.connection(), "Synced");
    assert.equal(await phone.sendLog.offered(), undefined);
  });
  await phone.goToChats();
  await phone.openSettings();
  const line = (await phone.settings.read()).find(({ title }) => title === "Send log");
  assert.match(line.says, /^Everything you sent has reached your server\. Last failed try .*\d\d:\d\d\.$/);
}));

test("SEND-2: in a chat this phone has not read yet a message to a member she names is kept, and goes once the server is back", () => withPhone({
  seed: (hub) => hub.createChat("marks", { title: "Marks", participants: [DREW, member("taylor")], messages: [mine("one", 9, "@taylor hello", [member("taylor")])] })
}, async ({ phone, hub, gate }) => {
  const answersAgain = gate.drop(everything);
  await phone.openChat("Marks", { read: false });
  await phone.composer.send("@drew are you there?");
  answersAgain();
  await phone.putAway();
  await phone.comeBack();
  await eventually(async () => assert.deepEqual((await messagesOf(hub, "marks")).at(-1).metadata.deliveryTargets, [DREW.id]));
}));

test("SEND-3: a message the server refuses says why and is not tried again", () => withPhone({
  seed: (hub) => hub.createChat("marks", { title: "Marks", participants: [DREW] })
}, async ({ phone, hub, gate }) => {
  await phone.openChat("Marks");
  gate.turnDown(writes("message.create"), "This chat was deleted.");
  await phone.composer.send("@drew one more thing");
  const refused = async () => assert.deepEqual(await myMessages(phone), [{ words: "@drew one more thing", mark: "Not taken by your server: This chat was deleted.", faded: false }]);
  await eventually(refused);
  await stays(5_000, "a failed message is tried again 2 and then 4 seconds later: a refused one must not be", async () => {
    await refused();
    assert.equal(hub.requests.filter(writes("message.create")).length, 1);
  });
  assert.deepEqual((await phone.sendLog.read()).tries.map(({ what, why }) => [what, why]), [["Message “@drew one more thing”", "Your server did not take it: This chat was deleted."]]);
  await eventually(async () => assert.equal(await phone.sendLog.offered(), undefined, "read once, the log is not pointed at any more"));
}));

test("SEND-4: a message is faded until the server takes it, then it is as any message, and says nothing when a member takes it", () => withPhone({
  seed: (hub) => hub.createChat("marks", { title: "Marks", participants: [DREW] })
}, async ({ phone, hub, gate, page }) => {
  await phone.openChat("Marks");
  const letThrough = gate.hold(writes());
  await phone.composer.send("@drew take this");
  await eventually(async () => assert.deepEqual((await myMessages(phone)).map(({ mark, faded }) => [TIME.test(mark), faded]), [[true, true]], "faded, its time and nothing else"));
  await eventually(async () => assert.deepEqual(await under(page, "@drew take this"), WAITS_TO_GO, "said after a moment"));
  assert.equal(await phone.chat.connection(), "Synced", "a message on its way is not a lost connection");
  const chatIsRead = gate.hold(reads("timeline"));
  letThrough();
  const waitsForDrew = (why) => eventually(async () => {
    await standsOnce(phone, "@drew take this", why);
    assert.deepEqual(await under(page, "@drew take this"), WAITS_FOR_DREW);
  });
  await waitsForDrew("taken, and there before the server's copy of it is");
  chatIsRead();
  await hub.quiet();
  await waitsForDrew();
  const [{ id }] = await messagesOf(hub, "marks");
  await hub.claimTurn("marks", id, DREW.id);
  await eventually(async () => {
    assert.deepEqual(await under(page, "@drew take this"), [], "it is no longer waited for");
    await standsOnce(phone, "@drew take this", "her message says nothing new");
  });
}));

test("SEND-5: Stop before a member's computer took the message keeps it from ever starting; the same words sent twice are two messages", () => withPhone({
  seed: (hub) => hub.createChat("marks", { title: "Marks", participants: [DREW] })
}, async ({ phone, hub, page }) => {
  await phone.openChat("Marks");
  await phone.composer.send("@drew do not start this");
  await eventually(async () => assert.equal((await phone.chat.message("Waiting for your computer to start it")).stop, "Stop"));
  await phone.chat.stopReply("Waiting for your computer to start it");
  const [{ id }] = await messagesOf(hub, "marks");
  await eventually(async () => assert.equal((await hub.turn(id, DREW.id)).state, "stopped"));
  const claimed = await hub.claimTurn("marks", id, DREW.id);
  assert.equal(claimed.results[0].claim, "stopped", "her computer, back later, is told not to start it");
  await eventually(async () => {
    assert.deepEqual((await phone.chat.messages()).map(({ words }) => words), ["@drew do not start this"]);
    assert.deepEqual(await under(page, "@drew do not start this"), [], "nothing waits any more");
    assert.ok((await myMessages(phone)).every(sentPlainly("@drew do not start this")), "and her message is as any other");
  });

  await phone.composer.send("same words");
  await eventually(async () => assert.ok(sentPlainly("same words")((await myMessages(phone)).at(-1))));
  await phone.composer.send("same words");
  await hub.addMessages("marks", [mine("from-the-desktop", 0, "same words")]);
  await eventually(async () => {
    assert.equal((await messagesOf(hub, "marks")).filter(({ content }) => content === "same words").length, 3);
    assert.equal((await myMessages(phone)).filter(sentPlainly("same words")).length, 3);
  });
  await hub.quiet();
  assert.equal((await myMessages(phone)).filter(({ words }) => words === "same words").length, 3, "told apart by what they are, not folded by what they say");
}));

/** Drew asks for the shell in the chat "Tracker". */
async function asksForTheShell(hub) {
  await hub.createChat("tracker", { title: "Tracker", participants: [DREW], messages: [reply("t1", 10, DREW, "I need the shell for this.")] });
  await hub.raiseApproval("tracker", { id: "perm", conversationId: "tracker", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId, toolName: "Bash", capability: "shell",
    status: "pending", request: { command: "ls" }, summary: "Use the shell", createdAt: minutesAgo(10), updatedAt: minutesAgo(10) });
}
const question = (id, asks, status = "pending") => reply(id, 10, DREW, asks, { metadata: { pendingChoice: {
  id: `choice-${id}`, title: asks, question: asks, options: [{ id: "o1", label: "Ship it" }, { id: "o2", label: "Wait" }], status, ...(status === "pending" ? {} : { cancelledAt: minutesAgo(0) })
} } });

test("SEND-6: an answer nobody took for ten minutes can be given again, and only the last one reaches the server", () => withPhone({ seed: asksForTheShell }, async ({ phone, hub, gate }) => {
  await phone.openChat("Tracker");
  const answersAgain = gate.refuse(everything, 503, "Not now.");
  const given = (answer) => eventually(async () => {
    const card = await phone.cards.read("Use the shell");
    assert.deepEqual([card.answers, card.faded], [[], true]);
    assert.match(card.says, new RegExp(`Your answer: ${answer}`));
  });
  await phone.earlier(11);
  // An open chat keeps the time it was opened at: by that one the answer would be old at once.
  await phone.goToChats();
  await phone.openChat("Tracker");
  await phone.cards.pick("Use the shell", "Allow");
  await given("Allow");
  await phone.relaunch();
  await phone.openChat("Tracker");
  await eventually(async () => {
    const { why, answers } = await phone.cards.read("Use the shell");
    assert.match(why, /You can answer again\./);
    assert.ok(answers.length > 0 && answers.every(({ off }) => !off));
  });
  await phone.cards.pick("Use the shell", "Deny");
  await given("Deny");
  answersAgain();
  await phone.relaunch();
  await eventually(async () => assert.equal((await hub.phoneOps("card.answer")).length, 1), { timeoutMs: 30_000 });
  await hub.quiet();
  assert.deepEqual((await hub.phoneOps("card.answer")).map(({ effect }) => effect.card.answer.approve), [false], "the one she stood by, and it alone");
}));

test("SEND-6: a list of chats read before a question came does not take the question away", () => withPhone({
  onEveryPage: SLOW_ANSWERS, seed: (hub) => hub.createChat("plans", { title: "Plans", participants: [DREW], messages: [reply("p1", 11, DREW, "Two plans.")] })
}, async ({ phone, hub, gate, page }) => {
  await phone.goToChats();
  const late = slowAnswers(page);
  await late.start("/v1/phone/chats");
  await hub.addMessages("plans", [reply("p2", 1, DREW, "Read both.")]);
  await late.given();
  await hub.addMessages("plans", [question("q1", "Which plan first?")]);
  await hub.raiseChoice("plans", question("q1", "Which plan first?"));
  // The chat itself brings the question.
  await phone.openChat("Plans");
  const waits = async () => assert.deepEqual((await phone.cards.waiting()).map(({ title }) => title), ["Which plan first?"]);
  await eventually(waits);
  // The next list, which knows the question, would bring it back at once.
  gate.hold(reads("chats"));
  await late.letGo();
  await stays(1_000, "the late list would close the card within moments of its arrival", waits);
}));

test("SEND-6: what she sent and answered while the server took nothing survives a start of the app and goes out from every chat; cards closed on the computer meanwhile are gone", () => {
  return withPhone({
    async seed(hub) {
      await hub.createChat("plans", { title: "Plans", participants: [DREW], messages: [question("q1", "Which plan first?")] });
      await hub.raiseChoice("plans", question("q1", "Which plan first?"));
      await asksForTheShell(hub);
    }
  }, async ({ phone, hub, gate }) => {
    await phone.openChat("Plans");
    const takesAgain = gate.refuse(writes(), 503, "Not now.");
    await phone.composer.send("@drew a word on the plans");
    await phone.openChat("Tracker");
    await phone.cards.pick("Use the shell", "Allow");
    const givenAndWaiting = async () => {
      const card = await phone.cards.read("Use the shell");
      assert.deepEqual([card.faded, card.answers], [true, []], "folded to her answer, with nothing left to press");
      assert.match(card.says, /Your answer: Allow/);
    };
    await eventually(givenAndWaiting);
    await eventually(async () => assert.ok((await phone.sendLog.read()).tries.some(({ what, why }) => what.includes("Allow") && why === "Your server answered 503: Not now."), "the answer that did not go is in the log"));

    await phone.relaunch();
    await phone.openChat("Tracker");
    await eventually(givenAndWaiting);
    assert.equal((await hub.phoneOps()).length, 0, "the server took nothing yet");
    takesAgain();
    await phone.relaunch();
    await phone.openChat("Tracker");
    await eventually(async () => {
      assert.deepEqual((await hub.phoneOps("card.answer")).map(({ effect }) => effect.card.answer.approve), [true]);
      assert.ok((await messagesOf(hub, "plans")).some(({ content }) => content === "@drew a word on the plans"), "the chat she is not looking at too");
    }, { timeoutMs: 30_000 });
    await eventually(async () => {
      const card = await phone.cards.read("Use the shell");
      assert.deepEqual([card.faded, card.answers], [false, []]);
      assert.match(card.says, /Allowed\. Waiting for it to be applied\./);
    });

    // She is in another chat when the question is closed on the computer and a new one is asked.
    await hub.updateMessages("plans", [question("q1", "Which plan first?", "cancelled")]);
    await hub.settleCard("plans", "choice-q1", { cancelled: true });
    await hub.addMessages("plans", [question("q2", "And after that?")]);
    await hub.raiseChoice("plans", question("q2", "And after that?"));
    await phone.openChat("Plans");
    await eventually(async () => assert.deepEqual((await phone.cards.waiting()).map(({ title }) => title), ["And after that?"]));
  });
});

test("SEND-7: her messages no member has taken yet stand faded in a queue: each can be copied or taken back, and all sent at once", () => withPhone({
  async seed(hub) {
    const turn = (id, minutes, author, about, metadata) => running(id, minutes, author, about, { runId: hubTurnRunId(about, author.id), ...metadata });
    await hub.createChat("queued", ledByMain("Queued", [DREW], [
      mine("u1", 3, "Fix the login page", [MAIN]), turn("r1", 2, MAIN, "u1"),
      mine("u2", 1, "And the signup page", [MAIN]), turn("q1", 0.9, MAIN, "u2", { turnQueued: true }),
      mine("u3", 0.8, "Check the tests", [DREW]), turn("d1", 0.7, DREW, "u3"),
      mine("u4", 0.6, "Both of you: the footer", [MAIN, DREW]), turn("q2", 0.5, MAIN, "u4", { turnQueued: true }), turn("q3", 0.5, DREW, "u4", { turnQueued: true }),
      mine("u5", 0.4, "Never mind the header", [MAIN]), turn("q4", 0.3, MAIN, "u5", { turnQueued: true })
    ]));
    // Their computer has taken them all: the server passes a Send now on to nobody else.
    for (const [id, who] of [["u1", MAIN], ["u2", MAIN], ["u3", DREW], ["u4", MAIN], ["u4", DREW], ["u5", MAIN]]) await hub.claimTurn("queued", id, who.id);
  }
}, async ({ phone, hub }) => {
  await phone.openChat("Queued");
  const queue = ["And the signup page", "Both of you: the footer", "Never mind the header"];
  await eventually(async () => assert.deepEqual((await phone.queue.list()).map(({ words, faded, controls }) => [words, faded, controls]), queue.map((words) => [words, true, []]), "faded, nothing to press until one is touched"));
  assert.deepEqual((await phone.chat.messages()).slice(-3).map(({ words }) => words), queue, "last in the chat, after the reply in progress");

  await phone.queue.touch("And the signup page");
  await eventually(async () => assert.deepEqual((await phone.queue.list())[0].controls, ["Copy", "Edit", "Remove from queue"]));
  await phone.queue.copy("And the signup page");
  assert.equal(await phone.clipboard(), "And the signup page");
  assert.deepEqual((await phone.queue.list()).map(({ controls }) => controls.length), [3, 0, 0], "of that one only");
  await phone.queue.touch("And the signup page");
  await eventually(async () => assert.deepEqual((await phone.queue.list())[0].controls, []));

  await phone.queue.touch("Never mind the header");
  await phone.queue.remove("Never mind the header");
  await eventually(() => assert.deepEqual(asked(hub, "turn.stop").map(({ messageId, participantId }) => [messageId, participantId]), [["u5", MAIN.id]]));
  await eventually(async () => {
    const { stopRequestedAt, memberStop } = await hub.turn("u5", MAIN.id);
    assert.deepEqual([Boolean(stopRequestedAt), Boolean(memberStop)], [true, false], "its member's computer is told, and that the message is taken back");
  });
  // Its member's computer takes it out of the chat.
  await hub.ops(["q4", "u5"].map((messageId) => ({ opId: hub.nextOpId(), kind: "message.remove", conversationId: "queued", messageId })));
  await eventually(async () => assert.deepEqual((await phone.chat.messages()).slice(-2).map(({ words }) => words), queue.slice(0, 2), "gone from the chat"));
  await eventually(async () => assert.deepEqual(await phone.queue.sendNowButton(), { says: "Send 2 now", off: false }));
  await phone.queue.sendNow();
  await eventually(async () => {
    assert.deepEqual(new Set(asked(hub, "turn.sendNow").map(({ messageId, participantId }) => `${messageId} ${participantId}`)), new Set([`u1 ${MAIN.id}`, `u3 ${DREW.id}`]), "each member takes them into what it does now");
    assert.equal((await phone.queue.sendNowButton()).off, true, "pressed once");
  });
  // What the members' computer hears: which turn takes which message in.
  await eventually(async () => assert.deepEqual(
    (await hub.phoneOps("turn.stop")).map(({ effect }) => effect.turn).filter((turn) => turn.sendNowRequestedAt).map((turn) => [turn.runId, turn.sendNowWaitingRunId]).sort(),
    [["u1", "u2", MAIN], ["u1", "u4", MAIN], ["u3", "u4", DREW]].map(([now, waits, who]) => [hubTurnRunId(now, who.id), hubTurnRunId(waits, who.id)]), "every waiting message, by each it is for"));
  assert.equal(asked(hub, "turn.stop").length, 1, "nothing is stopped for good");
}));

test("SEND-8: a queued message is edited where it stands, held by its member's computer until she saves; a refusal says why and keeps what she typed", () => {
  const picked = [{ url: "http://localhost:3000/pricing", selector: "#buy", html: "<button id=\"buy\">Buy now</button>" }];
  const u2 = mine("u2", 1, "And the signup page", [MAIN]);
  const waitsFor = (id, minutes) => ({ ...running(`q-${id}`, minutes, MAIN, id, { turnQueued: true, runId: `turn-${id}-${MAIN.id}` }) });
  return withPhone({
    async seed(hub) {
      await hub.createChat("edit", ledByMain("Edit", [DREW], [mine("u1", 3, "Fix the login page", [MAIN]), running("r1", 2, MAIN, "u1"),
        u2, waitsFor("u2", 0.9), mine("u3", 0.8, withPickedElements("Then the tests", picked), [MAIN]), waitsFor("u3", 0.7)]));
      for (const id of ["u1", "u2", "u3"]) await hub.claimTurn("edit", id, MAIN.id);
    }
  }, async ({ phone, hub }) => {
    const edits = (action) => asked(hub, "turn.edit").filter((op) => op.action === action);
    await phone.openChat("Edit");
    await eventually(async () => assert.equal((await phone.queue.list()).length, 2));
    await phone.composer.type("my half-written draft");

    await hub.updateMessages("edit", [{ ...u2, content: "And the sign-up page" }]);
    await phone.queue.touch("And the sign-up page");
    await phone.queue.copy("And the sign-up page");
    assert.equal(await phone.clipboard(), "And the sign-up page", "as it was edited on the computer");

    await phone.queue.edit("And the sign-up page");
    await eventually(async () => assert.deepEqual([(await phone.queue.editing())?.words, edits("hold").map(({ messageId, participantId }) => [messageId, participantId])], ["And the sign-up page", [["u2", MAIN.id]]]));
    assert.deepEqual([(await phone.queue.editing()).offers, (await phone.queue.list()).length], [["Attach files", "Cancel", "Save"], 1], "in its place, not beside it");
    await phone.queue.retype("And the signup page, with the new logo");
    await phone.queue.press("Save");
    await eventually(() => assert.deepEqual(edits("save").map(({ messageId, content }) => [messageId, content]), [["u2", "And the signup page, with the new logo"]]));
    await hub.answerEdit("edit", "u2", MAIN.id, edits("save")[0].editId, "saved", { content: "And the signup page, with the new logo" });
    await eventually(async () => assert.deepEqual([await phone.queue.editing(), (await phone.queue.list())[0].words], [undefined, "And the signup page, with the new logo"]));
    assert.equal((await phone.composer.read()).words, "my half-written draft");
    assert.equal(asked(hub, "message.create").length, 0, "nothing new was sent");

    // What she picked on a page on the computer goes with her words, not into them.
    assert.deepEqual([(await phone.queue.list())[1].words, (await phone.queue.list())[1].attached], ["Then the tests", ["<button> Buy now localhost:3000/pricing"]]);
    await phone.queue.touch("Then the tests");
    await phone.queue.edit("Then the tests");
    await eventually(async () => assert.deepEqual([(await phone.queue.editing())?.words, (await phone.queue.editing())?.attached.length, edits("hold").length], ["Then the tests", 1, 2]));
    await phone.queue.retype("Then the tests, all of them");
    const why = "Another edit of this agent's queued messages is still going on: try again once it is saved or cancelled.";
    await hub.answerEdit("edit", "u3", MAIN.id, edits("hold")[1].editId, "refused", { reason: why });
    await eventually(async () => {
      const { words, says, offers } = await phone.queue.editing();
      assert.deepEqual([words, says, offers], ["Then the tests, all of them", why, ["Copy", "Close"]]);
    });
    await phone.queue.press("Close");
    await phone.queue.edit("Then the tests");
    await phone.queue.retype("Then its tests");
    const log = path.join(hub.dir, "log.txt");
    await writeFile(log, "red");
    await phone.queue.attach(log);
    await eventually(async () => assert.deepEqual((await phone.queue.editing()).files, ["log.txt"]));
    await phone.queue.press("Save");
    await eventually(() => assert.equal(edits("save").at(-1).content, withPickedElements("Then its tests", picked)));
    assert.deepEqual(edits("save").at(-1).attached.fileAttachments.map(({ filename }) => filename), ["log.txt"], "with what she attached in the edit");
    await hub.answerEdit("edit", "u3", MAIN.id, edits("save").at(-1).editId, "saved", { content: withPickedElements("Then its tests", picked) });
    await eventually(async () => assert.equal(await phone.queue.editing(), undefined));
    await phone.queue.edit("Then its tests");
    await phone.queue.press("Cancel");
    await eventually(() => assert.equal(edits("cancel").at(-1)?.editId, edits("hold").at(-1).editId, "its member goes on"));

    await phone.queue.edit("Then its tests");
    await eventually(() => assert.equal(edits("hold").length, edits("cancel").length + 3));
    await phone.sidePanel.open();
    await phone.sidePanel.openAgent("Agent");
    await eventually(() => assert.equal(edits("cancel").at(-1).editId, edits("hold").at(-1).editId, "and when she leaves for another session"));
  });
});

test("SEND-9: a skill picked in the slash menu travels on the message, and a message written in a thread stays in it", () => withPhone({
  async seed(hub) {
    await hub.publishCatalog({ prompts: [{ id: "standup", label: "Standup", trigger: "standup", body: "What did you do?" }], skills: [{
      skillId: "skill-review", displayName: "review", frontmatterName: "review", description: "Reviews a change", contentHash: "h", capabilityState: "invocable", variants: [], providerKinds: ["codex-cli", "claude-code"]
    }] });
    await hub.createChat("team", { title: "Team", participants: [DREW], messages: [mine("u1", 5, "@drew what is left?"), reply("r1", 4, DREW, "Only the tests.", { metadata: { sourceMessageId: "u1" } })] });
  }
}, async ({ phone, hub }) => {
  await phone.openChat("Team");
  await phone.composer.type("@drew /");
  await eventually(async () => {
    const { offers } = await phone.composer.read();
    for (const offer of ["/compact", "/goal", "/standup", "/review"]) assert.ok(offers.includes(offer), `${offer} among ${offers}`);
  });
  await phone.composer.pick("/review");
  await eventually(async () => assert.equal((await phone.composer.read()).words, "@drew /review "));
  await phone.composer.send("@drew /review the login page");
  await eventually(async () => assert.deepEqual((await messagesOf(hub, "team")).at(-1).metadata.skillMentions?.map(({ skillId }) => skillId), ["skill-review"]));

  await phone.chat.openMessage("Only the tests.");
  await phone.chat.replyInThread();
  await eventually(async () => assert.deepEqual([(await phone.composer.read()).hint, (await phone.composer.read()).writing], ["Add a reply", true]));
  await phone.composer.send("@drew then finish them");
  await eventually(async () => {
    const written = (await messagesOf(hub, "team")).find(({ content }) => content === "@drew then finish them");
    assert.equal(written?.chatThreadRootId ?? written?.metadata?.chatThreadRootId, "r1");
    assert.ok(sentPlainly("@drew then finish them")(await phone.chat.message("then finish them")));
  });
  await phone.chat.back();
  await eventually(async () => {
    assert.match((await phone.chat.message("Only the tests.")).replies, /\d+ repl/, "the way to the thread");
    assert.ok((await phone.chat.messages()).every(({ words }) => !words.includes("then finish them")), "not among the chat's own messages");
  });
}));
