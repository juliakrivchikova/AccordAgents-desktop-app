/** A chat led by a main session, reply by reply: what a turn shows while it runs and once it is done, and the app's own lines between. A chat from before main sessions keeps the classic view. */
import assert from "node:assert/strict";
import test from "node:test";
import { MAIN, accordOf, askedAndAnswered, asks, ledByMain, madeBefore, mine, note, reply, step, task } from "./phone-sessions-chat.mjs";
import { eventually, member, minutesAgo, stays, withPhone } from "./phone-suite.mjs";

/** The main session on Codex: every step is a line of its own. */
const CODEX_MAIN = { ...MAIN, kind: "codex-cli" };
const DREW = member("drew");

const WORK = [
  step("tool", "Thinking", { detail: "I need the current exchange rate, so I'll run a standard web search." }),
  step("web", "Using web search", { detail: "EUR to USD exchange rate today" }),
  // Told in the member's CLI's own words; the others in the app's older ones, which name their detail.
  step("command", "Running npm test -- --grep login second line", { detail: "npm test -- --grep login\nsecond line" }),
  step("tool", "Reading file", { detail: "src/login.ts" }),
  step("file-edit", "Updating files", { detail: "src/login.css" }),
  step("tool", "accord_agents - app_chat_get_context (MCP)", { detail: "{}" })
];
const BUILD = step("command", "Running npm run build", { detail: "npm run build" });
const WORK_ROWS = [
  ["thinking", "I need the current exchange rate, so I'll run a standard web search."], ["web", "EUR to USD exchange rate today"], ["shell", "Running npm test -- --grep login second line"],
  ["read", "src/login.ts"], ["edit", "src/login.css"], ["tool", "accord_agents - app_chat_get_context (MCP)"]
];
const BUILD_ROW = ["shell", "Running npm run build"];

const running = (words = "", metadata = {}) => reply("r1", 0.2, MAIN, words, { runId: "run-main", sourceMessageId: "u1", ...metadata }, "pending");
/** Made in the test: its reply has been running for 12 seconds then. */
const login = () => [
  mine("u0", 30, "What is the rate?"), reply("r0", 29, MAIN, "The rate is 1.08.", { sourceMessageId: "u0", workedMs: 4_000, activityEvents: WORK }),
  mine("u1", 1, "Fix the login page"), running()
];
/** A running reply says how far it is: its text so far and its steps. */
const works = (hub, chat, words, activityEvents, run = "run-main") => hub.progress(chat, run, words, { participantLabel: "@main", agentProgress: { activityEvents } });
const partsOf = async (phone, words) => (await phone.replies.read(words)).parts;
const partsBecome = (phone, expected, words) => eventually(async () => assert.deepEqual(await partsOf(phone, words), expected));
const messagesSay = async (phone) => (await phone.chat.messages()).map(({ words }) => words);
const inChat = (title, seed, scenario) => withPhone({ seed }, async (suite) => {
  await suite.phone.openChat(title);
  await scenario(suite);
});

test("SESS-9: a running reply is headed by how long it works and shows one line, the step it is at, which a tap opens to every step; done, its steps are one folded line that opens to the same", () => inChat("Work",
  (hub) => hub.createChat("work", ledByMain("Work", [], login(), CODEX_MAIN)), async ({ phone, hub }) => {
    const fresh = await eventually(async () => {
      const read = await phone.replies.read();
      assert.match(read.head, /^Working for \d+s$/);
      return read;
    });
    assert.deepEqual(fresh.parts, [], "before its first step nothing stands in for it");
    assert.doesNotMatch(await phone.words(), /Thinking|Running/);
    assert.equal((await phone.chat.messages()).at(-1).stop, undefined);
    await phone.composer.type("");
    assert.equal((await phone.composer.read()).button, "stop", "it is stopped from the composer");

    await works(hub, "work", "", WORK);
    await partsBecome(phone, [["now", WORK_ROWS.at(-1)[1]]]);
    assert.deepEqual((await phone.replies.folds())[0], { says: WORK_ROWS.at(-1)[1], opens: true, open: false, rows: [] });
    await phone.replies.toggle(0);
    await eventually(async () => assert.deepEqual((await phone.replies.folds())[0].rows, WORK_ROWS));
    await works(hub, "work", "", [...WORK, BUILD]);
    await eventually(async () => assert.deepEqual((await phone.replies.folds())[0], { says: BUILD_ROW[1], opens: true, open: true, rows: [...WORK_ROWS, BUILD_ROW] }, "it grows while it is open"));
    await phone.replies.toggle(0);
    await eventually(async () => assert.deepEqual((await phone.replies.folds())[0].rows, []));

    await works(hub, "work", "The login form is fixed.", WORK);
    await phone.chat.says("The login form is fixed.");
    await hub.updateMessages("work", [reply("r1", 0.2, MAIN, "The login form is fixed.", { runId: "run-main", sourceMessageId: "u1", workedMs: 12_000, activityEvents: WORK })]);
    // The one that was here all along reads the same.
    for (const [words, head] of [["The login form is fixed.", "Worked for 12s"], ["The rate is 1.08.", "Worked for 4s"]]) {
      await eventually(async () => assert.equal((await phone.replies.read(words)).head, head));
      assert.deepEqual(await partsOf(phone, words), [["steps", "6 steps"], ["words", words]]);
      await phone.replies.toggle(0, words);
      await eventually(async () => assert.deepEqual((await phone.replies.folds(words))[0].rows, WORK_ROWS));
    }
  }));

