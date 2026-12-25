/** A turn while it is written and as it ends: sent from the phone, read as it grows, posting on its way, long and buried. The members' computer is played here; what they write reaches the server through the desktop's own publisher. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { eventually, member, minutesAgo, reads, stays, withPhone } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { HubClient } = require("../dist/main/main/services/hubClient.js");
const { HubPhonePublisher } = require("../dist/main/main/services/hubPhonePublisher.js");
const { hubTurnRunId } = require("../dist/main/shared/hubOps.js");

const TAYLOR = member("taylor");
const DREW = member("drew", { kind: "codex-cli" });
const ADMIN = member("admin", { roleConfigId: "administrator" });

const mine = (id, minutes, content) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes) });
const reply = (id, minutes, author, content, extra = {}) => ({ id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: minutesAgo(minutes), ...extra });

/** The computer the members of a chat run on. */
function computerOf(hub, chat, members) {
  const troubles = [];
  const client = new HubClient({ url: hub.base, identity: async () => hub.owner });
  const publisher = new HubPhonePublisher({
    client: () => client, hasPhones: async () => true, buildCatalog: async () => ({ roles: {}, prompts: [], skills: [] }), wakeKeys: async () => [],
    log: (event) => { if (event === "hub.phone.progress-error") troubles.push(event); }
  });
  publisher.noteConversation({ id: chat, metadata: { participants: members } });
  const received = (words) => eventually(async () => {
    const sent = (await hub.phoneOps("message.create")).map(({ effect }) => effect.message).find(({ content }) => content === words);
    assert.ok(sent, `the server has not got "${words}"`);
    return sent;
  });
  return {
    troubles,
    /** Every member what she sent went to. */
    wentTo: async (words) => (await received(words)).metadata.deliveryTargets,
    /** A member what she sent went to, the first unless named, starts on it: its reply, to be written, posted from and ended. */
    async takes(words, who) {
      const message = await received(words);
      const author = members.find((one) => message.metadata.deliveryTargets.includes(one.id) && (!who || one === who));
      assert.ok(author, `"${words}" did not go to ${who ? `@${who.handle}` : "anybody"}`);
      const runId = hubTurnRunId(message.id, author.id);
      const row = reply(`${message.id}-${author.handle}`, 0, author, "", { status: "pending", metadata: { runId, sourceMessageId: message.id } });
      await hub.claimTurn(chat, message.id, author.id);
      await hub.addMessages(chat, [row]);
      const tell = (state, partialContent) => publisher.noteProgress({
        runId, phase: state === "finished" ? "done" : "debate", message: `${row.participantLabel} is responding.`, createdAt: minutesAgo(0),
        agentProgress: { participantId: author.id, participantLabel: row.participantLabel, state, messageId: row.id, activity: "Thinking", partialContent }
      }, chat);
      return {
        writes: (text) => tell("running", text),
        posts: (text) => hub.addMessages(chat, [{ ...row, id: `${row.id}-post`, content: text, status: "done", createdAt: minutesAgo(0) }]),
        async ends(text, status = "done") {
          tell("finished", status === "done" ? text : "");
          await hub.updateMessages(chat, [{ ...row, content: text, status }]);
        }
      };
    }
  };
}

const writing = async (phone) => (await phone.chat.messages()).filter(({ running }) => running);
/** The chat reads exactly so, and nobody is writing any more. */
const chatReads = (phone, expected) => eventually(async () => {
  const messages = await phone.chat.messages();
  assert.deepEqual(messages.map(({ words }) => words), expected);
  assert.ok(messages.every(({ running }) => !running), "nothing is left running");
});

/** A chat of three nobody has spoken in, on the phone and on their computer. */
const inTurnChat = (scenario) => withPhone({
  seed: (hub) => hub.createChat("turn", { title: "Turn", participants: [TAYLOR, DREW, ADMIN] })
}, async (suite) => {
  await suite.phone.openChat("Turn");
  const computer = computerOf(suite.hub, "turn", [TAYLOR, DREW, ADMIN]);
  await scenario({ ...suite, computer });
  assert.deepEqual(computer.troubles, [], "the desktop's publisher posted all it was told");
});

