/** What stands in a chat besides its messages, on the phone: an Accord, documents, references to other chats, notes, the members. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { asked, eventually, member, minutesAgo, withPhone, writes } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");
const { documentText } = require("../dist/main/shared/documentText.js");

const TAYLOR = member("taylor");
const DREW = member("drew");
const mine = (id, content, ago, extra) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(ago), ...extra });
const reply = (id, who, content, ago, metadata) => ({ id, role: "participant", participantId: who.id, participantLabel: `@${who.handle}`, content, status: "done", createdAt: minutesAgo(ago), metadata });
/** What the app itself writes when a document changes. */
const note = (id, content, ago, metadata) => ({ id, role: "system", content, status: "done", createdAt: minutesAgo(ago), metadata: { appMessageSource: "app_artifact_note", artifactEventId: `event-${id}`, ...metadata } });
/** The time under a message, as the phone writes it. */
const clock = ({ createdAt }) => new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(createdAt));
const allWords = async (phone) => (await phone.chat.messages()).map(({ words }) => words);

/** The message that starts an Accord, as the computer words it for its facilitator. */
const launch = (subject, members, called = "members") => `@taylor /accord\n\nSubject:\n${subject}\n\nSelected accord ${called}: ${members}.\n` +
  `Run the accord skill for exactly those selected ${called} and this subject. Use app_chat_request_participants for those ${called} only. ` +
  `The app has enabled request-${called} permission for you in this chat; the user can revoke it from your ${called === "members" ? "member" : "participant"} controls.`;
const SHAPE = "[Launch shape](#artifact:art-1)";

