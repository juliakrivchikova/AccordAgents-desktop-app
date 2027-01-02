/** What waits for her answer on the phone: a card says what it asks, is answered once, and shows what became of the answer. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { PNG } from "pngjs";
import { homeScreen } from "./phone-driver/lockScreen.mjs";
import { asked, eventually, everything, member, minutesAgo, withPhone, writes } from "./phone-suite.mjs";

const DREW = member("drew");
const GERA = member("gera");
const MAIN = member("main", { id: "p-main", roleConfigId: "main-session" });
const TIME = "\\d\\d:\\d\\d";

const approval = (id, from, extra) => ({ id, conversationId: "cards", requesterParticipantId: from.id, requesterHandle: from.handle, requesterRoleConfigId: from.roleConfigId, status: "pending", ...extra });
/** What a member's CLI asks before it goes on. */
const cliAsks = (id, from, summary, request) => approval(id, from, { toolName: "app_tool_permission", capability: "permissions.request", summary, request: { kind: "toolPermission", ...request } });
/** A member's message that ends in a choice. */
const asks = (id, minutes, question, extra = {}) => ({ id: `m-${id}`, role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "It can go two ways.", status: "done", createdAt: minutesAgo(minutes),
  metadata: { pendingChoice: { id, title: question, question, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], status: "pending", askedAt: minutesAgo(minutes), ...extra } } });

const raise = (hub, card) => (card.metadata
  ? hub.raiseChoice("cards", card)
  : hub.raiseApproval("cards", { ...card, createdAt: minutesAgo(0), updatedAt: minutesAgo(0) }));

/** The scenario starts in a chat with these messages, where these cards were raised one after another. */
const inChat = ({ members = [DREW], messages = [], cards = [], metadata, seed, ...options }, scenario) => withPhone({
  ...options,
  async seed(hub) {
    await seed?.(hub);
    await hub.createChat("cards", { title: "Cards", participants: members, messages: [...messages, ...cards.filter((card) => card.metadata)], ...(metadata ? { metadata } : {}) });
    for (const card of cards) await raise(hub, card);
  }
}, async (all) => {
  await all.phone.openChat("Cards");
  await eventually(async () => assert.equal((await all.phone.cards.waiting()).length, cards.length, "all that was raised waits for her"));
  await scenario(all);
});

/** What stands on the field for a note. The new app opens it by a button. */
const NOTE = "Note";

const answerOf = async (hub, id) => (await hub.card(id)).answer;
/** Another member's words come in while she is on a card. */
const wordsArrive = async ({ phone, hub }, id) => {
  await hub.addMessages("cards", [{ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content: `News ${id}`, status: "done", createdAt: minutesAgo(0) }]);
  await phone.chat.says(`News ${id}`);
};