/** What she sent waits for its member's computer, and says for whom: today in a row of that member's, in the new app under her message. */
const waitsFor = (phone, handle) => (() => phone.chat.says(`Waiting for your computer to start it… (${handle})`))();
/** The phone draws the newest messages: today all it has, the new app so many and the earlier ones by a button. */
const hasAbove = (phone, words) => eventually(async () => {
  const stands = (await phone.chat.messages()).some((message) => message.words.includes(words));
  if (!stands && await phone.chat.canShowEarlier()) await phone.chat.showEarlier();
  assert.ok(stands, `no message says "${words}" yet`);
}, { timeoutMs: 60_000 });

test("LIVE-1: what she sends is answered in one row that is written as it grows and becomes the answer, or says that the run failed", () => inTurnChat(async ({ phone, computer }) => {
  await phone.composer.send("Йоу");
  await (() => waitsFor(phone, "Chat Assistant"))();
  const first = await computer.takes("Йоу");
  first.writes("Answer n");
  await eventually(async () => assert.deepEqual((await writing(phone)).map(({ words }) => words), ["Answer n"]));
  await first.ends("Answer number one.");
  await chatReads(phone, ["Йоу", "Answer number one."]);

  await phone.composer.send("@taylor second one");
  await waitsFor(phone, "@taylor");
  await (await computer.takes("@taylor second one")).ends("Answer number two.");
  await chatReads(phone, ["Йоу", "Answer number one.", "@taylor second one", "Answer number two."]);

  await phone.composer.send("@taylor this one fails");
  await (await computer.takes("@taylor this one fails")).ends("The run could not be completed.", "error");
  await chatReads(phone, ["Йоу", "Answer number one.", "@taylor second one", "Answer number two.", "@taylor this one fails", "The run could not be completed."]);
  assert.equal((await phone.chat.message("The run could not be completed.")).mark, "Error");

  await phone.chat.openMessage("Answer number two.");
  assert.equal(await phone.screen(), "inside a chat", "a finished answer opens as a message, not as one being written");
}));

test("LIVE-1: two members, or two turns, at once: the one that ends leaves the other writing, and each answer comes once", () => inTurnChat(async ({ phone, computer }) => {
  await phone.composer.send("@drew @taylor both of you");
  assert.deepEqual((await computer.wentTo("@drew @taylor both of you")).sort(), [DREW.id, TAYLOR.id], "to both, and to nobody else");
  const drew = await computer.takes("@drew @taylor both of you", DREW);
  const taylor = await computer.takes("@drew @taylor both of you", TAYLOR);
  drew.writes("Drew is typing");
  taylor.writes("Taylor is typing");
  await eventually(async () => assert.deepEqual((await writing(phone)).map(({ who, words }) => [who, words]), [["@drew", "Drew is typing"], ["@taylor", "Taylor is typing"]]));
  await drew.ends("Reply from Drew.");
  await phone.chat.says("Reply from Drew.");
  await stays(2_500, "the phone asks after running replies every 1.5 s, and each answer could take the other's row", async () => assert.deepEqual((await writing(phone)).map(({ who }) => who), ["@taylor"]));
  await taylor.ends("Reply from Taylor.");
  await chatReads(phone, ["@drew @taylor both of you", "Reply from Drew.", "Reply from Taylor."]);

  await phone.composer.send("@taylor the slow one");
  const slow = await computer.takes("@taylor the slow one");
  slow.writes("Slowly");
  await phone.composer.send("@drew the quick one");
  await (await computer.takes("@drew the quick one")).ends("Quick answer.");
  await phone.chat.says("Quick answer.");
  await stays(2_000, "as above", async () => assert.deepEqual((await writing(phone)).map(({ who }) => who), ["@taylor"]));
  await slow.ends("Slow answer.");
  await eventually(async () => assert.deepEqual((await phone.chat.messages()).slice(3).map(({ words, running }) => [words, running]).sort(),
    [["@drew the quick one", false], ["@taylor the slow one", false], ["Quick answer.", false], ["Slow answer.", false]]));
}));