test("DET-1: an Accord starts as a card, shows how far it is above the composer, and closes into a line of the chat that goes on with it", () => {
  const newer = mine("u-new", launch("Pick the launch shape.\nKeep it to one short round, as in [the notes](#artifact:notes-1).", "drew, gera"), 60);
  const older = mine("u-old", launch("Old wording", "drew", "participants"), 59);
  // Of the newest Accord unless said otherwise.
  const step = (id, content, ago, launchId = "u-old") => note(id, content, ago, launchId ? { accordLaunchMessageId: launchId } : {});
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-accord", { title: "Accord", participants: [TAYLOR, DREW], messages: [newer, older, mine("u-plain", "@taylor /accord please look at this", 58), reply("m-1", TAYLOR, "Starting.", 57)] });
  } }, async ({ phone, hub, gate, page }) => {
    await phone.openChat("Accord");
    const starts = [
      { subject: "Pick the launch shape.", on: "Keep it to one short round, as in the notes.", ledBy: "@taylor", with: ["@drew", "@gera"], time: clock(newer) },
      { subject: "Old wording", on: "", ledBy: "@taylor", with: ["@drew"], time: clock(older) }
    ];
    await phone.chat.says("Starting.");
    assert.deepEqual(await phone.accord.starts(), starts, "one from when members were called participants is a card too");
    const [first, , plain] = await phone.chat.messages();
    assert.deepEqual([first.from, plain.from, plain.words], ["app", "me", "@taylor /accord please look at this"], "a message that only names the command is a message");
    assert.doesNotMatch(await phone.words(), /Selected accord|app_chat_request_participants/, "nothing of what the facilitator is told to do");
    await hub.addMessages("conv-accord", [reply("m-2", TAYLOR, "Asked @drew.", 56, { threadId: "u-new", parentMessageId: "u-new", chatThreadRootId: "u-new" })]);
    await eventually(async () => assert.match((await phone.chat.message("Pick the launch shape.")).replies, /1 reply/));
    assert.deepEqual(await phone.accord.starts(), starts);
    await phone.chat.openChip("Pick the launch shape.", "the notes");
    await phone.shows("paper");
    await phone.back();
    await page.tap((see) => see.one("h2", see.message("Old wording")));
    await phone.shows("inside a chat");
    await phone.back();

    await hub.addMessages("conv-accord", [
      step("n-1", `@taylor created draft collection ${SHAPE} · Drafts 0/3`, 50), step("n-2", `@taylor submitted a draft to ${SHAPE} · Submitted`, 49),
      step("n-other", "@taylor created artifact [Notes](#artifact:art-9) · v1", 48, null),
      // Of an Accord whose start is not on this page of the chat.
      step("n-away", "@taylor created draft collection [Elsewhere](#artifact:art-7) · Drafts 0/2", 48, "u-not-loaded")
    ]);
    await eventually(async () => assert.match((await phone.accord.pinned()).says, /^Launch shape .*Draft, 1 of 2 proposals/));
    const stages = async () => (await phone.accord.stages()).map(({ label, state }) => [label, state]);
    assert.deepEqual(await stages(), [["Proposals", "active"], ["Publish", "todo"], ["Signatures", "todo"], ["Accord reached", "todo"]]);
    assert.deepEqual((await phone.accord.stages())[0].who, [["@taylor", true], ["@drew", false]], "who has drafted and who has not");
    assert.doesNotMatch((await phone.chat.message("Old wording")).words, /Drafts|Publish/, "its steps stand above the composer, not on its start too");
    const onlyTheOther = () => eventually(async () =>
      assert.deepEqual((await phone.documents.notes()).map(({ about }) => about.split(" ")[0]), ["Notes"], "an Accord's steps are on its card, not in the chat; a document of no Accord is told of there"));
    await onlyTheOther();

    await hub.addMessages("conv-accord", [
      // From a device that does not say which Accord it is of yet: it is told by the document.
      step("n-3", `@drew submitted a draft to ${SHAPE} · Submitted`, 47, null), step("n-4", `@gera submitted a draft to ${SHAPE} · Submitted`, 46),
      step("n-5", `@taylor published ${SHAPE} · v1 — One short round, then ship.`, 45), step("n-6", `@taylor signed ${SHAPE} v1 (1/3 signed)`, 44)
    ]);
    await eventually(async () => assert.match((await phone.accord.pinned()).says, /v1, 1\/3 signed .*One short round, then ship\. Open paper$/));
    assert.deepEqual(await stages(), [["Proposals", "done"], ["v1 published", "done"], ["Signatures", "active"], ["Accord reached", "todo"]]);
    await onlyTheOther();
    await phone.accord.fold();
    await eventually(async () => assert.equal((await phone.accord.pinned()).says, "Launch shape v1, 1/3 signed", "folded, one line"));

    // Her own copy of the line, and then the server's in its place.
    const serverTakesIt = gate.hold(writes());
    await phone.accord.close();
    const line = (expected) => eventually(async () => {
      assert.equal(await phone.accord.pinned(), undefined);
      assert.deepEqual(await phone.accord.lines(), [{ title: "Launch shape", outcome: "v1, 1/3 signed", open: false, last: true, ...expected }]);
    });
    await line();
    await phone.accord.toggleLine("Launch shape");
    await line({ open: true });
    serverTakesIt();
    const written = await eventually(async () => {
      const found = (await hub.storage.getConversation("conv-accord")).messages.find(({ metadata }) => metadata?.appMessageSource === "app_accord_closed");
      assert.ok(found, "the line is not on the server yet");
      return found;
    });
    assert.deepEqual([written.role, written.content, written.metadata.accordClosed], ["system", "Accord folded: Launch shape", { launchMessageId: "u-old", title: "Launch shape" }], "closed on every device");
    await hub.quiet();
    await line({ open: true });
    assert.equal((await phone.accord.stages()).length, 4);
    await phone.accord.toggleLine("Launch shape");
    await line();
    await hub.addMessages("conv-accord", [step("n-7", `@drew signed ${SHAPE} v1 (2/3 signed)`, 43)]);
    await line({ outcome: "v1, 2/3 signed" });
    await phone.openChat("Accord");
    await line({ outcome: "v1, 2/3 signed" });
    await onlyTheOther();
  });
});