test("CARD-1: a permission says what it is for and on which machine, is answered once, survives a start of the app and leaves once applied; a question answered before stays folded in its place", () => {
  const { createDeviceIdentity } = createRequire(import.meta.url)("../dist/main/main/services/deviceIdentity.js");
  const machine = createDeviceIdentity(minutesAgo(0));
  const request = { capability: "read", path: "src/index.ts" };
  return inChat({
    // A machine the server can start: only then is there a Wake to misplace.
    hub: { rosterDevices: [{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "cloud-box", machineId: "m1" }] },
    seed: (hub) => hub.call("PUT", "/v1/machine-wake", { machines: [{ machineId: "m1", instanceId: "i-0abcdef1234567890", region: "us-east-1",
      credentials: { accessKeyId: "AKIAEXAMPLEWAKEKEY001", secretAccessKey: "syntheticSecretKeyForQaOnly00000", region: "us-east-1" } }] }),
    messages: [{
      ...asks("where", 9, "Which fix should I build?", { title: "Where to fix", options: [{ id: "relay", label: "In the relay" }, { id: "phone", label: "On the phone" }], status: "selected", selectedOptionId: "relay", selectedAt: minutesAgo(8) }),
      content: ["Working on it.", "", "User choice:", "T: Where to fix", "Q: Which fix should I build?", "O1: In the relay", "O2: On the phone", "R: O1", "", "I will start as soon as you pick.", "",
        "User choice:", "T: When to ship", "Q: When should it ship?", "O1: Today", "O2: Next week", "R: O2", "",
        "```", "User choice:", "Q: this one is only quoted", "```"].join("\n")
    }, { id: "hers", role: "user", content: "User choice: I would rather do it the other way.", status: "done", createdAt: minutesAgo(7) }],
    cards: [approval("read", DREW, { toolName: "app_paper_read", capability: "artifacts.read", request, summary: "Read src/index.ts", machineName: "cloud-box" })]
  }, async ({ phone, hub }) => {
    const { words } = await phone.chat.message("Working on it.");
    for (const kept of ["I will start as soon as you pick.", "this one is only quoted"]) assert.ok(words.includes(kept), kept);
    for (const cut of ["T: Where to fix", "O1: In the relay", "T: When to ship", "O2: Next week"]) assert.ok(!words.includes(cut), "asked by a card, not in the member's words");
    await phone.chat.says("User choice: I would rather do it the other way.");

    // Today's line names a card by its title, the new one by its question.
    const [ASKED, untold] = ["Which fix should I build?", "Where to fix"];
    const answered = await eventually(() => phone.cards.read(ASKED));
    assert.match(answered.says, new RegExp(`${ASKED.replace("?", "\\?")}.*In the relay,? ${TIME}`));
    assert.ok(!answered.says.includes(untold), "one line: what was asked and what she chose");
    await phone.cards.unfold(ASKED);
    const { says, answers, given } = await eventually(() => phone.cards.answered(ASKED));
    assert.match(says, /Which fix should I build\?.*Answered by you/);
    assert.deepEqual([answers, given], [["In the relay", "On the phone"], ["In the relay"]]);
    assert.deepEqual((await phone.cards.read(ASKED)).answers, [], "it is not asked again");
    await phone.cards.unfold(ASKED);
    await eventually(async () => assert.equal((await phone.cards.read(ASKED)).open, false));

    const [card] = await phone.cards.waiting();
    for (const what of ["@drew", "Read src/index.ts", "cloud-box"]) assert.ok(card.says.includes(what), `${what} in: ${card.says}`);
    assert.doesNotMatch(await phone.words(), /Wake/, "a machine is woken in Settings, never over a chat");
    await phone.cards.pick("Read src/index.ts", "Allow");
    const allowed = async () => {
      const now = await phone.cards.read("Allowed. Waiting for it to be applied.");
      assert.deepEqual([now.answers, now.faded], [[], false]);
    };
    await eventually(allowed);
    assert.deepEqual(await answerOf(hub, "read"), { approve: true, draftOverride: request });
    await phone.relaunch();
    await phone.openChat("Cards");
    await eventually(allowed);
    assert.equal((await hub.phoneOps("card.answer")).length, 1);
    await hub.settleCard("cards", "read", { applied: true });
    await phone.cards.gone("Allowed.");

    await phone.goToChats();
    await phone.openSettings();
    await eventually(async () => assert.ok((await phone.settings.read()).some(({ title, offers }) => title.includes("cloud-box") && offers.some(({ label }) => label === "Wake"))));
  });
});

test("CARD-2: in a chat with a main session its card names nobody, and a member's card is named by the member's task, however long, within a narrow screen", () => {
  const task = "Check that the login page keeps the session after a reload on every browser";
  const command = "npm test -- --grep 'the login page keeps the session after a reload'";
  const wantsBash = (id, from) => cliAsks(id, from, `Use Bash: ${command}`, { toolName: "Bash", toolInput: { command } });
  const at = minutesAgo(4);
  return inChat({
    width: 360, height: 800, members: [MAIN, DREW], metadata: { mainSessionParticipantId: MAIN.id, chatView: "sessions" },
    messages: [
      { id: "u1", role: "user", content: "Run the tests", status: "done", createdAt: minutesAgo(5), metadata: { deliveryTargets: [MAIN.id] } },
      { id: "req", role: "participant", participantId: MAIN.id, participantLabel: "@main", content: "@drew check it", status: "done", createdAt: at, metadata: { sourceMessageId: "u1", participantRequest: {
        id: "b", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: at, updatedAt: at,
        items: [{ targetParticipantId: DREW.id, targetHandle: "drew", prompt: "Check it", title: task, status: "running", createdAt: at }]
      } } }
    ],
    cards: [wantsBash("of-main", MAIN), wantsBash("of-drew", DREW)]
  }, ({ phone }) => eventually(async () => {
    const [ofMain, ofDrew] = await phone.cards.waiting();
    assert.equal(ofMain.who, "");
    assert.doesNotMatch(ofMain.says, /@main|Main session/);
    assert.equal(ofDrew.who, task);
    assert.doesNotMatch(ofDrew.says, /@drew/);
    assert.deepEqual([ofMain.fits, ofDrew.fits], [true, true]);
  }));
});

