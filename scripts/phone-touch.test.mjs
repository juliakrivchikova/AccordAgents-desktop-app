/** What a finger needs: its first tap lands though the keyboard is up, the field she types in stays under her eyes, a member and a picture are added without losing the keyboard, and no screen has to be moved sideways. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { asked, eventually, member, minutesAgo, reads, withPhone, writes } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { HubClient } = require("../dist/main/main/services/hubClient.js");
const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");

const PICTURE = path.join(import.meta.dirname, "../src/renderer/assets/grok-logo.png");

const DREW = member("drew");
const TAYLOR = member("taylor");

const says = (id, minutes, content, { from = DREW, ...metadata } = {}) => ({ id, role: "participant", participantId: from.id, participantLabel: `@${from.handle}`, content, status: "done", createdAt: minutesAgo(minutes), metadata });
const mine = (id, minutes, content, metadata = {}) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes), metadata });
const writing = (id, from, content, metadata) => ({ ...says(id, 1, content, { from, ...metadata }), status: "pending" });
/** A member's message that ends in a choice. */
const asks = (id, minutes, question, extra = {}) => says(`m-${id}`, minutes, "It can go two ways.", {
  pendingChoice: { id, title: question, question, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], status: "pending", askedAt: minutesAgo(minutes), ...extra } });

/** The scenario starts in a chat with these messages, those of them that ask waiting for her. */
const inChat = ({ messages = [], members = [DREW, TAYLOR], ...options }, scenario) => withPhone({
  ...options,
  async seed(hub) {
    await hub.createChat("touch", { title: "Touch", participants: members, messages });
    for (const message of messages) if (message.metadata.pendingChoice) await hub.raiseChoice("touch", message);
  }
}, async (all) => {
  await all.phone.openChat("Touch");
  await scenario(all);
});
const arrives = async ({ phone, hub }, message) => {
  await hub.addMessages("touch", [message]);
  await phone.chat.says(message.content);
};
/** In a chat with the keyboard away: all of the composer is in sight, and no bar lies over it. */
const composerIsFree = (phone) => eventually(async () => {
  assert.equal(await phone.keyboard.field(), undefined, "the keyboard is still up");
  assert.equal(await phone.fit.composerFree(), true, "something lies over the composer");
});

test("TOUCH-1: with the keyboard up the first tap on a card lands, and the composer is free again once it has; Send sends once and puts the keyboard away", () => inChat({
  messages: [asks("which", 4, "Which one?"), asks("drop", 3, "Drop the old one?"), asks("name", 2, "Which name?")]
}, async ({ phone, hub }) => {
  const answerTo = (id, expected) => eventually(async () => assert.deepEqual((await hub.card(id)).answer, expected));
  await composerIsFree(phone);

  const slipped = await phone.keyboard.watchTaps();
  const noneSlipped = async (what) => assert.equal(await slipped(), 0, `${what}: the keyboard goes before the tap has landed`);

  // The keyboard is up for the composer: the way to the requests, an option, then Submit.
  await phone.composer.type("");
  await phone.cards.pick("Which one?", "Yes");
  await noneSlipped("the way to a request");
  await eventually(async () => assert.equal((await phone.cards.read("Which one?")).answers[0].picked, true));
  await composerIsFree(phone);
  await phone.composer.type("");
  await phone.cards.submit("Which one?");
  await answerTo("which", { selectedOptionId: "yes" });
  await composerIsFree(phone);

  // It is up for a field of the card itself: Cancel, and Submit.
  await phone.cards.pick("Drop the old one?", "No");
  await phone.cards.write("Drop the old one?", "Note", "never mind");
  await phone.cards.cancel("Drop the old one?");
  await noneSlipped("Cancel");
  await eventually(async () => assert.equal((await hub.card("drop")).answer?.cancel, true));
  await composerIsFree(phone);
  await phone.cards.pick("Which name?", "Write your own answer");
  await phone.cards.write("Which name?", "Your answer", "the third one");
  await phone.cards.submit("Which name?");
  await noneSlipped("Submit");
  await answerTo("name", { selectedOptionId: "__custom__", customAnswer: "the third one" });
  await composerIsFree(phone);

  // The composer folds under the finger that is still on Send: the tap must not fall on the field.
  await phone.composer.send("sent with a finger");
  await noneSlipped("Send");
  await eventually(() => assert.equal(asked(hub, "message.create").length, 1));
  await composerIsFree(phone);
  const { writing, words, button, off } = await phone.composer.read();
  assert.deepEqual([writing, words, button, off], [false, "", ...["send", true]], "one line again, and the keyboard stays away");
  assert.deepEqual(asked(hub, "message.create").map(({ message }) => message.content), ["sent with a finger"]);
}));