test("DET-1, closed on the computer: the Accord leaves the phone's composer too and its line is in the chat", () => withPhone({ async seed(hub) {
  await hub.createChat("conv-accord", { title: "Accord", participants: [TAYLOR, DREW], messages: [mine("u-2", launch("Second round", "drew"), 50),
    note("n-1", "@taylor created draft collection [Second round](#artifact:art-2) · Drafts 0/2", 49, { accordLaunchMessageId: "u-2" }),
    note("n-2", "@taylor published [Second round](#artifact:art-2) · v1 — Short.", 48, { accordLaunchMessageId: "u-2" })] });
} }, async ({ phone, hub }) => {
  await phone.openChat("Accord");
  await eventually(async () => assert.match((await phone.accord.pinned()).says, /^Second round/));
  await hub.writeMessage("conv-accord", { id: "line-desk", role: "system", content: "Accord folded: Second round", status: "done", createdAt: minutesAgo(0),
    metadata: { appMessageSource: "app_accord_closed", accordClosed: { launchMessageId: "u-2", title: "Second round" } } });
  const aLineNow = () => eventually(async () => {
    assert.equal(await phone.accord.pinned(), undefined);
    assert.deepEqual((await phone.accord.lines()).map(({ title, last }) => [title, last]), [["Second round", true]]);
  });
  await aLineNow();
  await phone.relaunch();
  await phone.openChat("Accord");
  await aLineNow();
}));

test("DET-2, notes: what happened to a document is told by who, what, the version and the time, never by markup", () => {
  const PLAN = "[Память участников — план v1](#artifact:art-1)";
  const revised = note("n-revised", `@taylor revised ${PLAN} · v4 — Правило выбора: знания проекта — в репозиторий`, 32);
  const signed = note("n-signed", `User signed ${PLAN} v4 (fully approved)`, 31);
  const unknown = note("n-unknown", "@taylor did something new to [Plan](#artifact:art-1)", 30);
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-notes", { title: "Notes", participants: [TAYLOR], messages: [reply("m-1", TAYLOR, "Updated the plan.", 33), revised, signed, unknown] });
  } }, async ({ phone, hub }) => {
    await phone.openChat("Notes");
    const told = [
      { did: "@taylor revised", version: "v4", about: `Память участников — план v1 · ${clock(revised)}`, note: "Правило выбора: знания проекта — в репозиторий" },
      { did: "You signed v4, fully approved", about: `Память участников — план v1 · ${clock(signed)}`, note: "" }
    ];
    await phone.chat.says("did something new");
    assert.deepEqual(await phone.documents.notes(), told);
    assert.equal((await phone.chat.message("did something new")).words, "@taylor did something new to Память участников — план v1", "one this app cannot read yet is told in its own words, the paper by the name it has now");
    assert.doesNotMatch(await phone.words(), /#artifact:/);
    await hub.addMessages("conv-notes", [reply("m-2", TAYLOR, "One more thing.", 29)]);
    await hub.updateMessages("conv-notes", [{ ...unknown, content: "@taylor archived artifact [Plan](#artifact:art-1)" }]);
    await phone.chat.says("One more thing.");
    await eventually(async () => assert.deepEqual(await phone.documents.notes(), [...told, { did: "@taylor archived", about: `Plan · ${clock(unknown)}`, note: "" }], "written anew by the computer, it is told anew"));
  });
});