test("LIVE-1: until a computer takes her message its row says whom it went to and what it waits for; an answer that comes after the app was closed, or with no live text at all, still ends it", () => inTurnChat(async ({ phone, computer, gate }) => {
  await phone.composer.send("nobody has started yet");
  const { who } = await (async () => {
    await waitsFor(phone, "Chat Assistant");
    assert.deepEqual(await writing(phone), []);
    return { who: "Chat Assistant" };
  })();
  assert.match(who, /^(@admin|Chat Assistant)$/, "the member it went to, from the first moment");
  const silent = await computer.takes("nobody has started yet");
  await eventually(async () => {
    const rows = await writing(phone);
    assert.deepEqual(rows.map((row) => row.who), ["@admin"], "the same member, one row");
    assert.doesNotMatch(await phone.words(), /Waiting for your computer/);
  });
  await silent.ends("Answer number one.");
  await chatReads(phone, ["nobody has started yet", "Answer number one."]);

  await phone.composer.send("close the app on this one");
  const closed = await computer.takes("close the app on this one");
  closed.writes("Half");
  await eventually(async () => assert.equal((await writing(phone))[0].words, "Half"));
  await phone.relaunch();
  await phone.openChat("Turn");
  await eventually(async () => assert.equal((await writing(phone)).length, 1));
  await closed.ends("Answer number two.");
  await chatReads(phone, ["nobody has started yet", "Answer number one.", "close the app on this one", "Answer number two."]);

  await phone.composer.send("no live text for this one");
  const cut = await computer.takes("no live text for this one");
  await eventually(async () => assert.equal((await writing(phone)).length, 1));
  gate.drop(reads("progress"));
  cut.writes("Never seen");
  await cut.ends("Answer number three.");
  await chatReads(phone, ["nobody has started yet", "Answer number one.", "close the app on this one", "Answer number two.", "no live text for this one", "Answer number three."]);
}));

test("LIVE-1: a long turn that posts on its way stays one running row; the chat follows what is new for a reader at its end, and leaves a reader elsewhere where she is", () => inTurnChat(async ({ phone, computer }) => {
  const note = Array.from({ length: 24 }, (_, line) => `Line ${line + 1} of a note long enough to push the end of the chat well out of sight.`).join("\n\n");
  await phone.composer.send("take your time");
  const turn = await computer.takes("take your time");
  turn.writes("Looking");
  await eventually(async () => assert.deepEqual((await writing(phone)).map(({ words }) => words), ["Looking"]));
  await turn.posts(note);
  await phone.chat.says("Line 24 of a note");
  await eventually(async () => assert.deepEqual([await phone.chat.atLatest(), (await writing(phone)).length, await phone.chat.inSight("Looking")], [true, 1, true], "at the end, and still being written"));

  while (!await phone.chat.inSight("take your time")) await phone.chat.scroll(500);
  assert.equal(await phone.chat.atLatest(), false);
  await turn.ends("All done.");
  await phone.chat.says("All done.");
  await stays(1_000, "the view would be moved a moment after the answer is drawn", async () => assert.deepEqual([await phone.chat.inSight("take your time"), await phone.chat.atLatest()], [true, false]));
  await phone.chat.jumpToLatest();
  await eventually(async () => assert.equal(await phone.chat.atLatest(), true));
  assert.deepEqual((await phone.chat.messages()).map(({ words, running }) => [words.slice(0, 14), running]), [["take your time", false], ["All done.", false], ["Line 1 of a no", false]], "done, it stands where it was started");
}));