test("CARD-4: Claude Code's plan is its own card, read whole before it is approved, with the CLI's own answers", () => {
  const plan = (id, title) => cliAsks(id, DREW, "Ready to code?", { agentMode: "plan", toolName: "ExitPlanMode", planApproval: { plan: `# ${title}\n\n1. Write **hello.txt** with \`hi\`.\n2. Run the tests.` } });
  return inChat({ ...homeScreen(), cards: [plan("yes", "Add hello.txt"), plan("no", "Add a second file")] }, async ({ phone, hub }) => {
    const card = await phone.cards.read("Add hello.txt");
    for (const words of [...["@drew wrote a plan"], "Claude has written up a plan and is ready to execute. Would you like to proceed?"]) assert.ok(card.says.includes(words), words);
    assert.deepEqual(card.plan, { points: ["Write hello.txt with hi.", "Run the tests."], bold: ["hello.txt"] });
    assert.deepEqual(card.answers.map(({ label }) => label), ["Yes, auto-accept edits", "Yes, manually approve edits", "No, keep planning"]);

    await phone.cards.pick("Add hello.txt", "Yes, auto-accept edits");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "yes"), { approve: true, planDecision: { optionId: "yes-accept-edits-keep-context" } }));
    await eventually(() => phone.cards.read("Yes, auto-accept edits. Waiting for it to be applied."));

    // Today the field stands beside the answers, in the new app it comes with the answer it belongs to.
    const keepPlanning = () => phone.cards.pick("Add a second file", "No, keep planning");
    const [toField, send] = [keepPlanning, () => phone.cards.pick("No, keep planning", "Send")];
    await toField();
    const about = "No, keep planning";
    const [field] = await eventually(async () => {
      const { fields } = await phone.cards.read(about);
      assert.equal(fields[0]?.hint, "Tell Claude what to change");
      return fields;
    });
    await phone.cards.write(about, field.name, "Split it into two steps.");
    await send();
    await eventually(async () => assert.deepEqual(await answerOf(hub, "no"), { approve: false, planDecision: { optionId: "no", feedback: "Split it into two steps." } }));

    await phone.goToChats();
    await phone.putAway();
    await raise(hub, plan("tapped", "Add a third file"));
    await phone.lockScreen.ring();
    await phone.lockScreen.tap("Approval needed in Cards");
    await phone.shows("chat");
    await eventually(async () => {
      const opened = await phone.cards.opened();
      assert.deepEqual([opened?.says.includes("Add a third file"), opened?.answers.length], [true, 3], "the tap opens the plan to be read");
    });
    await hub.quiet();
    assert.equal(await answerOf(hub, "tapped"), undefined, "and approves nothing");
  });
});