test("DET-2: a document opens from its link and from its note at its current version, with its subject and who signs it, and follows what happens to it", () => withPhone({ async seed(hub) {
  await hub.createChat("conv-doc", { title: "Docs", participants: [TAYLOR] });
} }, async ({ phone, hub }) => {
  const act = async (kind, actor, request) => {
    const { results } = await hub.ops([{ opId: hub.nextOpId(), kind, conversationId: "conv-doc", actor, request: { conversationId: "conv-doc", ...request } }]);
    return results[0].artifact.result.value;
  };
  const sign = (artifactId, { versionEventId, contentHash }) => act("artifact.sign", "taylor", { artifactId, versionEventId, contentHash });
  const plan = await act("artifact.create", "user", { name: "Plan", content: "# Plan v1", requiredSigners: ["taylor"], subject: "Review PR #41\n\nat abc123" });
  const artifactId = plan.summary.id;
  await sign(artifactId, plan.version);
  await act("artifact.revise", "user", { artifactId, baseVersion: 1, content: "# Plan v2\n\nStep **one**" });
  await act("artifact.rationale", "user", { artifactId, rationale: "Because of the **logs**." });
  const unsigned = (await act("artifact.create", "user", { name: "Notes", content: "Nobody signs this", subject: " notes " })).summary.id;
  await act("artifact.rationale", "user", { artifactId: unsigned, rationale: "From the call." });
  const pointing = (await act("artifact.create", "user", { name: "Second round", content: "# The plan, whole", subject: `The plan\nContext: version 2 of [the plan](#artifact:${artifactId})` })).summary.id;
  await hub.addMessages("conv-doc", [
    reply("m-link", TAYLOR, `See [the plan](#artifact:${artifactId}) and #artifact:gone-doc.`, 5),
    note("m-note", `User revised [Plan](#artifact:${artifactId}) · v2`, 4),
    reply("m-plain", TAYLOR, `Also [Notes](#artifact:${unsigned})`, 3), reply("m-pointing", TAYLOR, `Then [Second round](#artifact:${pointing})`, 2)
  ]);
  const now = { title: "Plan", state: "v2 · Published", subject: "Review PR #41 at abc123", stage: "Signed 0/1", signers: ["@taylor"], words: "Plan v2 Step one", details: "Because of the logs." };
  const reads = (expected, why) => eventually(async () => assert.deepEqual(await phone.documents.read(), expected, why));

  await phone.openChat("Docs");
  await phone.chat.says("Then Second round");
  await phone.chat.openChip("See Plan", "Plan");
  await phone.shows("paper");
  await reads(now, "the current version, not the signed one before it");
  assert.equal(await phone.documents.detailsNotSigned(), true, "what is signed is the document, not what goes with it");
  await phone.back();
  assert.equal(await phone.chat.title(), "Docs");
  await phone.documents.open("You revised v2");
  await reads(now);
  await sign(artifactId, (await hub.call("GET", `/v3/artifact?artifactId=${artifactId}`)).artifact.revisions[1]);
  await hub.addMessages("conv-doc", [note("m-signed", `@taylor signed [Plan](#artifact:${artifactId}) v2 (fully approved)`, 1)]);
  const approved = { ...now, state: "v2 · Signed", stage: "Signed 1/1" };
  await reads(approved, "signed while it is open");
  await act("artifact.rationale", "user", { artifactId, rationale: "Checked again." });
  await reads({ ...approved, details: "Checked again." }, "no note is written of this, the open document follows it all the same");
  for (const [requiredSigners, stage] of [[["taylor", "user"], "Signed 1/2"], [["taylor"], "Signed 1/1"]]) {
    await act("artifact.access", "user", { artifactId, requiredSigners });
    await eventually(async () => assert.equal((await phone.documents.read()).stage, stage), "nor of who has to sign it");
  }
  const { file } = await act("artifact.file.add", "user", { artifactId, file: { id: "f-1", filename: "logs.pdf", mimeType: "application/pdf", sizeBytes: 9, storageKey: "attachments/f-1.pdf", createdAt: minutesAgo(1) } });
  await eventually(async () => assert.match(await phone.words(), /logs\.pdf/), "nor of a file put into it");
  await act("artifact.file.remove", "user", { artifactId, fileId: file.id });
  await eventually(async () => assert.doesNotMatch(await phone.words(), /logs\.pdf/));
  await phone.back();

  await phone.chat.openChip("See Plan", "Paper");
  await eventually(async () => {
    const { words, details } = await phone.documents.read();
    assert.deepEqual([words, details], ["This paper is no longer on your server.", ""]);
  });
  await phone.back();
  await phone.documents.open("Also Notes");
  await eventually(async () => {
    const { subject, stage, signers, words, details } = await phone.documents.read();
    assert.deepEqual([subject, stage, signers, words, details], ["", "", [], "Nobody signs this", "From the call."], "no signers to name, and a subject that only repeats the title is not said twice");
  });
  assert.equal(await phone.documents.detailsNotSigned(), false);
  await phone.back();
  await phone.documents.open("Then Second round");
  await eventually(async () => assert.equal((await phone.documents.read()).subject, "The plan Context: version 2 of Plan", "by the name it has now"));
  await phone.documents.followSubject("Plan");
  await eventually(async () => assert.deepEqual([(await phone.documents.read()).title, (await phone.documents.read()).words], ["Plan", "Plan v2 Step one"]));
  await phone.notifications.tap({ chat: "conv-doc" });
  await phone.goToChats();
  await phone.openChat("Docs");
  assert.equal(await phone.screen(), "chat", "left with the chat, it does not come back with it");
}));

