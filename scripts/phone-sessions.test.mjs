/** A chat led by a main session: its timeline holds her and the main session, the work it gave to others has sessions of its own. Members are named by their task. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MAIN, accordOf, askedAndAnswered, asks, ledByMain, mine, note, reply, step, task } from "./phone-sessions-chat.mjs";
import { asked, eventually, member, minutesAgo, stays, withPhone } from "./phone-suite.mjs";

const DREW = member("drew");
const TAYLOR = member("taylor", { kind: "codex-cli" });
const SAM = member("sam", { kind: "gemini-cli" });
/** Made for one task and removed once it was done. */
const OLGA = member("olga");
const BUTTON = "Restyle the login button";
const LOGS = "Check the server logs for every failed…";

const SPLIT = "I split this: @drew restyles it, @taylor tests it and @sam reads the logs. Ask @main or @nobody. See `@drew`, `ask @taylor now`, `npm i @types/node` and `@main`; mail me@drew.dev, @drew/pkg or @olga.";

const loginPage = (hub) => hub.createChat("login", ledByMain("Login page", [DREW, TAYLOR, SAM], [
  mine("u0", 50, "Look at the old report"),
  reply("r0", 49.5, MAIN, "I asked a member to read it.", { sourceMessageId: "u0", workedMs: 20_000 }),
  asks("req-old", 49, MAIN, [task(OLGA, "Summarise the old report", "answered", 49, { replyMessageId: "olga-reply", doneAt: 48 })], { from: "u0", delegation: { start: "clean" } }),
  reply("olga-reply", 48, OLGA, "The old report is about logins.", { sourceMessageId: "req-old" }),
  mine("u1", 30, "@main Fix the login page"),
  reply("r1", 29.5, MAIN, SPLIT, { sourceMessageId: "u1", workedMs: 54_000 }),
  asks("req", 28, MAIN, [
    task(DREW, `${BUTTON}\nUse the new tokens.`, "running", 28),
    // Titled by the main session; the others go by their task's first sentence.
    task(TAYLOR, "Run the login tests", "answered", 28, { replyMessageId: "taylor-reply", doneAt: 5, title: "Login tests" }),
    task(SAM, "Check the server logs for every failed login since Monday and group them by reason. Report the counts.", "running", 28)
  ], { from: "u1", delegation: { start: "clean" } }),
  reply("taylor-reply", 6, TAYLOR, "All 42 login tests pass.\nDetails below.", { sourceMessageId: "req" }),
  note("taylor-note", 5.5, "All 42 login tests pass.", { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "taylor-reply", participantId: TAYLOR.id, participantLabel: "@taylor" } }),
  mine("u2", 4, "Drew, keep the old colour for now", DREW),
  reply("drew-run", 3, DREW, "Looking at the button styles", { runId: "run-drew", sourceMessageId: "req" }, "pending"),
  reply("sam-run", 2.5, SAM, "", { runId: "run-sam", sourceMessageId: "req" }, "pending"),
  reply("launch", 2, MAIN, accordOf("Pick the button colour", ["drew", "taylor"]), { accordLaunchByMainSession: true }),
  note("accord-note", 1.5, "@drew created draft collection [Button colour](#artifact:art-1) · Drafts 0/2", { appMessageSource: "app_artifact_note", artifactEventId: "e-1", accordLaunchMessageId: "launch" }),
  mine("u3", 1.4, "Which city is the capital of Italy?"),
  reply("r3", 1.3, MAIN, "Rome.", { sourceMessageId: "u3", workedMs: 7_000 }),
  note("main-note", 1.2, "Rome.", { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "r3", participantId: MAIN.id, participantLabel: "@main" } })
]));
const onLoginPage = (scenario) => withPhone({ seed: loginPage }, async (suite) => {
  await suite.phone.openChat("Login page");
  await suite.phone.chat.says("Rome.");
  await scenario(suite);
});
const said = async (phone) => (await phone.chat.messages()).map(({ from, words }) => [from, words]);
/** Where a message she wrote went, once the server has it. */
const wentTo = (hub, words) => eventually(() => {
  const { message } = asked(hub, "message.create").find((op) => op.message.content === words);
  return message.metadata.deliveryTargets ?? [];
});