test("CARD-5: a CLI's own questions are one card, answered together or cancelled", () => {
  const questions = (id, color) => cliAsks(id, DREW, `${color} (+1 more)`, { agentMode: "default", toolName: "AskUserQuestion", userQuestion: { questions: [
    { id: "q1", header: "Color", question: color, options: [{ label: "Blue", description: "Calm" }, { label: "Red" }], multiSelect: false, allowsOther: true },
    { id: "q2", header: "Fruits", question: "Which fruits do you like?", options: [{ label: "Apple" }, { label: "Banana" }], multiSelect: true, allowsOther: true }
  ] } });
  const color = "Which color do you prefer?";
  const fruits = "Which fruits do you like?";
  return inChat({ ...homeScreen(), cards: [questions("answered", color), questions("cancelled", "Which color for the icon?")] }, async ({ phone, hub }) => {
    const card = await phone.cards.read(color);
    assert.deepEqual(card.questions.map(({ asks: question, answers }) => [question, answers.map(({ label }) => label)]),
      [[color, ["Blue", "Red", "Write your own answer"]], [fruits, ["Apple", "Banana", "Write your own answer"]]]);
    assert.equal(card.questions[0].answers[0].about, "Calm");
    assert.deepEqual([card.canSubmit, card.canCancel], [false, true]);

    await phone.cards.pick(color, "Red", { of: color });
    await phone.cards.pick(color, "Blue", { of: color });
    await phone.cards.write(color, NOTE, "navy if possible", { of: color });
    await phone.cards.pick(color, "Apple", { of: fruits });
    await phone.cards.pick(color, "Write your own answer", { of: fruits });
    await phone.cards.write(color, "Your answer", "Mango", { of: fruits });
    const mango = path.join(hub.dir, "mango.png");
    await writeFile(mango, PNG.sync.write(new PNG({ width: 2, height: 2 })));
    await phone.cards.attach(color, mango, { of: fruits });
    const picked = (await phone.cards.read(color)).questions.map(({ answers }) => answers.filter((one) => one.picked).map(({ label }) => label));
    assert.deepEqual(picked, [["Blue"], ["Apple", "Write your own answer"]], "one color, several fruits");
    await phone.cards.submit(color);
    await eventually(async () => {
      const { approve, questionAnswers: { q1, q2: { attached, ...q2 } } } = await answerOf(hub, "answered");
      assert.deepEqual([approve, q1, q2, attached.imageAttachments.map(({ filename }) => filename)], [true, { selected: ["Blue"], note: "navy if possible" }, { selected: ["Apple"], other: "Mango" }, ["mango.png"]]);
    });
    await eventually(() => phone.cards.read("Answered: Color: Blue (note: navy if possible); Fruits: Apple, \"Mango\" (attached: mango.png). Waiting for it to be applied."));

    await phone.cards.cancel("Which color for the icon?");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "cancelled"), { approve: false }));

    await phone.closeApp();
    await raise(hub, questions("tapped", "Which color for the page?"));
    await phone.lockScreen.ring();
    await phone.lockScreen.tap("Approval needed in Cards");
    await phone.shows("chat");
    await eventually(async () => assert.deepEqual((await phone.cards.opened())?.questions.map(({ asks: question }) => question), ["Which color for the page?", fruits], "the tap opens the questions, also with the app closed"));
  });
});

test("CARD-11: an option that is a picture is seen large and chosen there, a finger aside brings the next one; its words choose too, and nothing goes before Submit", () => {
  const where = "Where does Send all stand?";
  const picture = async (hub, id, width) => {
    const bytes = PNG.sync.write(new PNG({ width, height: 400 }));
    return { id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: bytes.length, width, height: 400, storageKey: `attachments/${id}.png`, createdAt: minutesAgo(1), hubBlob: await hub.putBlob(bytes) };
  };
  const card = cliAsks("where", DREW, where, { agentMode: "default", toolName: "app_chat_ask_user", userQuestion: { questions: [
    { id: "q1", question: where, options: [{ label: "At the bottom" }, { label: "In the top row" }, { label: "In the menu" }], multiSelect: false, allowsOther: true }
  ] } });
  return inChat({
    async seed(hub) {
      const [bottom, top] = card.request.userQuestion.questions[0].options;
      [bottom.picture, top.picture] = [await picture(hub, "bottom", 700), await picture(hub, "top", 800)];
    },
    cards: [card]
  }, async ({ phone, hub }) => {
    await phone.cards.openPicture(where, "At the bottom");
    await eventually(async () => assert.deepEqual(await phone.cards.large(), { says: "At the bottom 1 of 2 Choose", width: 700 }));
    await phone.cards.flip(120);
    await phone.cards.flip(-120);
    await eventually(async () => assert.deepEqual(await phone.cards.large(), { says: "In the top row 2 of 2 Choose", width: 800 }));
    await phone.cards.choose("Choose");
    const picked = async () => (await phone.cards.read(where)).answers.filter((one) => one.picked).map(({ label }) => label);
    await eventually(async () => assert.deepEqual(await picked(), ["In the top row"]));
    assert.equal(await answerOf(hub, "where"), undefined, "a pick sends nothing");
    await phone.cards.pick(where, "In the menu");
    await eventually(async () => assert.deepEqual(await picked(), ["In the menu"]));
    await phone.cards.pick(where, "At the bottom");
    await phone.cards.submit(where);
    await eventually(async () => assert.deepEqual(await answerOf(hub, "where"), { approve: true, questionAnswers: { q1: { selected: ["At the bottom"] } } }));
  });
});