test("DET-7: text approved on the computer is one line here, opens as she left it, and by itself when a member asks to change it", () => withPhone({ async seed(hub) {
  await hub.createChat("conv-lock", { title: "Locked", participants: [TAYLOR] });
} }, async ({ phone, hub, page }) => {
  const act = async (kind, actor, request) => {
    const { results } = await hub.ops([{ opId: hub.nextOpId(), kind, conversationId: "conv-lock", actor, request: { conversationId: "conv-lock", ...request } }]);
    return results[0].artifact.result.value;
  };
  const content = "# Plan\n\nFirst step.\n\nSecond step.\n\n## Later\n\nOne thing. Another thing.\n\nThe end.";
  const { text } = documentText(content);
  const { summary: { id: artifactId }, version: { versionEventId } } = await act("artifact.create", "taylor", { name: "Plan", content });
  const lock = (from, to) => act("artifact.lock", "user", { artifactId, versionEventId, from: text.indexOf(from), to: text.indexOf(to) + to.length });
  const { locks: [{ id: lockId }] } = await lock("Plan", "Second step.");
  await lock("Another", "thing.\n");
  await hub.addMessages("conv-lock", [reply("m-plan", TAYLOR, `See [the plan](#artifact:${artifactId})`, 2)]);
  const seen = () => page.run((see) => {
    const buttons = see.all("button[aria-expanded]", see.front());
    return { lines: buttons.filter((node) => node.ariaExpanded === "false").map((node) => see.words(node)), folds: buttons.filter((node) => node.ariaLabel === "Collapse").length,
      locks: see.all("[role=img]", see.front()).filter((node) => see.name(node) === "Approved and locked").length, first: see.words(see.front()).includes("First step."), rest: see.words(see.front()).includes("Another thing.") };
  });
  const stands = (expected, why) => eventually(async () => assert.deepEqual(await seen(), expected, why));
  const [folded, open] = [{ lines: ["Plan 2 paragraphs"], folds: 0, locks: 2, first: false, rest: true }, { lines: [], folds: 1, locks: 2, first: true, rest: true }];

  const openPlan = async () => {
    await phone.openChat("Locked");
    await phone.documents.open("See the plan");
  };
  await openPlan();
  await stands(folded, "a part of a paragraph only has its lock");
  await page.tap((see) => see.control("Plan 2 paragraphs"));
  await stands(open);
  await phone.relaunch();
  await openPlan();
  await stands(open, "as she left it");
  await page.tap((see) => see.control("Collapse"));
  await stands(folded);
  await act("artifact.ask", "taylor", { artifactId, lockId, piece: { oldText: "First step.", newText: "The very first step." } });
  // It is asked in the next Draft, beside the version she reads.
  await page.tap((see) => see.control("Open draft", see.layer()));
  await stands({ ...open, folds: 0 }, "what waits for her is not folded away: it stands in the place of its text, in the same frame");
  await act("artifact.ask", "taylor", { artifactId, lockId, withdraw: true });
  await stands(open);
}));