test("SESS-9: the time counts from when the run began, not from when its reply was made; Claude Code's steps fold into one line as its CLI folds them, an edit on a line of its own", () => {
  const began = minutesAgo(0.05);
  return inChat("Work", (hub) => hub.createChat("work", ledByMain("Work", [], [
    mine("u0", 5, "What is there?"),
    reply("r0", 4, MAIN, "Two pages.", { sourceMessageId: "u0", workedMs: 4_000, activityEvents: [step("tool", "Reading src/login.ts"), step("command", "Listing the pages", { detail: "node pages.mjs" }), step("file-edit", "Update(src/login.css)")] }),
    mine("u1", 3, "Fix the login page"),
    reply("r1", 2, MAIN, "", { runId: "run-main", sourceMessageId: "u1", remoteRunStatus: { phase: "waiting-for-response", label: "Working", startedAt: began, updatedAt: began } }, "pending")
  ])), async ({ phone }) => {
    await eventually(async () => assert.match((await phone.replies.read()).head, /^Working for \d\d?s$/, "seconds, not the two minutes since it was made"));
    await phone.replies.toggle(0, "Two pages.");
    await eventually(async () => assert.deepEqual((await phone.replies.folds("Two pages."))[0].rows, [["", "Read 1 file, ran 1 shell command"], ["edit", "Update(src/login.css)"]]));
  });
});

test("SESS-9: a turn her next message joined goes on: its earlier part folds its steps with no time of its own, and keeps the tasks it gave in sight", () => {
  const goesOn = (id, minutes, words, activityEvents) => reply(id, minutes, MAIN, words, { runId: `run-${id}`, sourceMessageId: "u0", turnContinues: true, activityEvents });
  return inChat("Parts", (hub) => hub.createChat("parts", ledByMain("Parts", [], [
    mine("u0", 30, "Read the report"), goesOn("said", 29, "The rate is 1.08.", WORK), goesOn("silent", 28.5, "", WORK.slice(1)),
    mine("u4", 28, "And sum it up"), { ...goesOn("gave", 27.8, "Asked for a summary.", WORK), metadata: { runId: "run-gave", sourceMessageId: "u4", turnContinues: true, activityEvents: WORK } },
    asks("tasks", 27.5, MAIN, [task(member("olga"), "Summarise the report", "running", 27.5)], { from: "u4", delegation: { start: "clean" } })
  ], CODEX_MAIN)), async ({ phone }) => {
    for (const [words, parts] of [
      ["The rate is 1.08.", [["steps", "6 steps"], ["words", "The rate is 1.08."]]], ["5 steps", [["steps", "5 steps"]]],
      ["Asked for a summary.", [["steps", "6 steps"], ["task", "Summarise the report"], ["words", "Asked for a summary."]]]
    ]) {
      await eventually(async () => assert.deepEqual(await phone.replies.read(words).then(({ head, parts: read }) => [head, read]), ["", parts]));
      await phone.replies.toggle(0, words);
      await eventually(async () => assert.equal((await phone.replies.folds(words))[0].rows.length, Number(parts[0][1][0])));
    }
    assert.ok((await partsOf(phone, "Asked for a summary.")).some(([kind]) => kind === "task"), "with its steps open too");
  });
});

test("SESS-9: in the classic view a running reply says Thinking until its first step, then has the same line, and a step is never taken for its words", () => inChat("Work",
  (hub) => hub.createChat("work", madeBefore("Work", [], login(), CODEX_MAIN)), async ({ phone, hub }) => {
    await partsBecome(phone, [["thinking", "Thinking"]]);
    const last = (await phone.chat.messages()).at(-1);
    assert.deepEqual([(await phone.replies.read()).head, last.running], ["", true]);
    const steps = [...WORK, BUILD];
    await works(hub, "work", "", steps, "c-run-main");
    await partsBecome(phone, [["now", BUILD_ROW[1]]]);
    await phone.replies.toggle(0);
    await eventually(async () => assert.deepEqual((await phone.replies.folds())[0].rows, [...WORK_ROWS, BUILD_ROW]));
    await phone.replies.toggle(0);
    await eventually(async () => assert.deepEqual((await phone.replies.folds())[0].rows, []));
    // The chat is read again with the reply still empty in it.
    await hub.addMessages("work", [{ ...mine("aside", 0.1, "Noted."), metadata: { deliveryTargets: [] } }]);
    await phone.chat.says("Noted.");
    await stays(3_000, "the read that follows a change takes as long", async () => assert.deepEqual(await partsOf(phone), [["now", BUILD_ROW[1]]]));

    const stalled = "@main has produced no provider output for 5 minutes.";
    await works(hub, "work", "", [step("status", stalled)], "c-run-main");
    await partsBecome(phone, [["notice", stalled], ["thinking", "Thinking"]]);
  }));