test("CARD-9: a card that blocks a task takes a proposal's answer by one button or in her own words, and has no Cancel", () => {
  const blocks = (id, text, options, failure) => approval(id, DREW, { toolName: "app_chat_ask_user", capability: "questions.ask", summary: text, request: { kind: "userQuestion",
    blocksTask: { taskId: "t-1", title: "Move the store", participantId: DREW.id, handle: "drew", batchId: "b-1", ...(failure ? { failure } : {}) },
    userQuestion: { ...(options ? { proposal: true } : {}), questions: [{ id: "q1", question: text, options: options ?? [], multiSelect: false, allowsOther: true }] } } });
  const rename = [{ label: "Rename" }, { label: "Not now", declines: true }];
  const old = "The old name is in two places. Rename the column now?";
  return inChat({ ...homeScreen(), cards: [blocks("taken", old, rename), blocks("worded", "Drop the index too?", rename), blocks("plain", "Which region?"), blocks("failed", "@drew stopped: CLI error.", [{ label: "Continue" }], true)] }, async ({ phone, hub }) => {
    const proposal = await phone.cards.read("Rename the column now?");
    assert.deepEqual([proposal.answers.map(({ label }) => label), proposal.canCancel, proposal.canSubmit], [["Own answer", "Not now", "Rename"], false, undefined], "the recommended one last, at the right");
    assert.match(proposal.says, /The old name is in two places\. Rename the column now\?/);
    await phone.cards.pick("Rename the column now?", "Rename");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "taken"), { approve: true, questionAnswers: { q1: { selected: ["Rename"] } } }));

    await phone.cards.pick("Drop the index too?", "Own answer");
    await phone.cards.write("Own answer", "Your answer", "Only the unused one");
    await phone.cards.submit("Own answer");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "worded"), { approve: true, questionAnswers: { q1: { selected: [], other: "Only the unused one" } } }));

    assert.doesNotMatch((await phone.cards.read("CLI error")).says, /asks/, "the app's own card after a failure: nobody asks");
    const plain = await phone.cards.read("Which region?");
    assert.equal(plain.canCancel, false);
    await phone.cards.write("Which region?", "Your answer", "Frankfurt");
    await phone.cards.submit("Which region?");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "plain"), { approve: true, questionAnswers: { q1: { selected: [], other: "Frankfurt" } } }));
  });
});