test("DET-3: a reference to a chat is that chat's title now, wherever it stands in a message, and opens the chat", () => {
  const [CLAUDE, CODEX] = [member("claude", { roleConfigId: "main-session" }), member("codex", { kind: "codex-cli", roleConfigId: "main-session" })];
  const ledBy = (who) => ({ mainSessionParticipantId: who.id, chatView: "sessions" });
  const EARLIER = "Уже есть: [Пуши](#chat:conv-push)";
  const ASKS = "Готово.\n\nUser choice:\nT: Где продолжить\nQ: В каком чате продолжить?\nO1: [Документы](#chat:conv-docs)\nO2: Здесь\nR: O1";
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-push", { title: "Починить пуш-уведомления", participants: [CODEX], metadata: ledBy(CODEX), messages: [reply("p-1", CODEX, "Смотрю сертификаты.", 20)] });
    await hub.createChat("conv-docs", { title: "Документы", participants: [CODEX], metadata: ledBy(CODEX) });
    await hub.createChat("conv-ask", { title: "Спросить", participants: [CLAUDE], metadata: ledBy(CLAUDE), messages: [
      reply("a-1", CLAUDE, "Это уже делают в чате **[Пуши](#chat:conv-push)** (*[пуши](#chat:conv-push)*), а не в [удалённом](#chat:conv-gone) и не в #chat:matrix.org. Пишется так: `[x](#chat:conv-push)`.", 19),
      mine("u-1", "Посмотри [Пуши](#chat:conv-push)", 18),
      // Said before its final text, which only asks a question.
      reply("a-2", CLAUDE, ASKS, 17, { workedMs: 9_000, processingTranscript: { content: `${EARLIER}\n\n${ASKS}`, capturedAt: minutesAgo(17) },
        activityEvents: [{ id: "s-1", sequence: 1, kind: "command", label: "Running npm test", detail: "npm test", createdAt: minutesAgo(17), afterContentLength: EARLIER.length }] }),
      { id: "s-1", role: "script", participantLabel: "Watcher", content: "Нашёл: [пуши](#chat:conv-push).", status: "done", createdAt: minutesAgo(16), metadata: { scriptName: "Watcher", threadId: "s-1", deliveryTargets: [CLAUDE.id] } }
    ] });
  } }, async ({ phone, hub, page }) => {
    await phone.openChat("Спросить");
    await phone.chat.says("Нашёл");
    await phone.scheduled.toggle("Нашёл");
    const PLACES = [["Это уже делают", 2], ["Посмотри", 1], ["Уже есть", 1], ["Нашёл", 1]];
    const named = (title) => eventually(async () => {
      for (const [words, count] of PLACES) assert.deepEqual((await phone.replies.chips(words)).map(({ says }) => says), Array(count).fill(title), words);
    });
    const text = (title) => `Это уже делают в чате ${title} (${title}), а не в удалённом и не в #chat:matrix.org. Пишется так: [x](#chat:conv-push).`;
    await named("Починить пуш-уведомления");
    assert.equal((await phone.chat.message("Это уже делают")).words, text("Починить пуш-уведомления"), "a chat that is not hers is its words alone, and code stays as written");

    const renamed = "Пуши на iPhone приходят с задержкой: причина, исправление и проверка на телефоне";
    await hub.changeChat("conv-push", [{ type: "conversation.updated", title: renamed }]);
    await named(renamed);
    assert.equal(await phone.chat.fits(), true, "a long title does not make the chat scroll sideways");
    assert.equal(await page.run((see) => { getSelection().selectAllChildren(see.message("Посмотри")); return getSelection().toString().split("\n")[0]; }), `Посмотри ${renamed}`, "copied, the text has the title too");
    await phone.chat.openChip("Посмотри", renamed);
    await eventually(async () => assert.equal(await phone.chat.title(), renamed));
    await phone.chat.says("Смотрю сертификаты.");
    await phone.titleMenu.toggle();
    await eventually(async () => assert.ok(await phone.titleMenu.read()));
    // A tap in the chat would only close the menu.
    await phone.notifications.tap({ chat: "conv-docs" });
    await eventually(async () => assert.equal(await phone.chat.title(), "Документы"));
    assert.equal(await phone.titleMenu.read(), undefined, "the menu of the chat she left is gone with it");
  });
});