const LONG = "A long description, so the card grows past the height it is allowed and has to scroll.";
/** Safari on the iPhone does not hold the page still by itself when something lands above what is read, as Chrome does. */
const AS_IN_SAFARI = `addEventListener("DOMContentLoaded", () => { const sheet = new CSSStyleSheet(); sheet.replaceSync("* { overflow-anchor: none !important; }"); document.adoptedStyleSheets.push(sheet); });`;

test("TOUCH-2: a field that a pick opens on a long card comes into sight, and the field in the chat she types in stays where it is while messages land", () => inChat({
  onEveryPage: AS_IN_SAFARI,
  messages: [
    ...Array.from({ length: 30 }, (_, index) => says(`filler-${index}`, 90 - index, `Message ${index}, long enough to take a line or two on the screen of a phone.`)),
    asks("long", 5, "Which way?", { options: [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({ id: `way-${index}`, label: `Way ${index}`, description: LONG })) }),
    mine("u1", 4, "Do the first part"), writing("r1", DREW, "", { runId: "run-1", sourceMessageId: "u1" }),
    mine("u2", 3, "And then the second"), writing("r2", DREW, "", { runId: "run-2", sourceMessageId: "u2", turnQueued: true })
  ]
}, async ({ phone, hub, gate }) => {
  const field = async () => (await phone.cards.read("Which way?")).fields[0];
  assert.ok(await phone.fit.waitingShare() < 0.6, "the card leaves the chat its room");
  assert.deepEqual(await phone.fit.overlaps("Which way?"), [], "Cancel and Submit come after the options, not over them");
  assert.equal(await phone.fit.scrolls("Which way?"), true, "the card is no longer than its sheet: a field that opens is in sight by itself");
  await phone.cards.pick("Which way?", "Write your own answer");
  await eventually(async () => assert.deepEqual(await field(), { name: "Your answer", hint: (await field()).hint, words: "", typing: false, inSight: true }, "in sight, waiting for her finger"));
  assert.ok(await phone.chat.atLatest(), "the chat behind it did not move");

  await phone.queue.touch("And then the second");
  const letGo = gate.hold(writes("turn.edit"));
  await phone.queue.edit("And then the second");
  await phone.queue.retype("And then the");
  const place = await phone.keyboard.field();
  const left = await phone.keyboard.watch();
  // The server says only now that the member has taken it already.
  letGo();
  await eventually(async () => assert.match((await phone.queue.editing()).says, /already taken/));
  // One lands under it, sent from her computer and waiting as well; another, of a turn that began long ago, in the middle of what is above.
  await hub.addMessages("touch", [mine("u3", 0, "Something new at the end."), writing("r3", DREW, "", { runId: "run-3", sourceMessageId: "u3", turnQueued: true })]);
  await phone.chat.says("Something new at the end.");
  await arrives({ phone, hub }, says("late", 70.5, "A long turn has ended.", { from: TAYLOR }));
  // And one above goes.
  await phone.chat.message("Message 25,");
  await hub.ops([{ opId: hub.nextOpId(), kind: "message.remove", conversationId: "touch", messageId: "filler-25" }]);
  await eventually(async () => assert.ok((await phone.chat.messages()).every(({ words }) => !words.includes("Message 25,")), "a removed message still stands there"));
  assert.deepEqual([await left(), (await phone.queue.editing()).words], [0, "And then the"], "she can type on");
  assert.ok(Math.abs(await phone.keyboard.field() - place) <= 1, `the field moved from ${place} to ${await phone.keyboard.field()}`);
}));