test("CARD-10: the questions of a paper are one line that opens it; what she answers there goes to its owner, whoever saved it last, and waits no more", () => inChat({ members: [MAIN, DREW] }, async ({ phone, hub, page }) => {
  const question = (id, asks) => `\`\`\`decision\nid: ${id}\nquestion: ${asks}\noption: Yes\noption: No\n\`\`\``;
  const write = async (kind, actor, request) => (await hub.ops([{ opId: hub.nextOpId(), kind, conversationId: "cards", actor, request: { conversationId: "cards", ...request } }])).results[0].artifact.result.value.summary;
  const { id: artifactId, name } = await write("artifact.create", "drew", { name: "The plan", content: "To come.", contributors: ["main"] });
  await write("artifact.revise", "main", { artifactId, baseVersion: 1, content: `${question("day", "On Friday?")}\n\n${question("place", "In the office?")}` });
  for (const [id, text] of [["day", "On Friday?"], ["place", "In the office?"]]) {
    await raise(hub, approval(id, MAIN, { toolName: "app_chat_ask_user", capability: "questions.ask", summary: text, request: { kind: "userQuestion",
      blocksTask: { taskId: "t-1", title: "Meet", participantId: MAIN.id, handle: "main", batchId: "b-1", paper: { artifactId, name, version: 2, decisionId: id, question: text } },
      userQuestion: { questions: [{ id: "q1", question: text, options: [{ label: "Yes" }, { label: "No" }], multiSelect: false, allowsOther: true }] } } }));
  }
  const line = () => page.run((see) => see.all("button", see.front()).map((node) => see.words(node)).find((words) => words.endsWith("Open")));
  await eventually(async () => assert.match(await line() ?? "", /^The plan 2 decisions needed · waits \S+ Open$/));
  await page.tap((see) => see.all("button", see.front()).find((node) => see.words(node).endsWith("Open")));
  await page.tap((see) => see.all("[role=radio]").find((node) => see.words(node).startsWith("Yes")));
  await page.tap((see) => see.control("Add to batch"));
  await page.tap((see) => see.control("Send all"));
  await eventually(async () => assert.deepEqual((await hub.storage.getConversation("cards")).messages.at(-1).metadata.deliveryTargets, [DREW.id]));
  await phone.back();
  await eventually(async () => assert.match(await line() ?? "", /The plan 1 decision needed/));
}));