test("SESS-1: the main timeline is her and the main session: the tasks of a turn are folded in its reply, each with its state, result and time", () => onLoginPage(async ({ phone, hub, page }) => {
  const text = `I split this: ${BUTTON} restyles it, Login tests tests it and ${LOGS} reads the logs. Ask main or @nobody. See ${BUTTON}, ask Login tests now, npm i @types/node and @main; mail me@drew.dev, @drew/pkg or Summarise the old report.`;
  const messages = await said(phone);
  assert.deepEqual(messages.map(([from, words]) => [from, words.slice(0, 22)]), [
    ["me", "Look at the old report"], ["member", "I asked a member to re"], ["me", "Fix the login page"], ["member", "I split this: Restyle "],
    ["app", "Pick the button colour"], ["me", "Which city is the capi"], ["member", "Rome."]
  ], "no request, no member's message, no note that a turn is finished or a document changed; the Accord as its card");
  assert.deepEqual(await phone.replies.chips("I split this"), [
    { says: BUTTON, provider: "claude-code" }, { says: "Login tests", provider: "codex-cli" }, { says: LOGS, provider: "gemini-cli" },
    { says: BUTTON, provider: "claude-code" }, { says: "Login tests", provider: "codex-cli" }, { says: "Summarise the old report", provider: "unknown" }
  ], "a member and one that left are named by their task and model, in code too; nobody else's name is touched");
  assert.equal(messages[3][1], text);
  assert.deepEqual(await phone.replies.faces(), {}, "no faces in this view");
  assert.ok((await phone.chat.messages()).every(({ stop }) => stop === undefined), "a member is stopped in its session, not here");

  const quick = await phone.sessions.work("Rome.");
  assert.deepEqual([quick.worked, quick.foldable], ["Worked for 7s", false], "nothing to open");
  const folded = await phone.sessions.work("I split this");
  assert.deepEqual([folded.worked, folded.foldable, folded.open, folded.tasks], ["Worked for 54s", true, false, []]);
  await phone.sessions.unfold("I split this");
  const { summary, tasks } = await eventually(async () => {
    const work = await phone.sessions.work("I split this");
    assert.equal(work.tasks.length, 3);
    return work;
  });
  assert.equal(summary, "Delegated 3 tasks");
  assert.deepEqual(tasks.map(({ title, status, provider, result }) => [title, status, provider, result]), [
    [BUTTON, "running", "claude-code", ""], ["Login tests", "done", "codex-cli", "All 42 login tests pass."], [LOGS, "running", "gemini-cli", ""]
  ]);
  assert.match(tasks[0].time, /^\d+m \d+s$/, "counts up");
  assert.equal(tasks[1].time, "23m 0s", "how long it took");
  await page.tap((see, name) => see.control(`Stop ${name}`, see.message("I split this")), LOGS);
  await eventually(() => assert.deepEqual(asked(hub, "turn.stop").map(({ participantId, messageId }) => [participantId, messageId]), [[SAM.id, "req"]]));

  await hub.rewriteMessage("login", reply("drew-run", 3, DREW, "Restyled the button.", { runId: "run-drew", sourceMessageId: "req" }));
  await eventually(async () => {
    const [button] = (await phone.sessions.work("I split this")).tasks;
    assert.deepEqual([button.status, button.result], ["done", "Restyled the button."], "its reply says it is done, whatever the request says");
  });
}));

test("SESS-1: what the main session only writes to a member is a row of its own kind: to whom, how it begins, and the answer", () => withPhone({
  seed: (hub) => hub.createChat("told", ledByMain("Told", [{ ...DREW, taskTitle: "Login button" }, TAYLOR], [
    mine("u1", 30, "Go"),
    reply("r1", 29.5, MAIN, "Told them both.", { sourceMessageId: "u1", workedMs: 54_000 }),
    asks("given", 29, MAIN, [task(TAYLOR, "Run the login tests", "running", 29, { title: "Login tests" })], { from: "u1" }),
    asks("told", 28, MAIN, [
      task(DREW, "@drew For your information. No reply needed.\nThe colour is settled.", "running", 28),
      task(TAYLOR, "Does dark mode count?", "answered", 28, { replyMessageId: "counts", doneAt: 27 })
    ], { from: "u1" }),
    reply("counts", 27, TAYLOR, "Yes, both themes.\nMore below.", { sourceMessageId: "told" }),
    reply("drew-run", 27, DREW, "Restyling", { runId: "run-drew", sourceMessageId: "told" }, "pending")
  ]))
}, async ({ phone }) => {
  await phone.openChat("Told");
  await phone.chat.says("Told them both.");
  await phone.sessions.unfold("Told them both.");
  await eventually(async () => {
    const { summary, tasks } = await phone.sessions.work("Told them both.");
    assert.equal(summary, "Delegated 1 task, sent 2 messages");
    assert.deepEqual(tasks.map(({ title, status, provider, result, time }) => [title, status, provider, result, time !== ""]), [
      ["Login tests", "running", "codex-cli", "", true],
      ["Message to", "", "claude-code", "Login button For your information. No reply needed.", false],
      ["Message to", "", "codex-cli", "Login tests Does dark mode count? Yes, both themes.", false]
    ]);
  });
  assert.equal(await phone.chat.message("Told them both.").then(({ stop }) => stop), undefined, "a message has no Stop: it would end the member's own work");
}));