test("LIVE-2: a reply in progress is opened and read as it grows, and stays open as the answer once it is done; one with no text yet says why it cannot be", () => withPhone({
  seed: (hub) => hub.createChat("live", { title: "Live", participants: [DREW] })
}, async ({ phone, hub }) => {
  const computer = computerOf(hub, "live", [DREW]);
  await phone.openChat("Live");
  await phone.composer.send("@drew write it");
  const turn = await computer.takes("@drew write it");
  await eventually(async () => assert.doesNotMatch((await writing(phone))[0].words, /Waiting for your computer/));
  await phone.replies.tap("@drew");
  await eventually(async () => assert.equal((await writing(phone))[0].mark, "No live connection"));
  assert.equal(await phone.screen(), "chat");

  turn.writes("Half a sen");
  await eventually(async () => assert.equal((await writing(phone))[0].words, "Half a sen"));
  await stays(3_500, "a run pauses, and the phone reads the reply again meanwhile, twice", async () => assert.equal((await writing(phone)).length, 1));
  await phone.chat.openLive("Half a sen");
  await eventually(async () => {
    const { who, words, canStop } = await phone.chat.live();
    assert.deepEqual([who, words, canStop], ["@drew", "Half a sen", true]);
  });
  turn.writes("Half a sentence, and");
  await eventually(async () => assert.equal((await phone.chat.live()).words, "Half a sentence, and"));
  await turn.ends("Half a sentence, and then the end.");
  await eventually(async () => {
    const { state, words, canStop } = await phone.chat.live();
    assert.deepEqual([state, words, canStop], ["Done", "Half a sentence, and then the end.", false]);
  });
  await phone.back();
  await chatReads(phone, ["@drew write it", "Half a sentence, and then the end."]);
  assert.deepEqual(computer.troubles, []);
}));

test("LIVE-3: a turn stays running and last through the messages its member posts, the members list leads to it, and it ends even when it ends with nothing to say", () => {
  const RUN = "run-taylor-turn";
  const turn = (fields) => reply("turn", 5, TAYLOR, "", { status: "pending", metadata: { runId: RUN }, ...fields });
  const post = (n) => reply(`post-${n}`, 5 - n, TAYLOR, `Progress post ${n}: a long enough note to take a few lines on a phone screen, so the chat has to scroll to show all of them.`, { metadata: { runId: RUN, appMessageSource: "app_chat_send_message" } });
  return withPhone({
    height: 640,
    seed: (hub) => hub.createChat("posts", { title: "Posts", participants: [TAYLOR], messages: Array.from({ length: 8 }, (_, i) => (i % 2 ? reply(`m${i}`, 30 - i, TAYLOR, `Earlier message ${i}.`) : mine(`m${i}`, 30 - i, `Earlier message ${i}.`))) })
  }, async ({ phone, hub }) => {
    await phone.openChat("Posts");
    await hub.addMessages("posts", [turn()]);
    await hub.progress("posts", RUN, "Reading the first file", { participantLabel: "@taylor" });
    await phone.chat.says("Reading the first file");
    await hub.addMessages("posts", [1, 2, 3, 4].map(post));
    await phone.chat.says("Progress post 4");
    await hub.progress("posts", RUN, "Reading the first file, then the second", { participantLabel: "@taylor" });
    await eventually(async () => {
      const { words, running } = (await phone.chat.messages()).at(-1);
      assert.deepEqual([words, running], ["Reading the first file, then the second", true], "the posts ended nothing, and stand above it");
    });

    const taylor = async () => (await phone.members.list()).find(({ name }) => name === "@taylor");
    await phone.members.open();
    await eventually(async () => assert.deepEqual([(await taylor()).running, (await taylor()).status], [true, "Running"]));
    await phone.members.openOne("@taylor");
    await eventually(async () => assert.deepEqual([await phone.members.list(), await phone.chat.pointedAt("then the second"), await phone.chat.inSight("then the second")], [undefined, true, true]));
    assert.equal(await phone.chat.pointedAt("Progress post 4"), false, "one message is pointed at");

    await hub.updateMessages("posts", [turn({ status: "done" })]);
    await eventually(async () => assert.match((await phone.chat.messages()).at(-1).words, /^Progress post 4/));
    await phone.members.open();
    await eventually(async () => assert.equal((await taylor()).running, false));
  });
});