test("SESS-9: words and steps stand in the order they came, in either view: steps fold above the words after them, the step in progress is last, a posted message is where it was posted", () => {
  const [first, second] = ["I ran the tests.", "The file is fine."];
  const text = `${first}\n\n${second}`;
  const turn = [step("command", "Running npm test", { detail: "npm test", after: 0 }), step("tool", "Reading file", { detail: "src/a.ts", after: first.length }), step("command", "Running npm run build", { detail: "npm run build", after: text.length })];
  const posted = running("", { interimPosts: [{ id: "post-1", content: "Build started.", createdAt: minutesAgo(0.1), afterContentLength: text.length, afterActivitySequence: turn[2].sequence }] });
  const chat = [mine("u1", 1, "Fix the login page"), running()];
  return withPhone({
    async seed(hub) {
      await hub.createChat("order", ledByMain("Order", [], chat, CODEX_MAIN));
      await hub.createChat("old-order", madeBefore("Old order", [], chat, CODEX_MAIN));
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Order");
    await eventually(async () => assert.match((await phone.replies.read()).head, /^Working for/));
    await works(hub, "order", text, turn);
    const before = [["steps", "1 step"], ["words", first], ["steps", "1 step"], ["words", second]];
    await partsBecome(phone, [...before, ["now", BUILD_ROW[1]]]);
    await phone.replies.toggle(0);
    await phone.replies.toggle(-1);
    await eventually(async () => assert.deepEqual((await phone.replies.folds()).map(({ open, rows }) => [open, rows]), [[true, [["shell", "Running npm test"]]], [false, []], [true, [BUILD_ROW]]]));

    await hub.updateMessages("order", [posted]);
    await works(hub, "order", `${text}\n\nThe build passed.`, turn);
    await partsBecome(phone, [...before, ["steps", "1 step"], ["words", "Build started."], ["words", "The build passed."]]);
    assert.deepEqual((await phone.replies.folds()).map(({ open }) => open), [true, false, true], "what she opened stays open, the step that was in progress too");

    await phone.goToChats();
    await hub.updateMessages("old-order", madeBefore("", [], [posted]).messages);
    await works(hub, "old-order", text, turn, "c-run-main");
    await phone.openChat("Old order");
    await partsBecome(phone, [...before, ["now", BUILD_ROW[1]], ["words", "Build started."]]);

    // A very long reply arrives with the steps of its newest blocks only.
    const paragraphs = Array.from({ length: 20 }, (_, at) => `Paragraph ${at}.\n\n`);
    const many = paragraphs.flatMap((_, at) => [0, 1, 2].map((n) => step("command", "Running command", { detail: `command ${at}.${n}`, after: paragraphs.slice(0, at).join("").length })));
    await works(hub, "old-order", paragraphs.join(""), many, "c-run-main");
    await phone.chat.says("Paragraph 19.");
    const folds = await phone.replies.folds();
    assert.deepEqual([folds.length, folds[0].says, folds[0].opens, folds.at(-1).opens], [20, "3 steps", false, true], "an older block says how many it had, and does not open to nothing");
  });
});

test("SESS-10: a reply whose turn waits for her answer says so instead of how long it works, and works again once she has answered", () => inChat("Held",
  (hub) => hub.createChat("held", ledByMain("Held", [], login())), async ({ phone, hub }) => {
    const headed = (head) => eventually(async () => assert.match((await phone.replies.read()).head, head));
    await headed(/^Working for (\d+m )?\d+s$/);
    await hub.raiseApproval("held", {
      id: "store", conversationId: "held", requesterParticipantId: MAIN.id, requesterHandle: "main", requesterRoleConfigId: "main-session", toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Which store?", createdAt: minutesAgo(0), updatedAt: minutesAgo(0),
      request: { kind: "toolPermission", toolName: "AskUserQuestion", userQuestion: { questions: [{ id: "q", question: "Which store?", options: [{ label: "SQLite" }, { label: "Files" }], multiSelect: false, allowsOther: true }] } }
    }, { participantId: MAIN.id });
    await headed(/^Waiting for you$/);
    await hub.settleCard("held", "store", { applied: true });
    await headed(/^Working for (\d+m )?\d+s$/);
  }));

test("SESS-11: a finished reply keeps every text it wrote and folds each block of steps on its own", () => {
  const written = "First text.\n\nSecond text.\n\nThe rate is 1.08.";
  const RATE = "The rate is 1.08.";
  return inChat("Order", (hub) => hub.createChat("order", ledByMain("Order", [], [mine("u0", 30, "What is the rate?"), reply("r0", 29, MAIN, RATE, {
    sourceMessageId: "u0", workedMs: 9_000, processingTranscript: { content: written, capturedAt: minutesAgo(29) },
    activityEvents: ["npm test", "npm run build", "npm run lint", "npm run e2e"].map((detail, at) => step("command", `Running ${detail}`, { detail, after: at < 2 ? 11 : 25 }))
  })], CODEX_MAIN)), async ({ phone }) => {
    await eventually(async () => assert.equal((await phone.replies.read(RATE)).head, "Worked for 9s"));
    const block = ["steps", "2 steps"];
    const parts = [["words", "First text."], block, ["words", "Second text."], block, ["words", RATE]];
    assert.deepEqual(await partsOf(phone, RATE), parts);
    const opened = async () => (await phone.replies.folds(RATE)).map(({ open, rows }) => [open, rows.length]);
    assert.deepEqual(await opened(), [[false, 0], [false, 0]]);
    for (const [at, expected] of [[0, [[true, 2], [false, 0]]], [1, [[true, 2], [true, 2]]], [0, [[false, 0], [true, 2]]]]) {
      await phone.replies.toggle(at, RATE);
      await eventually(async () => assert.deepEqual(await opened(), expected));
    }
    assert.deepEqual(await partsOf(phone, RATE), parts, "every text where it was");
    assert.equal((await phone.sessions.work(RATE)).foldable, false, "how long it worked opens nothing: each block does");
  });
});

test("SESS-11: a card she answered stands in its turn where it was asked, running and done, once and never inside a fold", () => {
  const now = "Working on it.\n\nNow building.";
  return inChat("Cards", async (hub) => {
    const minutes = (seconds) => 30 - seconds / 60;
    const did = (detail, after, seconds) => step("command", "Running command", { detail, after, minutes: minutes(seconds) });
    const asking = (detail, after, seconds) => step("command", "AskUserQuestion", { detail, after, minutes: minutes(seconds) });
    await hub.createChat("cards", ledByMain("Cards", [], [
      mine("u0", minutes(0), "Run the card test."),
      reply("r0", minutes(1), MAIN, "Done.", { runId: "run-0", sourceMessageId: "u0", workedMs: 30_000, processingTranscript: { content: "First text.\n\nSecond text.\n\nDone.", capturedAt: minutesAgo(minutes(30)) }, activityEvents: [did("echo one", 11, 2), asking("Pick a color", 11, 3), did("echo two", 25, 20)] }),
      mine("u1", minutes(35), "Again, please."), reply("r1", minutes(36), MAIN, "", { runId: "run-1", sourceMessageId: "u1" }, "pending")
    ]));
    await askedAndAnswered(hub, "cards", { id: "color", run: "run-0", about: "u0", minutes: minutes(5), header: "Color", options: ["Red", "Blue"], picked: "Red" });
    await askedAndAnswered(hub, "cards", { id: "size", run: "run-1", about: "u0", minutes: minutes(45), header: "Size", options: ["Small", "Large"], picked: "Small" });
    await hub.settle();
    await hub.progress("cards", "run-1", now, { participantLabel: "@main", agentProgress: { participantId: MAIN.id, messageId: "r1", activityEvents: [did("echo three", 14, 40), asking("Pick a size", 14, 41), did("npm run build", now.length, 60)] } });
  }, async ({ phone }) => {
    await phone.chat.says("Now building.");
    await eventually(async () => {
      const parts = await partsOf(phone);
      assert.deepEqual([parts.map(([kind]) => kind), parts.filter(([kind]) => kind !== "steps" && kind !== "now")], [["words", "steps", "card", "words", "now"], [["words", "Working on it."], ["card", "Pick a size"], ["words", "Now building."]]]);
    });
    const done = [["words", "First text."], ["steps", "Ran 2 shell commands"], ["card", "Pick a color"], ["words", "Second text."], ["steps", "Ran 1 shell command"], ["words", "Done."]];
    await partsBecome(phone, done, "First text.");
    assert.deepEqual((await phone.replies.folds("First text.")).map(({ opens }) => opens), [false, false], "a line that says all its steps did has nothing to open");
    assert.deepEqual((await phone.cards.inChat()).map(({ title }) => title).sort(), ["Pick a color", "Pick a size"], "nor under its reply as well");
  });
});

test("SESS-12: rows stay in step while a reply is written: what she opened stays open, titles follow the newest task, a stopped task says so and a removed member keeps its logo", () => {
  const [OLGA, KIM] = [member("olga"), member("kim")];
  const second = (words, status, metadata) => reply("r2", 3, MAIN, words, { runId: "run-2", sourceMessageId: "u2", ...metadata }, status);
  const drews = (words, status, metadata) => reply("drew-run", 10, DREW, words, { runId: "run-drew", sourceMessageId: "req", ...metadata }, status);
  const messages = [
    mine("u0", 40, "Who did the old report?"), reply("r0", 39, MAIN, "@olga did. Ask `@drew` about it, run `npm i @types/node` and `ping @drew now`.", { sourceMessageId: "u0", workedMs: 4_000 }),
    mine("u1", 21, "Fix the login page"), reply("r1", 20, MAIN, "", { runId: "run-1", sourceMessageId: "u1" }, "pending"),
    asks("req", 19, MAIN, [
      task(DREW, "Restyle the login button", "running", 19, { title: "Restyle button", targetKind: "claude-code" }),
      task(OLGA, "Read the old report", "answered", 19, { title: "Old report", replyMessageId: "olga-reply", doneAt: 15, targetKind: "codex-cli" }),
      task(KIM, "Measure the page", "interrupted", 19, { title: "Measure page", error: "Stopped by User.", doneAt: 14, targetKind: "gemini-cli" })
    ], { from: "u1" }),
    reply("olga-reply", 15, OLGA, "The old report is about logins.", { sourceMessageId: "req" }), drews("Restyling", "pending"),
    mine("u2", 4, "And the footer?"), second("Thinking it over", "pending")
  ];
  return withPhone({
    async seed(hub) {
      await hub.createChat("rows", ledByMain("Rows", [DREW], messages));
      await hub.createChat("old-rows", madeBefore("Old rows", [DREW], messages));
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Rows");
    const checked = step("command", "Running npm test", { detail: "npm test", after: 0 });
    await works(hub, "rows", "I gave the work out", [checked], "run-1");
    await phone.chat.says("I gave the work out");
    const tasks = async () => (await phone.sessions.work("I gave the work out")).tasks.map(({ title, provider, result }) => [title, provider, result]);
    const given = [["Restyle button", "claude-code", ""], ["Old report", "codex-cli", "The old report is about logins."], ["Measure page", "gemini-cli", "Stopped"]];
    assert.deepEqual(await tasks(), given);
    assert.deepEqual(await phone.replies.chips("about it, run"), [["Old report", "codex-cli"], ["Restyle button", "claude-code"], ["Restyle button", "claude-code"]].map(([says, provider]) => ({ says, provider })));
    assert.equal((await phone.chat.message("about it, run")).words, "Old report did. Ask Restyle button about it, run npm i @types/node and ping Restyle button now.", "a member in code is named too, any other @ stays as written");

    await phone.replies.toggle(0, "I gave the work out");
    const steps = async () => (await phone.replies.folds("I gave the work out")).map(({ open, rows }) => [open, rows.length]);
    await eventually(async () => assert.deepEqual(await steps(), [[true, 1]]));
    await works(hub, "rows", "I gave the work out and I am checking the styles", [checked], "run-1");
    await phone.chat.says("checking the styles");
    assert.deepEqual([await steps(), await tasks()], [[[true, 1]], given]);

    await hub.updateMessages("rows", [second("The footer is fine.", "done", { workedMs: 9_000 })]);
    await eventually(async () => assert.deepEqual(await phone.replies.read("The footer is fine.").then(({ head, parts }) => [head, parts]), ["Worked for 9s", [["words", "The footer is fine."]]]));

    await hub.addMessages("rows", [asks("req-2", 2, MAIN, [task(DREW, "Tidy the footer", "running", 2, { title: "Tidy footer", targetKind: "claude-code" })], { from: "u2" })]);
    await eventually(async () => assert.deepEqual((await phone.replies.chips("about it, run")).map(({ says }) => says), ["Old report", "Tidy footer", "Tidy footer"]));
    await phone.sessions.openMember("about it, run", "Tidy footer");
    assert.equal(await phone.chat.title(), "Tidy footer");
    await phone.chat.says("Restyling");
    await hub.updateMessages("rows", [drews("Restyled.", "done", { workedMs: 61_000 })]);
    await eventually(async () => assert.equal((await phone.replies.read("Restyled.")).head, "Worked for 1m 1s"));
    await phone.chat.back();

    await phone.sidePanel.open();
    await phone.sidePanel.unfold("Removed");
    await eventually(async () => assert.deepEqual((await phone.sidePanel.read()).agents.filter(({ removed }) => removed).map(({ name, provider }) => [name, provider]), [["Old report", "codex-cli"], ["Measure page", "gemini-cli"]]));
    await phone.sidePanel.openAgent("Old report");
    assert.equal(await phone.chat.title(), "Old report");
    await eventually(async () => { const { provider, about } = await phone.sessions.read(); assert.deepEqual([provider, about], ["codex-cli", "Removed from the chat"]); });
    await phone.chat.back();

    await phone.goToChats();
    await phone.openChat("Old rows");
    await phone.chat.says("Measure the page");
    for (const words of ["about it, run", "Measure the page"]) {
      const { worked, tasks: folded } = await phone.sessions.work(words);
      assert.deepEqual([worked, folded], ["", []], "messages as they were written, nothing folded");
    }
  });
});

test("SESS-13: a compaction leaves one line in its own session, in the words of that member's CLI; one that did nothing leaves none, nor does any in the classic view", () => {
  const TAYLOR = member("taylor", { kind: "codex-cli" });
  const compacted = (id, who, outcome, minutes, cli) => note(id, minutes, `Compacted @${who.handle} context.`, { compaction: { triggeredBy: "user", participantId: who.id, outcome, instructionsProvided: false, ...(cli ? { cli } : {}) } });
  const messages = [
    mine("u1", 30, "Fix the login page"), reply("r1", 29, MAIN, "I asked a member to test it.", { sourceMessageId: "u1", workedMs: 12_000 }),
    asks("req", 28, MAIN, [task(TAYLOR, "Run the login tests", "answered", 28, { doneAt: 20, title: "Login tests", replyMessageId: "tested", targetKind: "codex-cli" })], { from: "u1" }),
    reply("tested", 20, TAYLOR, "All 42 login tests pass.", { sourceMessageId: "req" }),
    // The first is from before the CLI was written down with it.
    compacted("t-old", TAYLOR, "completed", 18), compacted("t-failed", TAYLOR, "failed", 17), compacted("m-nothing", MAIN, "no-active-session", 16), compacted("m-done", MAIN, "completed", 15, "claude-code"), compacted("t-done", TAYLOR, "completed", 14, "codex-cli"),
    mine("u2", 10, "Thanks")
  ];
  return withPhone({
    async seed(hub) {
      await hub.createChat("compact", ledByMain("Compact", [TAYLOR], messages));
      await hub.createChat("old-compact", madeBefore("Old compact", [TAYLOR], messages));
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Compact");
    const main = ["Fix the login page", "I asked a member to test it.", "Conversation compacted", "Thanks"];
    await eventually(async () => assert.deepEqual(await messagesSay(phone), main));
    await phone.sessions.unfold("I asked a member to test it.");
    await phone.sessions.openTask("Login tests");
    const given = "Message from the main session: Run the login tests";
    await eventually(async () => assert.deepEqual(await messagesSay(phone), [given, "All 42 login tests pass.", "Context compacted", "Context compacted"]));
    await hub.addMessages("compact", [compacted("t-live", TAYLOR, "completed", 1, "codex-cli")]);
    await eventually(async () => assert.deepEqual(await phone.sessions.lines(), [given, ...Array(3).fill("Context compacted")]));
    await phone.chat.back();
    await eventually(async () => assert.deepEqual(await messagesSay(phone), main));

    await phone.goToChats();
    await phone.openChat("Old compact");
    await phone.chat.says("Thanks");
    assert.deepEqual((await phone.chat.messages()).filter(({ from, words }) => from === "app" || /compacted/i.test(words)), []);
  });
});

test("SESS-14: a scheduled task's post is one line that opens in place to all it says; waiting for the main session it can be sent now or taken back", () => {
  const [seen, waiting] = ["Cobra#2015 has 2 new comments", "Cobra#2016 has 3 new comments"];
  const post = (id, minutes, about) => ({
    id, role: "script", participantLabel: "PR watcher", status: "done", createdAt: minutesAgo(minutes), metadata: { scriptName: "PR watcher", threadId: id, deliveryTargets: [MAIN.id] },
    content: [`@main PR watcher: ${about}`, "", "> ### Review", "> - fix the flaky test", "> - rename the helper", "", "Check them."].join("\n")
  });
  return inChat("Script", (hub) => hub.createChat("script", ledByMain("Script", [], [
    post("s0", 30, seen), reply("r0", 29, MAIN, "Fixed both.", { sourceMessageId: "s0", workedMs: 4_000 }),
    mine("u1", 3, "Fix the login page"), reply("r1", 2, MAIN, "Working on it", { runId: "run-1", sourceMessageId: "u1" }, "pending"),
    post("s1", 1, waiting), reply("q1", 0.9, MAIN, "", { runId: "run-q", sourceMessageId: "s1", turnQueued: true }, "pending")
  ])), async ({ phone, hub }) => {
    const folded = await eventually(async () => {
      const read = await phone.scheduled.read(seen);
      assert.equal(read.fits, true, "no wider than the screen, once the chat has slid in");
      return read;
    });
    assert.match(folded.end, /^PR watcher\W+\d/, "whose task and when");
    assert.deepEqual({ ...folded, end: "" }, { line: `PR watcher: ${seen}`, end: "", fits: true, open: false, says: "", quotes: [], offers: [] }, "without the mention that sends it");
    await phone.scheduled.toggle(seen);
    const opened = await eventually(async () => {
      const read = await phone.scheduled.read(seen);
      assert.equal(read.open, true);
      return read;
    });
    assert.deepEqual(opened.quotes, ["fix the flaky test", "rename the helper"]);
    assert.match(opened.says, /Check them\.$/);
    assert.doesNotMatch(opened.says, /> /);
    await hub.addMessages("script", [mine("u2", 0.5, "And the footer")]);
    await phone.chat.says("And the footer");
    assert.equal((await phone.scheduled.read(seen)).open, true, "a new message does not fold it");
    await phone.scheduled.toggle(seen);
    await eventually(async () => assert.equal((await phone.scheduled.read(seen)).open, false));

    assert.deepEqual((await phone.scheduled.read(waiting)).offers, ["Send now", "Take back"]);
    const order = await messagesSay(phone);
    assert.ok(order.findIndex((words) => words.includes(waiting)) > order.indexOf("Working on it"), "it waits under the reply in progress");
  });
});

test("SESS-15: a notice about a task stands in the session of the member it woke, in words meant for her; the classic view has it in the chat", () => {
  const REL = member("rel");
  const notice = (id, kind, minutes) => note(id, minutes,
    `${kind === "comment" ? "@docs in chat \"Docs\" commented on task" : "User moved task"} "Release v2.0" (t1); you are its assignee:\n\nHold the release.\n\nIf it needs an answer from you, answer under the task with app_tasks_comment (taskId t1)`,
    { taskNotice: { kind, taskId: "t1", project: "/p", taskTitle: "Release v2.0", column: kind === "comment" ? "In progress" : "Done", participantId: REL.id, reason: "assignee",
      ...(kind === "comment" ? { by: "@docs", byChatTitle: "Docs", body: "Hold the release.", commentId: `c-${id}` } : { by: "User" }) } });
  const messages = [mine("u1", 30, "Plan the release"), reply("r1", 29, MAIN, "The release is planned.", { sourceMessageId: "u1", workedMs: 8_000 })];
  const comment = "Comment on task “Release v2.0” from @docs in Docs: Hold the release.";
  const moved = "Task “Release v2.0” moved to Done by User";
  return withPhone({
    async seed(hub) {
      await hub.createChat("release", ledByMain("Release", [REL], messages));
      await hub.createChat("old-release", madeBefore("Old release", [REL], messages));
      for (const chat of ["release", "old-release"]) assert.ok("seq" in await hub.writeServerNotice(chat, notice(`n-${chat}`, "comment", 20), REL.id));
      // Written by a device, not by the server: no notice.
      await hub.addMessages("release", [{ ...notice("forged", "comment", 19), content: "Forged words" }]);
    }
  }, async ({ phone, hub }) => {
    await phone.openChat("Release");
    const main = ["Plan the release", "The release is planned."];
    await eventually(async () => assert.deepEqual(await messagesSay(phone), main));
    await phone.sidePanel.open();
    const [{ name }] = await eventually(async () => {
      const { agents } = await phone.sidePanel.read();
      assert.equal(agents.length, 1);
      return agents;
    });
    await phone.sidePanel.openAgent(name);
    await eventually(async () => assert.deepEqual(await messagesSay(phone), [comment]));
    assert.ok("seq" in await hub.writeServerNotice("release", notice("n-moved", "moved", 1), REL.id));
    await eventually(async () => assert.deepEqual(await messagesSay(phone), [comment, moved]));
    await phone.chat.back();
    await eventually(async () => assert.deepEqual(await messagesSay(phone), main));

    await phone.goToChats();
    await eventually(async () => {
      const row = (await phone.chats.sections()).flatMap(({ chats }) => chats).find(({ title }) => title === "Release");
      assert.ok(row.last.endsWith(moved), row.last);
    });
    await phone.openChat("Old release");
    await eventually(async () => assert.deepEqual(await messagesSay(phone), [...main, comment]));
  });
});

const permission = (chat, requester, id, command) => ({
  id, conversationId: chat, requesterParticipantId: requester.id, requesterHandle: requester.handle, requesterRoleConfigId: requester.roleConfigId, toolName: "app_tool_permission", capability: "permissions.request", status: "pending",
  request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: command ?? "npm test" } }, summary: command ? `Use Bash: ${command}` : `Grant @${requester.handle} shell access`, createdAt: minutesAgo(5), updatedAt: minutesAgo(5)
});

test("SESS-16: nobody goes by a handle: not in a failed reply, a task, a card, a note, the Accord or the chat list; a command on a card stays as written, and a classic chat keeps its handles", () => {
  const drew = member("drew", { kind: "codex-cli", model: "gpt-5.5", reasoningEffort: "high" });
  // On its CLI's own effort: its model alone names it.
  const ana = member("ana", { kind: "codex-cli", model: "gpt-5.5" });
  const messages = [
    mine("u1", 30, "Fix the login page"), reply("r1", 29, MAIN, "I asked for help.", { sourceMessageId: "u1", workedMs: 30_000 }),
    asks("req", 28, MAIN, [task(drew, "Restyle the login button", "failed", 28, { doneAt: 20, title: "Restyle the button", error: "@drew run failed before a response was produced: @drew belongs to another machine; no local session was started." })], { from: "u1" }),
    mine("u2", 10, "Try again"), reply("r2", 9, MAIN, "@main stopped before it returned a response.", { sourceMessageId: "u2" }, "error"),
    note("revised", 8, "@main revised [Login plan](#artifact:art-1) · v3", { appMessageSource: "app_artifact_note", artifactEventId: "e-1" }),
    reply("launch", 7, MAIN, accordOf("Pick the button colour", ["drew", "ana"]), { accordLaunchByMainSession: true })
  ];
  return withPhone({
    async seed(hub) {
      await hub.createChat("login", ledByMain("Login page", [drew, ana], messages));
      await hub.createChat("old-login", madeBefore("Old login page", [drew], messages));
      await hub.createChat("noted", ledByMain("Noted chat", [drew], [mine("n1", 39, "Write it down"), note("n2", 38, "@main created artifact [Plan](#artifact:art-9) · v1", { appMessageSource: "app_artifact_note", artifactEventId: "e-2" })]));
      await hub.raiseApproval("login", permission("login", MAIN, "of-main"), { participantId: MAIN.id });
      await hub.raiseApproval("login", permission("login", drew, "of-drew"), { participantId: drew.id });
      await hub.raiseApproval("login", permission("login", MAIN, "command", "echo @drew"), { participantId: MAIN.id });
      await hub.raiseApproval("old-login", permission("old-login", MAIN, "old-card"), { participantId: MAIN.id });
    }
  }, async ({ phone }) => {
    await eventually(async () => {
      const { last } = (await phone.chats.sections()).flatMap(({ chats }) => chats).find(({ title }) => title === "Noted chat");
      assert.match(last, /Created artifact/i);
      assert.doesNotMatch(last, /@/);
    });
    await phone.openChat("Login page");
    await phone.chat.says("Stopped before it returned a response.");
    await eventually(async () => assert.deepEqual((await phone.cards.waiting()).map(({ who }) => who).sort(), ["", "", "Restyle the button"]));
    const cards = await phone.cards.waiting();
    const command = cards.find(({ title, says }) => says.includes("echo @drew"));
    assert.ok(command, "what is asked is never reworded");
    const says = [...(await phone.chat.messages()).flatMap(({ who, words }) => [words, who]), ...await phone.spoken(), ...cards.filter((card) => card !== command).map((card) => card.says)].join("\n");
    assert.doesNotMatch(says, /@|\b(drew|ana)\b|main session|led by main/i);
    assert.match(says, /^Revised/m);
    assert.match(says, /gpt-5\.5 High\s*,\s*gpt-5\.5/, "an Accord's members go by the model they run on");
    await phone.sessions.unfold("I asked for help.");
    await eventually(async () => assert.deepEqual((await phone.sessions.work("I asked for help.")).tasks.map(({ title, result }) => [title, result]), [["Restyle the button",
      "“Restyle the button” run failed before a response was produced: “Restyle the button” belongs to another machine; no local session was started."]]));

    await phone.goToChats();
    await phone.openChat("Old login page");
    await phone.chat.says("@main stopped before it returned a response.");
    assert.match((await eventually(() => phone.cards.read("npm test"))).says, /@main/);
  });
});

test("SESS-16: a card names its member by the title kept for it, by Agent when it has none", () => {
  const titled = member("drew", { kind: "codex-cli", taskTitle: "Fix the footer" });
  const untitled = member("ana");
  const named = member("lee", { taskTitle: "First, ask @main (with the tool)" });
  return inChat("Footer", async (hub) => {
    await hub.createChat("footer", ledByMain("Footer", [titled, untitled, named], [mine("u", 30, "Fix the footer"), reply("r", 29, MAIN, "I've asked @lee, who will relay it to @drew.", { sourceMessageId: "u", workedMs: 3_000 })]));
    for (const one of [titled, untitled, named]) await hub.raiseApproval("footer", permission("footer", one, `of-${one.handle}`), { participantId: one.id });
  }, async ({ phone }) => {
    const waiting = await eventually(async () => {
      const cards = await phone.cards.waiting();
      assert.equal(cards.length, 3);
      return cards;
    });
    assert.deepEqual(waiting.map(({ who }) => who).sort(), ["Agent", "First, ask main (with the tool)", "Fix the footer"]);
    for (const { says } of waiting) assert.doesNotMatch(says, /@|\b(drew|ana|lee)\b/i);
    assert.equal((await phone.chat.message("who will relay")).words, "I've asked First, ask main (with the tool), who will relay it to Fix the footer.");
    assert.deepEqual((await phone.replies.chips("who will relay")).map(({ says }) => says), ["First, ask main (with the tool)", "Fix the footer"]);
  });
});