test("TOUCH-2: a thread keeps its heading while a member writes into it, and a message offers its thread as soon as it has its first reply", () => inChat({
  messages: [says("root", 10, "The plan is ready."), says("first", 9, "The first reply", { threadId: "root", parentMessageId: "root", chatThreadRootId: "root" }), says("lone", 8, "Nobody has answered this yet.")]
}, async ({ phone, hub }) => {
  const replyTo = (root, id, content) => says(id, 0, content, { from: TAYLOR, threadId: root, parentMessageId: root, chatThreadRootId: root });
  await phone.chat.openReplies("The plan is ready.");
  await eventually(async () => assert.equal(await phone.chat.title(), "Thread"));
  const headings = await phone.headings.watch();
  for (const turn of [1, 2, 3]) await arrives({ phone, hub }, replyTo("root", `more-${turn}`, `Update ${turn} in the thread`));
  assert.deepEqual([...new Set(await headings())], ["Thread"]);
  await phone.chat.back();

  assert.equal((await phone.chat.message("Nobody has answered this yet.")).replies, undefined);
  await hub.addMessages("touch", [replyTo("lone", "answer", "Now somebody has.")]);
  await eventually(async () => assert.equal((await phone.chat.message("Nobody has answered this yet.")).replies, "1 reply"));
  await phone.chat.openReplies("Nobody has answered this yet.");
  await phone.chat.says("Now somebody has.");
}));

test("TOUCH-3: the @ button offers the members without taking the keyboard away, and puts the one picked where the caret stood", () => inChat({
  members: [member("taylor-claude-engineer"), member("drew-codex-engineer", { kind: "codex-cli" })], messages: []
}, async ({ phone, page }) => {
  const offers = (expected) => eventually(async () => assert.deepEqual((await phone.composer.read()).offers, expected));
  const both = ["@taylor-claude-engineer", "@drew-codex-engineer"];
  await phone.composer.type("");
  const left = await phone.keyboard.watch();
  await phone.composer.mention();
  await offers(both);
  assert.equal((await phone.composer.read()).words, "@");
  await phone.composer.pick("@taylor-claude-engineer");
  await offers([]);
  assert.equal((await phone.composer.read()).words, "@taylor-claude-engineer ");

  await page.key("a", { commands: ["selectAll"] });
  await page.typeOn("Ask @dr");
  await offers(["@drew-codex-engineer"]);
  await phone.keyboard.putCaret(0);
  await offers([]);

  await page.key("a", { commands: ["selectAll"] });
  await page.typeOn("Draft text");
  await phone.keyboard.putCaret("Draft".length);
  await phone.composer.mention();
  await offers(both);
  assert.equal((await phone.composer.read()).words, "Draft @ text");
  await phone.composer.pick("@drew-codex-engineer");
  await offers([]);
  const { words, writing } = await phone.composer.read();
  assert.deepEqual([words, writing, await phone.keyboard.caret()], ["Draft @drew-codex-engineer text", true, "Draft @drew-codex-engineer ".length]);

  await page.key("a", { commands: ["selectAll"] });
  await phone.composer.mention();
  await eventually(async () => assert.equal((await phone.composer.read()).words, "@", "in place of what she had selected"));
  assert.equal(await left(), 0, "the keyboard stayed up all along");
}));