test("DET-4: a note that a member finished answering leads to its reply and is taken away for every device", () => {
  // Its id is made of the reply's, as the computer makes it: that is how the server tells which notes were taken away.
  const finished = (replyId, content, ago) => ({ id: `turn-finished-${replyId}`, role: "system", content, status: "done", createdAt: minutesAgo(ago),
    metadata: { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: replyId, participantId: TAYLOR.id, participantLabel: "@taylor" } } });
  const DONE = "Done: the Save button is no longer cut off.";
  // As many as put the reply out of sight.
  const posts = Array.from({ length: 14 }, (_, index) => reply(`post-${index}`, TAYLOR, `Progress ${index + 1}: still working on the button, checking another width and another theme.`, 50 - index, { appMessageSource: "app_chat_send_message" }));
  const first = finished("reply", DONE, 30);
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-finished", { title: "Button", participants: [TAYLOR], messages: [mine("ask", "@taylor fix the cut-off button", 55), reply("reply", TAYLOR, `${DONE}\n\nDetails follow.`, 54), ...posts,
      reply("reply-2", TAYLOR, "Also done: the dark theme.", 32), mine("ok", "ok", 31), first] });
  } }, async ({ phone, hub }) => {
    const notes = async () => (await allWords(phone)).filter((words) => words.includes("finished answering"));
    await phone.openChat("Button");
    await eventually(async () => assert.equal((await allWords(phone)).at(-1), `@taylor finished answering ${clock(first)} ${DONE}`, "the last thing in the chat"));
    assert.equal(await phone.chat.inSight("Details follow."), false);
    await phone.notes.open("finished answering");
    await eventually(async () => assert.deepEqual([await phone.chat.inSight("Details follow."), await phone.chat.pointedAt("Details follow.")], [true, true]));
    await phone.notes.takeAway("finished answering");
    await eventually(async () => assert.deepEqual(await notes(), []));
    await eventually(async () => assert.ok(!(await hub.storage.getConversation("conv-finished")).messages.some(({ id }) => id === first.id), "still on the server"));
    assert.deepEqual(asked(hub, "message.remove").map(({ messageId }) => messageId), [first.id]);

    await hub.addMessages("conv-finished", [finished("reply-2", "Also done: the dark theme.", 1)]);
    await eventually(async () => assert.equal((await notes()).length, 1));
    await hub.ops([{ opId: hub.nextOpId(), kind: "message.remove", conversationId: "conv-finished", messageId: "turn-finished-reply-2" }]);
    await eventually(async () => assert.deepEqual(await notes(), [], "taken away on the computer, it leaves the phone"));
  });
});

test("DET-5: the members of a chat are counted in its header and listed with their roles, what each runs on and where", () => {
  const office = createDeviceIdentity(minutesAgo(0));
  return withPhone({
    hub: { rosterDevices: [{ deviceId: office.originId, publicKeyDerBase64: office.publicKeyDerBase64, role: "machine", name: "Office Mac", machineId: "machine-1" }] },
    async seed(hub) {
      await hub.publishCatalog({ roles: { "software-engineer": "Software Engineer", reviewer: "Reviewer" } });
      await hub.createChat("conv-team", { title: "Team", participants: [member("drew", { kind: "codex-cli" }), member("taylor", { roleConfigId: "reviewer", homeMachineId: "machine-1" }), member("gera")] });
      await hub.createChat("conv-solo", { title: "Solo", participants: [DREW] });
    }
  }, async ({ phone }) => {
    const TEAM = [["@drew", "Software Engineer, Codex", "This computer"], ["@taylor", "Reviewer, Claude Code", "Office Mac"], ["@gera", "Software Engineer, Claude Code", "This computer"]];
    await phone.openChat("Team");
    assert.equal(await phone.members.button(), "Members, 3");
    for (const open of [phone.members.open, phone.titleMenu.toggle]) {
      await open();
      await eventually(async () => assert.deepEqual((await phone.members.list()).map(({ name, role, where }) => [name, role, where]), TEAM));
      await phone.members.close();
      await eventually(async () => assert.equal(await phone.members.list(), undefined));
    }
    await phone.openChat("Solo");
    assert.equal(await phone.members.button(), "Members, 1");
  });
});