test("SESS-2: a task and a member's name in the text lead to that member's session at the message meant, and what she writes there goes to that member only", () => onLoginPage(async ({ phone, hub }) => {
  await phone.sessions.unfold("I split this");
  await phone.sessions.openTask("Login tests");
  assert.equal(await phone.chat.title(), "Login tests");
  await eventually(async () => assert.equal(await phone.chat.pointedAt("All 42 login tests pass."), true));
  assert.deepEqual(await said(phone), [["app", "Message from the main session: Run the login tests"], ["member", "All 42 login tests pass. Details below."]]);
  await phone.chat.back();
  await phone.chat.says("Rome.");

  await phone.sessions.openMember("I split this", BUTTON);
  assert.equal(await phone.chat.title(), BUTTON);
  await eventually(async () => assert.equal(await phone.chat.pointedAt("Looking at the button styles"), true));
  assert.deepEqual(await said(phone), [["me", "Drew, keep the old colour for now"], ["app", "Message from the main session: Restyle the login button Use the new tokens."], ["member", "Looking at the button styles"]]);
  const { provider, about, status, canStop } = await phone.sessions.read();
  assert.deepEqual([provider, status.replace(/ for( \d+[hms])+$/, ""), canStop], ["claude-code", "Running", true]);
  for (const part of ["Claude Code", "Default effort", "Manual", "This computer"]) assert.ok(about.includes(part), `${part}: which model, how it works and where`);
  assert.equal((await phone.composer.read()).hint, "Message this member");
  assert.equal(await phone.canMention(), false);
  const button = (expected) => eventually(async () => {
    const { button: now, stopBeside } = await phone.composer.read();
    assert.deepEqual([now, stopBeside], expected);
  });
  await phone.composer.type("");
  await button(["stop", false]);
  await phone.composer.type("Please also");
  await button(["send", true]);
  await phone.composer.stop();
  await eventually(() => assert.deepEqual(asked(hub, "turn.stop").map(({ participantId, messageId }) => [participantId, messageId]), [[DREW.id, "req"]], "here Stop is this member's, not the main session's"));
  await phone.composer.send("Please also check dark mode");
  assert.deepEqual(await wentTo(hub, "Please also check dark mode"), [DREW.id]);
  await phone.chat.back();
  await phone.chat.says("Rome.");

  await phone.chat.drawSlowly();
  await phone.glanceAt("I split this", BUTTON);
  await phone.chat.says("Rome.");
  await stays(1_500, "the session's rows, read by then, once opened it again", async () => assert.deepEqual([await phone.screen(), await phone.chat.title()], ["chat", "Login page"]));
}));