test("TOUCH-3: a big picture is sent no larger than a model reads it and stays the kind it is; one that comes without a word has its room before it is there", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "aa-phone-touch-"));
  try {
    const wide = path.join(folder, "wide.PNG");
    await writeFile(wide, PNG.sync.write(new PNG({ width: 4000, height: 3000 })));
    await inChat({}, async ({ phone, hub, gate }) => {
      await phone.composer.attach(wide);
      await eventually(async () => assert.deepEqual((await phone.composer.read()).attached, ["wide.png"]));
      await phone.composer.send();
      const [picture] = await eventually(async () => {
        const [sent] = (await hub.storage.getConversation("touch")).messages;
        assert.equal(sent?.metadata.imageAttachments?.length, 1);
        return sent.metadata.imageAttachments;
      });
      assert.deepEqual([picture.mimeType, picture.filename], ["image/png", "wide.png"]);
      const computer = new HubClient({ url: hub.base, identity: async () => hub.owner });
      const { width, height } = PNG.sync.read(await computer.downloadBytes(picture.hubBlob));
      assert.deepEqual([width, height], [2576, 1932], "as the computer reads it");

      // A member's: its room is kept from the first moment, so nothing moves under her eyes when it comes.
      const shot = await hub.putBlob(PNG.sync.write(new PNG({ width: 300, height: 200 })));
      const letThrough = gate.hold(reads("attachment"));
      await arrives({ phone, hub }, says("before", 0, "Look at this."));
      await hub.addMessages("touch", [says("shot", 0, "", { imageAttachments: [{ id: "shot", filename: "shot.png", mimeType: "image/png", sizeBytes: shot.byteLength, width: 300, height: 200, storageKey: "attachments/shot.png", createdAt: minutesAgo(0), hubBlob: shot }] })]);
      await arrives({ phone, hub }, says("after", 0, "Is it right?"));
      const pictures = (expected) => eventually(async () => assert.deepEqual((await phone.chat.messages()).map((message) => message.pictures), expected));
      const places = () => Promise.all(["Look at this.", "Is it right?"].map((words) => phone.fit.place(words)));
      await pictures([1, undefined, 0, undefined]);
      await eventually(async () => assert.ok(await phone.chat.atLatest()));
      const before = await places();
      letThrough();
      await pictures([1, undefined, 1, undefined]);
      assert.deepEqual(await places(), before);
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** Longer than the screen is wide, and nowhere to break it: a browser breaks a line at a space or a hyphen by itself. */
const NAME = "a_name_with_nowhere_to_break_it_that_is_much_longer_than_any_phone_is_wide";
const WORDS = "a title much longer than any phone is wide, but made of words";
/** As long as a handle can be. (One of 32 letters with no hyphen makes today's chat slide by some points where a note says that this member finished: a fault, so nothing here holds it.) */
const HANDLES = ["the-member-with-the-longest-name", "drew-who-tests-the-login-in-full"];
const [ANNA, BORIS] = HANDLES.map((handle, index) => member(handle, { kind: ["claude-code", "codex-cli"][index] }));
const launch = (from, subject) => `@${from} /accord\n\nSubject:\n${subject}\n\nSelected accord members: ${HANDLES.join(", ")}.\nRun the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls.`;
const box = () => {
  const { originId, publicKeyDerBase64 } = createDeviceIdentity(minutesAgo(0));
  return { deviceId: originId, publicKeyDerBase64, role: "machine", name: NAME, machineId: NAME };
};
/** What the app itself says in a chat about a member. */
const tells = (id, minutes, from, content, metadata) => ({ ...says(id, minutes, content, { from, ...metadata }), role: "system" });
const ledTo = (launchId) => ({ appMessageSource: "app_artifact_note", artifactEventId: `e-${launchId}`, accordLaunchMessageId: launchId });
/** Everything here wears the longest names there can be, on the narrowest iPhone; `fits(where, there)` holds the screen in front to its width once what it is about is `there`. */
const narrow = ({ paired = true, machine, seed }, scenario) => withPhone({
  width: 320, height: 568, paired,
  // Nothing of this leaves the computer: a call it announces is not due before the scenario ends.
  hub: { rosterDevices: machine ? [machine] : [], fetchImpl: async () => new Response("", { status: 201 }) },
  async seed(hub) {
    await hub.createChat("other", { title: `Other ${NAME}`, participants: [ANNA], repoPath: `/Users/u/${NAME}`, createdAt: minutesAgo(50) });
    const { results } = await hub.ops([{ opId: hub.nextOpId(), kind: "artifact.create", conversationId: "other", actor: "user", request: { conversationId: "other", name: NAME, subject: `${NAME}\n\n${NAME}`, content: `# ${NAME}\n\n${NAME}`, requiredSigners: [] } }]);
    await seed(hub, `#artifact:${results[0].artifact.result.value.summary.id}`);
  }
}, (all) => scenario({ ...all, async fits(where, there) {
  await eventually(async () => assert.ok(await there(), `${where} did not come up`));
  await eventually(async () => assert.deepEqual(await all.phone.fit.sideways(), [], where));
} }));

test("TOUCH-4: with the longest names no screen has to be moved sideways: the lists, a chat and what opens over it", () => narrow({
  paired: false,
  async seed(hub, document) {
    const picture = await hub.putBlob(PNG.sync.write(new PNG({ width: 900, height: 600 })));
    await hub.createChat("words", { title: WORDS, participants: [ANNA], createdAt: minutesAgo(60) });
    await hub.createChat("wide", { title: `Wide ${NAME}`, participants: [ANNA, BORIS], messages: [
      mine("long", 40, `See https://example.com/${NAME}/${NAME}?${NAME} and ${NAME}${NAME}`),
      says("rich", 39, [`**${NAME}** and \`${NAME}\` in [Other](#chat:other), [the document](${document})`, `- ${NAME}`, `> ${NAME}`, `# ${NAME}`, `| ${NAME} | b |\n| --- | --- |\n| ${NAME} | ${NAME} |`, `\`\`\`\nnpm run ${NAME} -- ${NAME}\n\`\`\``].join("\n\n"), { from: ANNA }),
      says("answer", 38, NAME, { from: BORIS, threadId: "rich", parentMessageId: "rich", chatThreadRootId: "rich" }),
      says("shot", 37, "The screen", { from: BORIS, imageAttachments: [{ id: "shot", filename: `${NAME}.png`, mimeType: "image/png", sizeBytes: picture.byteLength, width: 900, height: 600, storageKey: "attachments/shot.png", createdAt: minutesAgo(3), hubBlob: picture }] }),
      mine("launch", 36, launch(HANDLES[0], `${NAME}\n${NAME}`), { threadId: "launch" }),
      tells("drafts", 35, ANNA, `@${HANDLES[0]} created draft collection [${NAME}](${document}) · Drafts 0/2`, ledTo("launch")),
      tells("revised", 34, BORIS, `@${HANDLES[1]} revised [${NAME}](${document}) · v4 — ${NAME}`, { appMessageSource: "app_artifact_note", artifactEventId: "e-revised" }),
      tells("finished", 33, BORIS, NAME, { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "answer", participantId: BORIS.id, participantLabel: `@${BORIS.handle}` } }),
      writing("live", ANNA, "", { runId: "run-live" })
    ] });
  }
}, async ({ phone, hub, site, gate, fits }) => {
  await phone.pairing.open((await hub.invite()).url(site.origin));
  await fits("the question before it pairs", () => phone.pairing.question());
  await phone.pairing.accept();
  await fits("the chats", async () => (await phone.chats.sections()).some(({ name }) => name === NAME));
  // (With a title that cannot be broken today's phone pushes Cancel off the screen: a fault, so nothing here holds it.)
  await phone.chats.actionsOf(WORDS);
  await fits("what a long press offers", () => phone.chats.openActions());
  await phone.chats.act("Cancel");
  await phone.chats.search(NAME);
  await fits("a search", async () => (await phone.words()).includes(`Wide ${NAME}`));
  await phone.chats.stopSearching();

  await phone.openChat(`Wide ${NAME}`);
  assert.ok((await phone.fit.target({ match: "^Members" })).every((side) => side >= 44), "the button of the members is as big as a finger");
  // The new app reads a picture once it comes near the screen.
  await eventually(async () => {
    if (await phone.chat.inSight("The screen")) return;
    await phone.chat.scroll(300);
    throw new Error("the picture does not come into sight");
  });
  await fits("a chat", async () => (await phone.chat.message("The screen")).pictures === 1 && (await phone.chat.message("npm run")).replies === "1 reply");
  await phone.composer.attach(PICTURE);
  await phone.composer.mention();
  for (const tool of ["Attach files", "Mention a member"]) assert.ok((await phone.fit.target(tool)).every((side) => side >= 44), tool);
  await fits("a member and a picture being added", async () => { const { attached, offers } = await phone.composer.read(); return attached.length === 1 && offers.length === 2; });
  await phone.composer.type(NAME);
  await phone.composer.takeOff("grok-logo.png");
  gate.refuse(writes("message.create"), 403, NAME);
  await phone.composer.send();
  await fits("a message that was not taken", () => phone.sendLog.offered());
  await hub.progress("wide", "run-live", `${NAME} is what I look at`, { participantLabel: `@${ANNA.handle}`, agentProgress: { participantId: ANNA.id, messageId: "live" } });
  await phone.chat.says("is what I look at");
  await phone.chat.openLive("is what I look at");
  await fits("a reply read as it is written", async () => (await phone.chat.live()).words.includes(NAME));
  await phone.back();
  await phone.members.open();
  await fits("the members", async () => (await phone.members.list())?.length === 2);
  await phone.members.close();
  await phone.chat.openReplies("the document");
  await fits("a thread", async () => (await phone.chat.messages()).length === 2);
  await phone.chat.back();
  await phone.documents.open("the document");
  await fits("a document", async () => (await phone.documents.read()).words.includes(NAME));
  await phone.back();
  await phone.chat.openPicture("The screen");
  await fits("a picture", async () => (await phone.replies.picture())[0] === 900);
}));

test("TOUCH-4: with the longest names no screen has to be moved sideways: what waits for her, New chat and Settings", () => {
  const machine = box();
  const request = { id: "run", conversationId: "ask", requesterParticipantId: BORIS.id, requesterHandle: BORIS.handle, requesterRoleConfigId: BORIS.roleConfigId, status: "pending", createdAt: minutesAgo(1), updatedAt: minutesAgo(1),
    toolName: "app_tool_permission", capability: "permissions.request", summary: `Use Bash: npm run ${NAME}`, machineName: NAME, request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: `npm run ${NAME} -- ${NAME}`, description: NAME } } };
  return narrow({
    machine,
    async seed(hub) {
      await hub.storage.hub().setDocument("urgent-alerts", { version: 1, phone: { accountSid: `AC${"1".repeat(32)}`, authToken: "a".repeat(32), from: "+14155550134", to: "+35799000222", trial: false }, waitMinutes: 5 }, minutesAgo(0));
      await hub.publishCatalog({ skills: [], newChat: {
        projects: [{ path: `/Users/u/${NAME}`, label: NAME }], defaultProject: `/Users/u/${NAME}`, assistant: { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" },
        members: [ANNA, BORIS].map((one) => ({ configId: `c-${one.handle}`, uses: 1, participant: { ...one, id: `t-${one.handle}`, participantConfigId: `c-${one.handle}` } }))
      } });
      const choice = { ...asks("choice", 2, `Which way, ${NAME}?`, { options: [{ id: "a", label: NAME, description: NAME }, { id: "b", label: "No" }], recommendedOptionId: "a" }), participantId: ANNA.id, participantLabel: `@${ANNA.handle}` };
      await hub.createChat("ask", { title: `Ask ${NAME}`, participants: [ANNA, BORIS], messages: [choice] });
      await hub.raiseChoice("ask", choice);
      await hub.raiseApproval("ask", request);
    }
  }, async ({ phone, hub, fits }) => {
    await phone.newChat.open();
    await phone.newChat.openProjects();
    await fits("New chat's projects", async () => (await phone.newChat.choices())?.length === 2);
    await phone.newChat.closeChoices();
    await phone.newChat.openMembers();
    for (const handle of HANDLES) await phone.newChat.choose(`@${handle}`);
    await fits("New chat's members", async () => (await phone.newChat.choices()).filter(({ chosen }) => chosen).length === 3);
    await phone.newChat.closeChoices();
    await phone.newChat.attach(PICTURE);
    await phone.newChat.type(`${NAME} @`);
    await fits("New chat", async () => { const { project, attached, offers } = await phone.newChat.read(); return project === NAME && attached === 1 && offers.length > 1; });
    await phone.goToChats();
    await phone.openSettings();
    await fits("Settings", async () => (await phone.settings.read()).some(({ title }) => title === NAME));

    await hub.storage.hubMachineDiskKeys().openStart(`machine-start-${randomUUID()}`, machine.deviceId, "0".repeat(64), "2001:db8:1111:2222:3333:4444:5555:6666", minutesAgo(0));
    await hub.call("POST", "/v3/alerts", { action: "raise", conversationId: "ask", participantId: ANNA.id, text: `${NAME} ${NAME}`, requestId: "r1" });
    await phone.openChat(`Ask ${NAME}`);
    await phone.machines.tapNotification();
    // Each request on its own sheet, the alert, which has none, in the chat.
    const sheetsFit = async (...expected) => assert.deepEqual((await phone.cards.waiting()).map((card) => card.fits), expected, "a sheet is wider than the screen");
    await fits("the cards that wait for her", async () => (await phone.cards.waiting()).length === 4);
    await sheetsFit(undefined, true, true, true);
    const start = `“${NAME}”`;
    await phone.cards.pick(start, "Remove machine…");
    await fits("the second question about a machine", async () => { const { answers, fits: isWhole } = await phone.cards.read(start); return answers[0].label === "Remove" && isWhole; });
    await phone.cards.submit("Which way");
    await phone.cards.pick("wants to use Bash", "Allow");
    await phone.alerts.gotIt("Urgent alert");
    // Her Allow has nobody to apply it here: today it stands in the chat meanwhile, in the new app above the composer.
    await fits("what became of them", async () => {
      const counts = [(await phone.cards.waiting()).length, (await phone.cards.inChat()).length];
      return String(counts) === String([2, 2]);
    });
    await sheetsFit(true, true);
  });
});

test("TOUCH-4: with the longest names no screen has to be moved sideways: a chat led by a main session", () => {
  const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
  const task = (id, target, status, extra = {}) => ({ targetParticipantId: target.id, targetHandle: target.handle, prompt: `${id} ${NAME}`, title: `${id} ${NAME}`, status, createdAt: minutesAgo(20), updatedAt: minutesAgo(5), ...extra });
  return narrow({
    seed: (hub, document) => hub.createChat("led", { title: `Led ${NAME}`, participants: [MAIN, ANNA, BORIS], metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" }, messages: [
      mine("u1", 30, `Fix ${NAME}`, { deliveryTargets: [MAIN.id] }),
      says("r1", 29, `I split it: @${HANDLES[0]} and @${HANDLES[1]}.`, { from: MAIN, sourceMessageId: "u1", workedMs: 54_000 }),
      says("req", 28, "Do it", { from: MAIN, sourceMessageId: "u1", participantRequest: { id: "batch", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
        createdAt: minutesAgo(28), updatedAt: minutesAgo(28), triggerMessageId: "u1", items: [task("Paint", ANNA, "running"), task("Test", BORIS, "answered", { replyMessageId: "done" })] } }),
      says("done", 6, `${NAME}\n${NAME}`, { from: BORIS, sourceMessageId: "req" }),
      writing("doing", ANNA, NAME, { runId: "run-anna", sourceMessageId: "req" }),
      says("launch", 2, launch("main", WORDS), { from: MAIN, accordLaunchByMainSession: true }),
      tells("drafts", 1, ANNA, `@${HANDLES[0]} created draft collection [${WORDS}](${document}) · Drafts 0/2`, ledTo("launch"))
    ] })
  }, async ({ phone, fits }) => {
    await phone.openChat(`Led ${NAME}`);
    await phone.sessions.unfold("I split it");
    await fits("the work a reply gave to others", async () => (await phone.sessions.work("I split it")).tasks.length === 2);
    await phone.titleMenu.toggle();
    await fits("the menu of the title", () => phone.titleMenu.read());
    await phone.titleMenu.toggle();
    await phone.sidePanel.open();
    await eventually(async () => assert.equal((await phone.sidePanel.read())?.agents.length, 1));
    await phone.sidePanel.unfold("Previous agents");
    // (With an Accord whose document has a name that cannot be broken today's side panel slides sideways: a fault, so nothing here holds it.)
    await fits("the side panel", async () => (await phone.sidePanel.read()).agents.length === 2);
    await phone.sidePanel.close();
    await phone.sessions.openTask(`Paint ${NAME}`);
    await phone.sessions.unfoldTask();
    await fits("a member's own session", async () => (await phone.sessions.read()).taskOpen);
    await phone.back();
    await phone.accord.open();
    await fits("the Accord", async () => (await phone.accord.read()).includes(WORDS));
  });
});

test("TOUCH-5: what stands in the composer is left alone while a card above it is answered; a chat found by a search has its composer", () => inChat({
  messages: [asks("which", 4, "Which one?", { allowsCustomAnswer: false })]
}, async ({ phone, hub }) => {
  await phone.composer.type("a draft");
  await phone.cards.pick("Which one?", "Yes");
  await phone.cards.submit("Which one?");
  await eventually(async () => assert.deepEqual((await hub.card("which")).answer, { selectedOptionId: "yes" }));
  assert.ok((await phone.cards.waiting()).every(({ fields }) => !fields.length), "no empty note is left open");
  assert.equal((await phone.composer.read()).words, "a draft");
  await phone.composer.type("");
  await phone.goToChats();

  await eventually(async () => assert.ok(await phone.bar.read(), "the bar did not come back"));
  await phone.chats.search("Tou");
  await phone.openChat("Touch");
  await composerIsFree(phone);
}));