/** Ninety-five notes after a turn: it is on no page the phone reads by itself. Made when the turn is: made with the file, they would come before it once a minute has passed. */
const notesAfter = () => Array.from({ length: 95 }, (_, i) => reply(`n${String(i).padStart(3, "0")}`, 59 - i * 0.5, DREW, `Note ${i}.`, { metadata: { runId: `run-n${i}` } }));
const writeNotes = async (hub, chat, notes) => {
  for (let start = 0; start < notes.length; start += 25) await hub.addMessages(chat, notes.slice(start, start + 25));
};

test("LIVE-4: an hour-old turn buried under a busy chat is still running on the phone, opens from the members list, and ends where it stands", () => {
  const ask = mine("ask", 61, "@taylor take the long task");
  const long = reply("long", 60, TAYLOR, "", { status: "pending", metadata: { runId: hubTurnRunId(ask.id, TAYLOR.id), sourceMessageId: ask.id, parentMessageId: ask.id } });
  return withPhone({
    height: 640,
    async seed(hub) {
      await hub.createChat("busy", { title: "Busy", participants: [TAYLOR, DREW], createdAt: minutesAgo(700), messages: [ask] });
      await hub.claimTurn("busy", ask.id, TAYLOR.id);
      // What a crash left "running" long ago, answering no open turn.
      await hub.addMessages("busy", [reply("dead", 600, DREW, "", { status: "pending", metadata: { runId: "dead-run", sourceMessageId: "long-gone" } }), long]);
      await writeNotes(hub, "busy", notesAfter());
    }
  }, async ({ phone, hub }) => {
    const running = async () => (await phone.members.list()).filter((one) => one.running).map(({ name }) => name);
    const last = async () => (await phone.chat.messages()).at(-1);
    await phone.openChat("Busy");
    await phone.members.open();
    await eventually(async () => assert.deepEqual(await running(), ["@taylor"]), { timeoutMs: 20_000 });
    await phone.members.openOne("@taylor");
    await hub.progress("busy", long.metadata.runId, "Still working on the long task", { participantLabel: "@taylor", agentProgress: { messageId: long.id } });
    await eventually(async () => {
      assert.deepEqual([(await last()).words, (await last()).running], ["Still working on the long task", true], "being written, it is the last row");
      assert.equal(await phone.chat.pointedAt("Still working"), true);
      assert.equal(await phone.chat.inSight("Still working"), true);
    }, { timeoutMs: 30_000 });
    await hasAbove(phone, "Note 0.");

    // Closed on the server before its answer is saved, as it can be.
    await hub.finishTurn("busy", ask.id, TAYLOR.id);
    await hub.addMessages("busy", [reply("late", 0, DREW, "A late note.")]);
    await phone.chat.says("A late note.");
    await stays(3_000, "a later reply once took such a turn for a dead one", async () => assert.deepEqual([(await last()).words, (await last()).running], ["Still working on the long task", true]));
    await hub.updateMessages("busy", [{ ...long, status: "done", content: "Final answer of the long task." }]);
    // Its message is on no page that is read again: the phone asks after it by itself, less and less often.
    await eventually(async () => assert.equal((await phone.chat.message("Final answer of the long task.")).running, false), { timeoutMs: 60_000 });
    await phone.members.open();
    await eventually(async () => assert.deepEqual(await running(), []));
  });
});