test("CARD-6: a removal is asked in plain words, and once approved it says what it waits for until it is applied", () => {
  const request = { kind: "participant_removal", operations: [{ type: "remove_participant_from_chat", participantId: GERA.id, handle: "gera" }] };
  return inChat({ members: [DREW, GERA], cards: [approval("removal", DREW, { toolName: "app_participants_request_change", capability: "participants.manage", request, summary: "Remove @gera from this chat" })] }, async ({ phone, hub }) => {
    const card = await phone.cards.read("@drew wants to remove @gera from this chat");
    assert.match(card.says, /once @drew's turn has ended and no member is running/);
    assert.deepEqual(card.answers.map(({ label }) => label), ["Yes, remove @gera", "No, keep @gera in this chat"]);
    await phone.cards.pick("wants to remove @gera", "Yes, remove @gera");
    await eventually(async () => assert.deepEqual(await answerOf(hub, "removal"), { approve: true, draftOverride: request }));
    await eventually(async () => {
      const { says, answers } = await phone.cards.read("Removal approved");
      assert.match(says, /Waiting for running turns to finish and for your computer to apply it, then @gera leaves this chat\./);
      assert.deepEqual(answers, []);
    });
    assert.deepEqual((await phone.cards.waiting()).filter(({ answers }) => answers.length), [], "nothing waits for her");
    await hub.settleCard("cards", "removal", { applied: true, appliedParticipantIds: [GERA.id] });
    await phone.cards.gone("Removal approved");
  });
});

test("CARD-7: a choice is made by finger: a pick answers nothing until Submit, a note moves with the pick, her own answer needs its words", () => inChat({
  cards: [
    asks("ship", 5, "Ship it?", { options: [{ id: "yes", label: "Yes", description: "Ship it today." }, { id: "no", label: "No", description: "Wait for the review." }], recommendedOptionId: "no" }),
    asks("drop", 4, "Drop the old one?", { recommendedOptionId: "yes" }),
    asks("name", 3, "Which name?")
  ]
}, async ({ phone, hub }) => {
  const picked = async (about) => (await phone.cards.read(about)).answers.filter((one) => one.picked).map(({ label }) => label);
  const field = async (about) => (await phone.cards.read(about)).fields.map(({ name, words, typing, inSight }) => ({ name, words, typing, inSight }));

  // The recommendation is picked up front and can be sent as it stands.
  const card = await phone.cards.read("Ship it?");
  assert.deepEqual(card.answers.slice(0, 2), [{ label: "Yes", off: false, picked: false, about: "Ship it today." }, { label: "No", off: false, picked: true, recommended: true, about: "Wait for the review." }]);
  assert.equal(card.canSubmit, true);
  await phone.cards.pick("Ship it?", "Yes");
  assert.deepEqual(await field("Ship it?"), [], "a field waits for her finger, the keyboard does not come up by itself");
  await phone.cards.write("Ship it?", NOTE, "after lunch");
  for (const answer of ["No", "Yes"]) {
    await phone.cards.pick("Ship it?", answer);
    assert.equal(await phone.cards.fieldUnder("Ship it?", NOTE), answer, "it stands under the answer it goes with");
  }
  await phone.cards.write("Ship it?", NOTE, "after lunch, please");
  await wordsArrive({ phone, hub }, "one");
  await phone.putAway();
  await phone.comeBack();
  await wordsArrive({ phone, hub }, "two");
  assert.deepEqual([await picked("Ship it?"), await field("Ship it?")], [["Yes"], [{ name: NOTE, words: "after lunch, please", typing: true, inSight: true }]], "what she does on a card is hers, whatever comes in");
  assert.equal(asked(hub, "card.answer").length, 0, "a pick is not an answer");
  await phone.cards.submit("Ship it?");
  await eventually(async () => assert.deepEqual(await answerOf(hub, "ship"), { selectedOptionId: "yes", note: "after lunch, please" }));

  await phone.cards.write("Drop the old one?", NOTE, "never mind");
  await phone.cards.cancel("Drop the old one?");
  await eventually(async () => assert.equal((await answerOf(hub, "drop"))?.cancel, true));
  assert.ok((await phone.cards.waiting()).every(({ says, fields }) => !says.includes("never mind") && fields.every(({ words }) => words !== "never mind")), "a note typed before Cancel is not shown as if it went along");

  assert.deepEqual([await picked("Which name?"), (await phone.cards.read("Which name?")).canSubmit], [[], false], "nothing recommended, nothing picked");
  await phone.cards.pick("Which name?", "Write your own answer");
  assert.deepEqual(await field("Which name?"), [{ name: "Your answer", words: "", typing: false, inSight: true }]);
  const empty = await phone.cards.read("Which name?");
  assert.deepEqual([empty.canSubmit, empty.why], [false, "Type your answer to send it."]);
  await phone.cards.write("Which name?", "Your answer", "the third one");
  await phone.cards.submit("Which name?");
  await eventually(async () => assert.deepEqual(await answerOf(hub, "name"), { selectedOptionId: "__custom__", customAnswer: "the third one" }));
}));

test("CARD-7: an answer that was not accepted opens its card again with the reason and all she typed; a refusal of another answer changes nothing", () => {
  const question = asks("name", 3, "Which name?");
  return inChat({ cards: [question] }, async ({ phone, hub, gate }) => {
    /** Her computer closes the card and asks again, naming the answer it did not accept. */
    const refuse = (refusal) => hub.ops([
      { opId: hub.nextOpId(), kind: "card.settle", conversationId: "cards", cardId: "name", outcome: { result: "refused" } },
      { opId: hub.nextOpId(), kind: "card.raise", conversationId: "cards", cardId: "name", cardKind: "choice", messageId: question.id, participantId: DREW.id,
        card: { choice: { ...question.metadata.pendingChoice, refusals: [refusal] }, sourceMessageId: question.id } }
    ]);
    const given = async () => {
      const { says, answers } = await phone.cards.read("the third one");
      assert.deepEqual(answers, [], "nothing to press again");
      assert.doesNotMatch(says, /not found|not accepted|Not taken/, "the old reason goes with the new answer");
    };
    const openAgain = (why) => eventually(async () => {
      const card = await phone.cards.read("Which name?");
      assert.equal(card.why, why);
      assert.deepEqual([card.answers.find((one) => one.picked)?.label, card.fields[0]?.words, card.canSubmit], ["Write your own answer", "the third one", true]);
    });
    const answer = async () => {
      await phone.cards.submit("Which name?");
      await eventually(given);
    };
    /** Answers, and her computer refuses once the phone has read that the server took the answer. */
    const answerAndBeRefused = async (times, reason) => {
      await answer();
      const { opId } = await eventually(async () => {
        const answers = await hub.phoneOps("card.answer");
        assert.equal(answers.length, times, "each answer is one of its own");
        return answers.at(-1);
      });
      await eventually(async () => assert.ok(!(await phone.cards.read("the third one")).faded, "the phone has not read that the answer was taken"));
      await refuse({ operationId: opId, ...(reason ? { reason } : {}) });
    };

    await phone.cards.pick("Which name?", "Write your own answer");
    await phone.cards.write("Which name?", "Your answer", "the third one");
    const takesAgain = gate.turnDown(writes("card.answer"), "Not now.");
    await phone.cards.submit("Which name?");
    await openAgain("Not taken by your server: Not now. You can answer again.");
    assert.deepEqual((await phone.sendLog.read()).tries.map(({ why }) => why), ["Your server did not take it: Not now."]);
    takesAgain();

    await answerAndBeRefused(1, "Selected option was not found.");
    await openAgain("Selected option was not found.");
    await answerAndBeRefused(2);
    await openAgain("This answer was not accepted. You can answer again.");

    // Kept by the phone to be tried again: still on its way, with no request under way.
    gate.drop(writes());
    await answer();
    await refuse({ operationId: "from-another-device", reason: "Too late." });
    await wordsArrive({ phone, hub }, "one");
    await given();
  });
});

test("CARD-8: a question asked in a thread waits above the composer in the chat and in the thread, and so does one whose message has not come yet", () => {
  const inside = asks("inside", 5, "Which colour?");
  Object.assign(inside.metadata, { threadId: "root", parentMessageId: "root", chatThreadRootId: "root" });
  return inChat({
    messages: [{ id: "root", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "The plan is ready.", status: "done", createdAt: minutesAgo(9) }], cards: [inside]
  }, async ({ phone, hub }) => {
    await raise(hub, asks("early", 4, "Which size?"));
    const bothWait = () => eventually(async () => assert.deepEqual([(await phone.cards.waiting()).map(({ title }) => title), await phone.cards.inChat()], [["Which colour?", "Which size?"], []]));
    await bothWait();
    await phone.chat.openReplies("The plan is ready.");
    await bothWait();
  });
});

test("CARD-8: all that waits for her stands above the composer in the order it was asked, in a thread too, and leaves her typing alone", () => inChat({
  messages: [{ id: "root", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "The plan is ready.", status: "done", createdAt: minutesAgo(9) }],
  cards: [asks("first", 8, "Ship it?"), cliAsks("second", DREW, "Use Bash: npm test", { toolName: "Bash", toolInput: { command: "npm test" } }), asks("third", 6, "Which name?")]
}, async ({ phone, hub, gate, page }) => {
  const inOrder = async () => {
    const waiting = await phone.cards.waiting();
    assert.deepEqual(["Ship it?", "npm test", "Which name?"].map((words) => waiting.findIndex(({ says }) => says.includes(words))), [0, 1, 2]);
    assert.deepEqual(await phone.cards.inChat(), [], "asked once, not in the text as well");
  };
  await eventually(inOrder);
  await phone.chat.openMessage("The plan is ready.");
  await phone.shows("inside a chat");
  await eventually(inOrder);

  const letThrough = gate.hold(everything);
  await phone.cards.pick("Ship it?", "Yes");
  await phone.cards.submit("Ship it?");
  await eventually(async () => {
    const card = await phone.cards.read("Your answer: Yes");
    assert.deepEqual([card.answers, card.faded], [[], true], "on its way, nothing to press");
  });
  letThrough();
  await phone.chat.back();
  await phone.cards.pick("Which name?", "No");
  await phone.cards.write("Which name?", NOTE, "half a");
  await wordsArrive({ phone, hub }, "one");
  await wordsArrive({ phone, hub }, "two");
  await page.typeOn(" thought");
  assert.equal((await phone.cards.read("Which name?")).fields[0].words, "half a thought");
}));