test("DET-6: a member that waits for another says for whom, and its Stop ends every task it waits in", () => {
  const [LEAD, WORKER, HELPER] = [member("lead"), member("worker"), member("helper")];
  const task = (id, from, to, content, ago, status, { replyMessageId, sourceMessageId = "u1", ...batch } = {}) => reply(id, from, `@${to.handle} ${content}`, ago, { sourceMessageId, participantRequest: {
    id: `${id}-batch`, requesterParticipantId: from.id, requesterHandle: from.handle, source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: minutesAgo(ago), updatedAt: minutesAgo(ago),
    items: [{ targetParticipantId: to.id, targetHandle: to.handle, prompt: content, status, createdAt: minutesAgo(ago), updatedAt: minutesAgo(ago), ...(replyMessageId ? { replyMessageId } : {}), ...(status === "interrupted" ? { error: "Stopped by User." } : {}) }], ...batch
  } });
  const waits = (id, content, ago, taskId, own) => reply(id, WORKER, content, ago, { sourceMessageId: taskId, requestAnswer: { requestMessageId: taskId, state: "interim", waitingOn: [own] } });
  const colour = (status, batch) => task("task", LEAD, WORKER, "Pick a colour.", 5, status, { replyMessageId: "interim", ...batch });
  const size = (status, batch) => task("task-2", LEAD, WORKER, "Pick a size.", 3, status, { replyMessageId: "interim-2", ...batch });
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-wait", { title: "Waiting", participants: [LEAD, WORKER, HELPER], messages: [
      mine("u1", "@lead pick a colour", 6), colour("running"), waits("interim", "I asked @helper; I go on once it answers.", 4.5, "task", "own"),
      task("own", WORKER, HELPER, "Which shade?", 4.4, "running", { sourceMessageId: "task", servesRequestId: "task" }),
      { ...reply("helper-run", HELPER, "Looking", 4, { sourceMessageId: "own", runId: "run-helper" }), status: "pending" },
      size("running"), waits("interim-2", "I asked @lead.", 2.5, "task-2", "own-2"), task("own-2", WORKER, LEAD, "Which size?", 2.4, "running", { sourceMessageId: "task-2", servesRequestId: "task-2" })
    ] });
  } }, async ({ phone, hub }) => {
    const worker = async () => {
      const { status, canStop } = (await phone.members.list()).find(({ name }) => name === "@worker");
      return [status, canStop];
    };
    await phone.openChat("Waiting");
    await phone.members.open();
    await eventually(async () => assert.deepEqual(await worker(), ["Waiting for @helper", true], "of the task it was given first"));
    await phone.members.stop("@worker");
    await eventually(async () => assert.deepEqual(await worker(), ["Stopping…", false]));
    const taken = async () => (await hub.phoneOps("request.stop")).map(({ conversationId, effect }) => [conversationId, effect.requestMessageId, effect.participantId]);
    await eventually(async () => assert.deepEqual(await taken(), [["conv-wait", "task", WORKER.id], ["conv-wait", "task-2", WORKER.id]], "the server has taken both"));
    await hub.updateMessages("conv-wait", [colour("interrupted", { status: "completed" }), size("interrupted", { status: "completed" })]);
    await eventually(async () => assert.deepEqual(await worker(), ["", false], "the tasks are over"));
  });
});