test("SESS-3: the side panel has the Accord, who works now with a Stop, and folded, who worked before and who was removed", () => onLoginPage(async ({ phone, hub }) => {
  assert.deepEqual(await phone.sidePanel.button(), { says: "Sessions, 2 running", accordOpen: true });
  await phone.sidePanel.open();
  const { accord, agents, groups, says } = await eventually(async () => {
    const panel = await phone.sidePanel.read();
    assert.equal(panel.agents.length, 2);
    return panel;
  });
  assert.match(accord, /^Button colour\W+Draft, 0 of 3 proposals/);
  assert.deepEqual(agents.map(({ name, status, provider, canStop }) => [name, status, provider, canStop]), [[BUTTON, "running", "claude-code", true], [LOGS, "running", "gemini-cli", true]]);
  assert.ok(agents.every(({ time }) => /^\d/.test(time)), "since when");
  assert.deepEqual(groups, [{ name: "Previous agents", count: "1", open: false }, { name: "Removed", count: "1", open: false }]);
  assert.doesNotMatch(says, /@[A-Za-z]|members?|Claude Code|Antigravity|Stop all/i, "tasks, not handles, states or models in words");

  // It has written nothing yet: the Stop names its turn.
  await phone.sidePanel.stop(LOGS);
  await eventually(() => assert.deepEqual(asked(hub, "turn.stop").map(({ participantId, messageId, runId }) => [participantId, messageId, runId]), [[SAM.id, "req", "turn-run-sam"]]));

  await phone.sidePanel.unfold("Removed");
  await eventually(async () => assert.deepEqual((await phone.sidePanel.read()).agents.filter(({ removed }) => removed).map(({ name, canStop }) => [name, canStop]), [["Summarise the old report", false]]));
  await phone.sidePanel.openAgent("Summarise the old report");
  assert.deepEqual(await said(phone), [["app", "Message from the main session: Summarise the old report"], ["member", "The old report is about logins."]]);
  assert.deepEqual([(await phone.sessions.read()).about, (await phone.sessions.read()).canStop, await phone.composer.read()], ["Removed from the chat", false, undefined], "read, and nothing written there");
  await phone.chat.back();
  await eventually(async () => assert.equal((await phone.composer.read()).hint, "Ask anything"));
}));

test("SESS-3: a member goes by the title it was given with its task, never by a later message's words, and one held up by a permission waits for her and does not count as running", () => {
  const approval = (id, author, toolName, summary) => ({
    id, conversationId: "panel", requesterParticipantId: author.id, requesterHandle: author.handle, requesterRoleConfigId: author.roleConfigId, toolName, capability: "permissions.request", status: "pending",
    request: { toolName: "Write", input: { file_path: "/tmp/x" } }, summary, createdAt: minutesAgo(0), updatedAt: minutesAgo(0)
  });
  return withPhone({
    async seed(hub) {
      await hub.createChat("panel", ledByMain("Panel", [{ ...DREW, taskTitle: "Restyle the button" }, TAYLOR, SAM], [
        mine("u1", 30, "Go"),
        asks("to-taylor", 29, MAIN, [task(TAYLOR, "Run the login tests and report.", "answered", 29, { title: "Login tests", doneAt: 20 })], { from: "u1" }),
        asks("more-drew", 10, MAIN, [task(DREW, "Two additions to your task \"Restyle the button\": the phone too.", "running", 10)], { from: "u1" }),
        asks("more-taylor", 9, MAIN, [task(TAYLOR, "Two additions to your task \"Login tests\": add the logout test.", "running", 9)], { from: "u1" }),
        asks("to-sam", 8, MAIN, [task(SAM, "Read the logs.", "running", 8, { title: "Server logs" })], { from: "u1" }),
        reply("drew-run", 5, DREW, "", { runId: "run-drew", sourceMessageId: "more-drew" }, "pending"),
        reply("taylor-run", 4, TAYLOR, "Adding it", { runId: "run-taylor", sourceMessageId: "more-taylor" }, "pending"),
        reply("sam-run", 3, SAM, "Reading", { runId: "run-sam", sourceMessageId: "to-sam" }, "pending")
      ]));
      await hub.raiseApproval("panel", approval("ap-drew", DREW, "app_tool_permission", "Grant @drew Write"));
      // What this one asks holds no turn up.
      await hub.raiseApproval("panel", approval("ap-sam", SAM, "app_scripts_request_change", "Add a scheduled script"));
    }
  }, async ({ phone }) => {
    await phone.openChat("Panel");
    await eventually(async () => assert.equal((await phone.sidePanel.button()).says, "Sessions, 2 running"));
    await phone.sidePanel.open();
    await eventually(async () => {
      const { agents } = await phone.sidePanel.read();
      assert.deepEqual(agents.map(({ name, status, canStop }) => [name, status, canStop]), [["Restyle the button", "waiting", false], ["Login tests", "running", true], ["Server logs", "running", true]]);
      assert.ok(agents.every(({ time }) => /^\d/.test(time)));
    });
  });
});