test("LIVE-4: a buried reply the server has no turn for stays running too, and ends while its chat is closed", () => {
  const followUp = reply("follow-up", 60, TAYLOR, "", { status: "pending", metadata: { runId: "self-resumed-run" } });
  const notes = notesAfter();
  return withPhone({
    height: 640,
    seed: (hub) => hub.createChat("follow", { title: "Follow-up", participants: [TAYLOR, DREW], createdAt: minutesAgo(90), messages: [mine("hello", 90, "hello")] })
  }, async ({ phone, hub }) => {
    await phone.openChat("Follow-up");
    // With more than the chat list carries: the phone has it only from the open chat.
    await hub.addMessages("follow", [followUp, ...notes.slice(0, 15)]);
    await eventually(async () => assert.deepEqual((await writing(phone)).map(({ who }) => who), ["@taylor"]));
    await writeNotes(hub, "follow", notes.slice(15));
    await phone.chat.says("Note 94.");
    await stays(3_000, "the notes once took such a reply for a dead one", async () => assert.deepEqual((await writing(phone)).map(({ who }) => who), ["@taylor"]));
    await phone.goToChats();
    await hub.updateMessages("follow", [{ ...followUp, status: "done", content: "Follow-up answer." }]);
    await phone.openChat("Follow-up");
    // The page she opens does not reach it: the phone asks after it by itself, with pauses that grow.
    await hasAbove(phone, "Follow-up answer.");
    assert.equal((await phone.chat.message("Follow-up answer.")).running, false);
  });
});

test("LIVE-5: what a member posts during its turn stands inside its reply, in order, above its own words, and stays there when it is done", () => {
  const posts = [["one", "Found the cause: the label wraps."], ["two", "Fixing it now."]].map(([id, content], at) => ({ id, content, createdAt: minutesAgo(4 - at) }));
  const posted = posts.map(({ content }) => ["words", content]);
  const turn = (fields) => reply("turn", 5, TAYLOR, "", { status: "pending", metadata: { runId: "run-turn", sourceMessageId: "ask", parentMessageId: "ask", interimPosts: posts }, ...fields });
  return withPhone({
    seed: (hub) => hub.createChat("inside", { title: "Posts inside", participants: [TAYLOR], messages: [mine("ask", 6, "@taylor fix the cut-off button")] })
  }, async ({ phone, hub }) => {
    const last = async () => (await phone.chat.messages()).at(-1);
    await phone.openChat("Posts inside");
    await hub.addMessages("inside", [turn()]);
    await eventually(async () => assert.deepEqual((await phone.replies.read()).parts, [...posted, ["thinking", "Thinking"]]));
    assert.deepEqual([(await last()).who, (await last()).running], ["@taylor", true]);

    await hub.progress("inside", "run-turn", "Still checking the narrow layout", { participantLabel: "@taylor" });
    const written = [...posted, ["words", "Still checking the narrow layout"]];
    await eventually(async () => assert.deepEqual((await phone.replies.read()).parts, written));
    await stays(3_500, "the live copy the phone reads every 1.5 s has no posts of its own", async () => assert.deepEqual((await phone.replies.read()).parts, written));

    await hub.updateMessages("inside", [turn({ status: "done", content: "Fixed: the button no longer wraps." })]);
    await eventually(async () => assert.deepEqual((await phone.replies.read("Fixed: the button")).parts, [...posted, ["words", "Fixed: the button no longer wraps."]]));
    const messages = await phone.chat.messages();
    assert.deepEqual([messages.length, messages.at(-1).running], [2, false], "no note that the turn is finished: it is the last row");

    await hub.addMessages("inside", [mine("ask-2", 1, "@taylor and the dark theme"), reply("only", 0, TAYLOR, "", { metadata: { runId: "run-2", sourceMessageId: "ask-2", interimPosts: [{ id: "three", content: "Dark theme done too.", createdAt: minutesAgo(0) }] } })]);
    await eventually(async () => assert.deepEqual((await phone.replies.read("Dark theme done too.")).parts, [["words", "Dark theme done too."]]));
  });
});