test("SESS-4: what she writes goes to the main session, whoever it names, but for a compaction of one member; the button is Stop until there is something to send", () => onLoginPage(async ({ phone, hub }) => {
  const picture = path.join(hub.dir, "dot.png");
  await writeFile(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  assert.equal((await phone.composer.read()).hint, "Ask anything");
  assert.equal(await phone.canMention(), false);
  for (const [words, targets] of [["Plain question", [MAIN.id]], ["@drew do this too", [MAIN.id]], ["@drew /compact", [DREW.id]], ["@drwe /compact", []]]) {
    await phone.composer.send(words);
    assert.deepEqual(await wentTo(hub, words), targets, words);
  }
  await eventually(() => assert.ok(asked(hub, "message.create").some(({ message }) => message.role === "system" && message.content === "No member named @drwe."), "and the chat says that nobody goes by that name"));
  await phone.composer.attach(picture);
  await eventually(async () => assert.deepEqual((await phone.composer.read()).attached, ["dot.png"]));
  await phone.composer.send("@taylor /compact");
  assert.deepEqual(await wentTo(hub, "@taylor /compact"), [MAIN.id], "with a picture it is a message like any other");
  assert.equal(asked(hub, "message.create").at(-1).message.metadata.imageAttachments.length, 1);

  await hub.addMessages("login", [asks("drew-q", 0.2, DREW, [task(MAIN, "Which shade?", "running", 0.2)]), reply("answer", 0.1, MAIN, "Use the", { runId: "run-answer", sourceMessageId: "drew-q" }, "pending")]);
  const buttons = async () => { const { button, stopBeside } = await phone.composer.read(); return [button, stopBeside]; };
  const becomes = (button, stopBeside) => eventually(async () => assert.deepEqual(await buttons(), [button, stopBeside]));
  await phone.composer.type("");
  await becomes("stop", false);
  await phone.composer.type("one more thing");
  await becomes("send", true);
  await phone.composer.type("");
  await becomes("stop", false);
  await phone.composer.attach(picture);
  await becomes("send", true);
  await phone.composer.takeOff("dot.png");
  await becomes("stop", false);
  await phone.composer.type("keep this for later");
  await phone.composer.stop();
  // Her own messages no computer has taken yet are stopped with it.
  const stops = await eventually(() => {
    const sent = asked(hub, "turn.stop");
    assert.equal(sent[0].messageId, "drew-q");
    return sent;
  });
  assert.ok(stops.every(({ participantId }) => participantId === MAIN.id), "nobody else's turn");
  const turnOf = (words, who) => hub.turn(asked(hub, "message.create").find(({ message }) => message.content === words).message.id, who.id);
  await eventually(async () => {
    for (const words of ["Plain question", "@drew do this too", "@taylor /compact"]) {
      const { state, memberStop } = await turnOf(words, MAIN);
      assert.deepEqual([state, memberStop], ["stopped", true], `${words}: never started, and not taken back by her`);
    }
  });
  assert.equal((await turnOf("@drew /compact", DREW)).state, "requested", "what she asked of another member goes on");
  const { words, button } = await phone.composer.read();
  assert.deepEqual([words, button], ["keep this for later", "send"], "what she typed stays, to be sent");
}));

test("SESS-5: a member's question waits above the composer under its task's name; a notification about a member's reply opens that member's session", () => onLoginPage(async ({ phone, hub }) => {
  const question = reply("drew-asks", 0.2, DREW, "Which shade of blue?", { pendingChoice: { id: "shade", title: "Shade", question: "Which shade of blue?", status: "pending", askedAt: minutesAgo(0.2), options: [{ id: "a", label: "Navy" }, { id: "b", label: "Sky" }] } });
  await hub.writeMessage("login", question);
  await hub.raiseChoice("login", question);
  await eventually(async () => assert.deepEqual(await phone.askers(), [{ says: BUTTON, provider: "claude-code" }]));
  assert.deepEqual((await phone.cards.read("Which shade of blue?")).answers.slice(0, 2).map(({ label }) => label), ["Navy", "Sky"]);

  await phone.notifications.tap({ chat: "login", message: "taylor-reply" });
  await phone.shows("inside a chat");
  await phone.chat.says("All 42 login tests pass.");
  assert.equal(await phone.chat.title(), "Login tests");
  await phone.chat.back();
  await phone.titleMenu.toggle();
  await eventually(async () => assert.ok((await phone.titleMenu.read()).every(({ label }) => !/view/i.test(label)), "the chat has one view: there is none to pick"));
}));

test("SESS-6: what the main session answers a member is a Replied row on the main timeline and stands whole in that member's session", () => onLoginPage(async ({ phone, hub }) => {
  const answer = (content, status = "pending") => reply("answer", 0.5, MAIN, content, { runId: "run-answer", sourceMessageId: "drew-q" }, status);
  await hub.addMessages("login", [asks("drew-q", 1, DREW, [task(MAIN, "Which shade?", "running", 1)]), answer("Use the")]);
  const replied = async () => {
    const rows = (await phone.chat.messages()).filter(({ words }) => words.includes("Replied"));
    assert.ok(rows.every(({ words }) => !words.includes("@")), "no handle");
    return Promise.all(rows.map(async ({ words }) => (await phone.sessions.work(words)).tasks[0]));
  };
  await eventually(async () => {
    const [{ title, status, provider, result }, ...more] = await replied();
    assert.deepEqual([title, status, provider, result, more], [BUTTON, "running", "claude-code", "Use the", []]);
  });
  await hub.rewriteMessage("login", answer("@main is running..."));
  await eventually(async () => assert.equal((await replied())[0].result, "", "where the run stands is not its line"));

  await hub.addMessages("login", [
    asks("drew-q2", 0.4, DREW, [task(MAIN, "Which palette?", "answered", 0.4, { replyMessageId: "answer-2" })], { status: "completed" }),
    reply("answer-2", 0.3, MAIN, "Use the darker shade.\nNote for the User: the palette changed.", { sourceMessageId: "drew-q2", workedMs: 6_000 })
  ]);
  await eventually(async () => {
    // In the new app, as on the computer, the answer still being written stays the last.
    const rows = await replied();
    const { title, status, result, time } = rows.at(-2);
    assert.deepEqual([title, status, result, time], [BUTTON, "done", "Use the darker shade.", "6s"]);
  });
  assert.doesNotMatch(await phone.words(), /palette changed/, "its first line only");

  // Its tasks are folded in the reply above: this is the Replied row.
  await phone.sessions.openTask(BUTTON);
  assert.equal(await phone.chat.title(), BUTTON);
  await phone.chat.says("palette changed");
  const session = await said(phone);
  for (const words of ["Which shade?", "Which palette?", "Use the darker shade. Note for the User: the palette changed."]) assert.ok(session.some(([, one]) => one === words), words);
  assert.deepEqual([(await phone.replies.read("palette changed")).provider, (await phone.chat.message("palette changed")).who], ["claude-code", ""], "the main session is told by its logo, and named by nothing");
  assert.doesNotMatch(session.filter(([who]) => who !== "app").flat().join(), /main session|Replied/i);
}));

test("SESS-6: a turn that answers a member shows its words, its steps and its cards; only the answer is the Replied row, and none for a part that said nothing", () => {
  const [found, answer, looking, asking] = ["Checking the palette.", "Use the blue one.", "Looking at it.", "I'll ask her."];
  return withPhone({
    async seed(hub) {
      const question = (id, minutes, prompt, answeredBy) => asks(id, minutes, DREW, [task(MAIN, prompt, answeredBy ? "answered" : "running", minutes, answeredBy ? { replyMessageId: answeredBy } : {})]);
      const part = (id, minutes, words, from, metadata) => reply(id, minutes, MAIN, words, { runId: `run-${id}`, sourceMessageId: from, ...metadata });
      await hub.createChat("replied", ledByMain("Replied", [DREW], [
        question("q0", 30, "Which shade?", "r0"),
        part("r0", 29.9, answer, "q0", { workedMs: 20_000, processingTranscript: { content: `${found}\n\n${answer}`, capturedAt: minutesAgo(29.5) },
          activityEvents: [step("command", "Running command", { detail: "cat palette.css", after: found.length, minutes: 29.86 }), step("command", "AskUserQuestion", { detail: "Pick a shade", after: found.length, minutes: 29.82 })] }),
        // Her message joined the turn that answered the member, and its last reply closes the member's question too.
        question("q2", 29, "Add the address?", "r2"),
        part("r2-first", 28.9, "Looking.", "q2", { turnContinues: true }),
        { ...mine("u2", 28.8, "Whose address is it?"), metadata: { askedParticipantIds: [MAIN.id] } },
        note("line2", 28.7, "@main goes on after the compaction it asked for.\nYour context was compacted.", { sourceMessageId: "u2" }),
        part("r2", 28.6, "It is not one of ours.", "line2"),
        // And this one before it had written a word to the member.
        question("q3", 28, "Which font?", "r3"),
        part("r3-first", 27.9, "", "q3", { turnContinues: true, activityEvents: [step("command", "Running command", { detail: "ls fonts", after: 0 })] }),
        { ...mine("u3", 27.8, "Keep the font."), metadata: { askedParticipantIds: [MAIN.id] } },
        part("r3", 27.7, "Kept.", "u3"),
        question("q1", 27, "Which size?"),
        { ...part("r1", 26.9, "", "q1"), status: "pending" }
      ]));
      await askedAndAnswered(hub, "replied", { id: "shade", run: "run-r0", about: "q0", minutes: 29.8, header: "Shade", options: ["Blue", "Green"], picked: "Blue" });
      await askedAndAnswered(hub, "replied", { id: "size", run: "run-r1", about: "q1", minutes: 26.8, header: "Size", options: ["Small", "Large"], picked: "Small" });
      await hub.settle();
      await hub.progress("replied", "run-r1", `${looking}\n\n${asking}\n\nUse the darker one.`, { participantLabel: "@main", agentProgress: { participantId: MAIN.id, messageId: "r1", activityEvents: [
        step("command", "Running command", { detail: "ls src", after: looking.length, minutes: 26.86 }), step("tool", "AskUserQuestion", { detail: "Pick a size", after: looking.length + 2 + asking.length, minutes: 26.82 })] } });
    }
  }, async ({ phone }) => {
    await phone.openChat("Replied");
    await phone.chat.says("Use the darker one.");
    const partsOf = async (words) => (await phone.replies.read(words)).parts;
    await eventually(async () => assert.deepEqual(await partsOf(), [["words", looking], ["steps", "1 step"], ["words", asking], ["card", "Pick a size"], ["replied", "Use the darker one."]]));
    assert.deepEqual(await partsOf(answer), [["words", found], ["steps", "Read 1 file, ran 1 shell command"], ["card", "Pick a shade"], ["replied", answer]]);
    assert.deepEqual(await partsOf("It is not one of ours."), [["words", "It is not one of ours."]], "it answers her: whole, and no Replied row");
    assert.deepEqual(await partsOf("Looking."), [["replied", "Looking."]], "what it had said to the member before");
    assert.deepEqual(await partsOf("Listed 1 directory"), [["steps", "Listed 1 directory"]]);
    assert.doesNotMatch(await phone.words(), /AskUserQuestion/, "a question is its card, never a step as well");
  });
});

test("SESS-7: the running Accord is one quiet line above the composer and opens a screen of its own", () => onLoginPage(async ({ phone }) => {
  assert.match((await phone.accord.pinned()).says, /^Button colour\W+Draft, 0 of 3 proposals/);
  await phone.accord.open();
  assert.equal(await phone.chat.title(), "Accord");
  const says = await phone.accord.read();
  assert.match(says, /Button colour/);
  assert.doesNotMatch(says, /@[A-Za-z]/, "its members by their tasks");
  assert.equal((await phone.accord.stages()).length, 4, "how far it is");
  await phone.chat.back();
  await phone.chat.says("Rome.");
}));

test("SESS-8: a chat made before main sessions opens in the classic view: faces and handles, and nothing to switch", () => withPhone({
  seed: (hub) => hub.createChat("old", { title: "Before main sessions", participants: [member("admin", { roleConfigId: "administrator" }), DREW], createdAt: minutesAgo(60), messages: [
    { id: "o1", role: "user", content: "hello", status: "done", createdAt: minutesAgo(59) }, reply("o2", 58, DREW, "Hi there")
  ] })
}, async ({ phone }) => {
  await phone.openChat("Before main sessions");
  await eventually(async () => assert.deepEqual((await phone.chat.messages()).map(({ who, words }) => [who, words]), [["", "hello"], ["@drew", "Hi there"]]));
  assert.deepEqual(Object.keys(await phone.replies.faces()), ["@drew"]);
  assert.equal(await phone.titleMenu.canOpen(), false);
  assert.equal(await phone.canMention(), true);
  assert.equal((await phone.sessions.work("Hi there")).worked, "");
}));
