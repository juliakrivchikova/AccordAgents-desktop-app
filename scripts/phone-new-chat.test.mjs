/** New chat on the phone: a chat started there is made as the computer would make it, from what the computer offers. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { eventually, member, minutesAgo, reads, stays, toNewChat, withPhone, writes } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");
const { chatAccessOptions, selectedChatAccessOption } = require("../dist/main/shared/chatAccessModes.js");
const PICTURE = path.join(import.meta.dirname, "../src/renderer/assets/grok-logo.png");

const DREW = member("drew");
const SITE = { path: "/Users/u/site", label: "site" };
const API = { path: "/Users/u/api", label: "api" };
const ASSISTANT = { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" };
const MAIN = { id: "main-session", handle: "main", roleConfigId: "main-session", kind: "codex-cli", agentMode: "default",
  permissions: { repoRead: true, workspaceWrite: false, webAccess: false, requestParticipants: "allow", requestCompaction: "ask", manageRolesParticipants: "allow", shell: { enabled: false, rules: [] } } };
const LOW_HIGH = [{ id: "low", label: "Low" }, { id: "high", label: "High" }];
const ROLES = { "software-engineer": "Engineer", administrator: "Chat Assistant", "main-session": "Main session" };

/** A member saved on the computer, as its New chat offers it. */
const saved = (handle, uses, extra = {}, offer = {}) => ({ configId: `c-${handle}`, uses, participant: member(handle, { id: `t-${handle}`, participantConfigId: `c-${handle}`, ...extra }), ...offer });
const machine = (machineId, name) => {
  const { originId, publicKeyDerBase64 } = createDeviceIdentity(minutesAgo(0));
  return { deviceId: originId, publicKeyDerBase64, role: "machine", name, machineId };
};
const publish = (hub, newChat) => hub.publishCatalog({ roles: ROLES, newChat });

/** The scenario starts on New chat, once what this computer offers is there. */
const onNewChat = ({ offer, machines = [], seed }, scenario) => withPhone({
  hub: { rosterDevices: machines },
  async seed(hub) {
    await hub.createChat("conv-old", { title: "Old", participants: [DREW], createdAt: minutesAgo(9) });
    await publish(hub, offer);
    await seed?.(hub);
  }
}, async (all) => {
  await all.phone.newChat.open();
  await offerRead(all.phone);
  await scenario(all);
});

const says = (phone, what, expected, why) => eventually(async () => assert.deepEqual((await phone.newChat.read())[what], expected, why));
/** The offer is on the screen: who takes the chat is said on it. */
const offerRead = (phone) => eventually(async () => {
  const { members, model } = await phone.newChat.read();
  assert.ok(model || /: ./.test(members), "the computer's offer is still being read");
});
const reopen = async (phone) => {
  await phone.back();
  await phone.newChat.open();
};
const chooseProject = async (phone, label) => {
  await phone.newChat.openProjects();
  await phone.newChat.choose(label);
  await says(phone, "project", label);
};
/** What the opened list offers; a heading drawn in capitals is that heading all the same. */
const offered = async (phone) => (await phone.newChat.choices()).map((choice) => ({ ...choice, under: choice.under[0] + choice.under.slice(1).toLowerCase() }));
const under = async (phone, heading) => (await offered(phone)).filter((choice) => choice.under === heading);
/** What is chosen under each heading of the opened list. */
const chosen = async (phone) => Object.fromEntries((await offered(phone)).filter((choice) => choice.chosen).map(({ under: heading, label }) => [heading, label]));
const chosenIs = (phone, expected, why) => eventually(async () => {
  const now = await chosen(phone);
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((heading) => [heading, now[heading]])), expected, why);
});
/** The chat of this title on the server, once its first message is there too. */
const made = (hub, title) => eventually(async () => {
  const listed = (await hub.storage.listConversations()).find((summary) => summary.title === title);
  assert.ok(listed, `no chat "${title}" on the server`);
  const chat = await hub.storage.getConversation(listed.id);
  const first = chat.messages.find(({ role }) => role === "user");
  assert.ok(first, "its first message is not there yet");
  return { ...chat, id: listed.id, first };
});
const titlesOnServer = async (hub) => (await hub.storage.listConversations()).map(({ title }) => title).sort();
const opened = async (phone, title) => {
  await phone.shows("chat");
  await eventually(async () => assert.equal(await phone.chat.title(), title));
};
const listed = async (phone) => (await phone.chats.sections()).find(({ name }) => name === "Recents").chats.map(({ title }) => title);

const CLASSIC = {
  projects: [SITE, API], defaultProject: SITE.path, assistant: ASSISTANT,
  members: [saved("gera", 1, { kind: "codex-cli" }), saved("drew", 4), saved("cass", 0, {}, { unavailable: "QA: Claude Code is not signed in." }),
    // It runs on a cloud machine that has only the api project.
    saved("cloudy", 0, { cloudRun: {} }, { machineId: "m-cloud", projects: [API.path] })]
};

test("NEW-1: a chat starts in the project chosen, with the members chosen or named, its picture and the member asked, as the computer would start it", () => onNewChat({
  offer: CLASSIC, machines: [machine("m-cloud", "Cloud run")]
}, async ({ phone, hub }) => {
  const start = await phone.newChat.read();
  assert.deepEqual([start.project, start.members, start.note, start.canGo], ["site", "Members: Chat Assistant", "", false]);
  assert.equal(await phone.newChat.choices(), undefined, "its lists are closed until asked for");
  await phone.newChat.openProjects();
  await eventually(async () => assert.deepEqual((await phone.newChat.choices()).map(({ label, about, chosen: on }) => [label, about, on]),
    [["site", "~/site", true], ["api", "~/api", false], ["No project", "The chat works without project files", false]]));
  await phone.newChat.closeChoices();

  await phone.newChat.openMembers();
  await eventually(async () => assert.deepEqual((await phone.newChat.choices()).map(({ label, chosen: on, off }) => [label, on, off]),
    [["Chat Assistant", true, true], ["@drew", false, false], ["@gera", false, false], ["@cass", false, true]], "the Assistant first and always in, then the most used; one that cannot be added now is off"));
  assert.match((await phone.newChat.choices())[3].about, /QA: Claude Code is not signed in\.$/, "and says why");
  await phone.newChat.choose("@gera");
  await phone.newChat.closeChoices();
  await says(phone, "members", "Members: Chat Assistant, @gera");
  await chooseProject(phone, "api");
  await phone.newChat.attach(PICTURE);
  await says(phone, "attached", 1);
  await phone.newChat.type("@drew start with the login page");
  await phone.newChat.start();
  await opened(phone, "start with the login page");

  const chat = await made(hub, "start with the login page");
  const members = chat.metadata.participants;
  assert.equal(chat.repoPath, API.path);
  assert.deepEqual(members.map(({ handle }) => handle), ["assistant", "gera", "drew"], "the Assistant, then those chosen or named as the computer saved them");
  assert.ok(members.every(({ id }) => !id.startsWith("t-")), "each with an id of its own");
  assert.equal(chat.messages[0].content, "Chat started.\nMembers:\n- User\n- @assistant\n- @gera\n- @drew");
  assert.deepEqual(chat.first.metadata.deliveryTargets, [members[2].id]);
  const pictures = chat.first.metadata.imageAttachments;
  assert.deepEqual(pictures.map(({ filename }) => filename), ["grok-logo.png"]);
  assert.ok(pictures[0].hubBlob, "held by the server, where the computer reads it");
  await phone.goToChats();
  await hub.quiet();
  await eventually(async () => assert.deepEqual(await listed(phone), ["start with the login page", "Old"], "once, though both the phone and the server know it"));
  await phone.newChat.open();
  await eventually(async () => {
    const { words, attached, members: picked } = await phone.newChat.read();
    assert.deepEqual([words, attached, picked], ["", 0, "Members: Chat Assistant"], "the next one starts empty");
  });
}));

test("NEW-1, a picture alone: it is enough to start a chat, named after it, for the Chat Assistant", () => onNewChat({ offer: CLASSIC }, async ({ phone, hub }) => {
  await phone.newChat.attach(PICTURE);
  await says(phone, "canGo", true);
  await phone.newChat.takeOff("grok-logo.png");
  await eventually(async () => {
    const { attached, canGo } = await phone.newChat.read();
    assert.deepEqual([attached, canGo], [0, false], "taken off again, there is nothing to start");
  });
  await phone.newChat.attach(PICTURE);
  await says(phone, "canGo", true);
  await phone.newChat.start();
  await opened(phone, "Image: grok-logo.png");
  const { first, metadata } = await made(hub, "Image: grok-logo.png");
  assert.equal(first.content, "");
  assert.equal(first.metadata.imageAttachments.length, 1);
  assert.ok(first.metadata.imageAttachments[0].hubBlob);
  assert.deepEqual(first.metadata.deliveryTargets, [metadata.participants.find(({ handle }) => handle === "assistant").id]);
}));

test("NEW-1, a start that fails: it says why, leaves no chat behind and keeps what she wrote while it still can be started", () => onNewChat({ offer: CLASSIC }, async ({ phone, hub, gate }) => {
  await phone.newChat.type("@cass have a look");
  await phone.newChat.start();
  await says(phone, "note", "QA: Claude Code is not signed in.", "a member named that cannot be added now stops it with its reason");

  const freeStorage = await phone.fillStorage("QA: the phone's storage is full");
  await phone.newChat.type("this one fails");
  await phone.newChat.start();
  await says(phone, "note", "Could not start the chat: QA: the phone's storage is full");
  const { words, canGo } = await phone.newChat.read();
  assert.deepEqual([words, canGo], ["this one fails", true], "it can be tried again");
  await freeStorage();
  await phone.back();
  assert.deepEqual(await listed(phone), ["Old"]);
  await phone.newChat.open();
  await offerRead(phone);

  gate.turnDown(writes("conversation.create"), "QA: not this one");
  await phone.newChat.type("refused chat");
  await phone.newChat.start();
  await phone.shows("chat");
  await eventually(async () => assert.equal((await phone.chat.message("refused chat")).mark, "Not taken by your server: The chat was not created: QA: not this one"));
  await phone.goToChats();
  await eventually(async () => assert.deepEqual(await listed(phone), ["Old"], "a chat the server did not take is in no list"));
  assert.deepEqual(await titlesOnServer(hub), ["Old"]);
}));

test("NEW-1, a member on a cloud machine: offered only for a project its machine has, and asked there with no computer in between", () => onNewChat({
  offer: CLASSIC, machines: [machine("m-cloud", "Cloud run")]
}, async ({ phone, hub }) => {
  const cloudy = async () => {
    await phone.newChat.openMembers();
    const choices = await eventually(async () => {
      const read = await phone.newChat.choices();
      assert.ok(read?.length);
      return read;
    });
    await phone.newChat.closeChoices();
    return choices.find(({ label }) => label === "@cloudy");
  };
  assert.equal(await cloudy(), undefined, "its machine does not have this project");
  await chooseProject(phone, "api");
  assert.match((await cloudy()).about, /Cloud run$/, "said to run on its machine, by its name");
  await phone.newChat.openMembers();
  await phone.newChat.choose("@cloudy");
  await phone.newChat.closeChoices();
  await says(phone, "members", "Members: Chat Assistant, @cloudy");
  await chooseProject(phone, "site");
  await says(phone, "members", "Members: Chat Assistant", "another project takes it out");
  await chooseProject(phone, "No project");
  assert.ok(await cloudy(), "a chat without a project can have it");

  await chooseProject(phone, "site");
  await phone.newChat.type("@cloudy check the deploy");
  await phone.newChat.start();
  await says(phone, "note", "@cloudy runs on Cloud run, which does not have this project. Choose a project it has, or No project.");
  await chooseProject(phone, "api");
  await phone.newChat.type("@clo");
  await says(phone, "offers", ["@cloudy"]);
  await phone.newChat.pick("@cloudy");
  await says(phone, "words", "@cloudy ");
  await says(phone, "members", "Members: Chat Assistant, @cloudy", "picked, it is in the chat");
  await says(phone, "offers", []);
  await phone.newChat.type("@cloudy check the deploy");
  await phone.newChat.start();
  await opened(phone, "check the deploy");

  const chat = await made(hub, "check the deploy");
  const asked = chat.metadata.participants.find(({ handle }) => handle === "cloudy");
  assert.deepEqual([chat.repoPath, asked.homeMachineId, chat.first.metadata.deliveryTargets], [API.path, "m-cloud", [asked.id]]);
  const turns = await hub.storage.hubOps().turnsFor(chat.id, [chat.first.id]);
  assert.deepEqual(turns.map(({ participantId, state }) => [participantId, state]), [[asked.id, "requested"]]);
}));

test("NEW-1, the saved CLI is not ready: it says which one runs the chat instead, and the chat can start", () => {
  const assistantNote = "The Assistant uses Codex in this chat: Claude Code, your saved choice, needs sign-in.";
  return onNewChat({ offer: { projects: [], assistant: ASSISTANT, members: [], assistantNote } }, async ({ phone }) => {
    await phone.newChat.type("hello");
    await says(phone, "canGo", true);
    await says(phone, "note", assistantNote);
  });
});

test("NEW-2: in the sessions view New chat has no members but the provider, model, effort and mode of who takes it, and the chat is made with that session alone", () => {
  const efforts = [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }, { id: "high", label: "High" }];
  const note = "Codex runs this chat: Claude Code, your saved choice, needs sign-in.";
  return onNewChat({ offer: {
    projects: [], mainSession: MAIN, assistant: MAIN, members: [saved("drew", 4)], assistantNote: note, cliModes: { machines: {} },
    mainSessionProviders: [
      { kind: "claude-code", label: "Claude Code", defaultModelLabel: "Opus 5.5", models: [{ id: "haiku", label: "Haiku 5.5" }], efforts },
      { kind: "claude-code", hostId: "zai", hostLabel: "Z.ai GLM", hostVendor: "zai", label: "Z.ai GLM", defaultModelLabel: "GLM-5.3", models: [], efforts },
      { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-5.5", models: [{ id: "gpt-5.5-mini", label: "GPT-5.5 mini" }], efforts }
    ]
  } }, async ({ phone, hub }) => {
    const first = await phone.newChat.read();
    assert.deepEqual([first.members, first.model, first.provider, first.note], [undefined, "GPT-5.5", "codex-cli", note]);
    assert.doesNotMatch(await phone.words(), /members?\b/i);
    /** The modes of a CLI are its own, in the computer's words. */
    const modes = (kind) => chatAccessOptions(kind).map(({ label, detail }) => [label, detail]);
    const offeredModes = async (heading) => (await under(phone, heading)).map(({ label, about }) => [label, about]);

    await phone.newChat.openModel();
    await chosenIs(phone, { Provider: "Codex", Model: "GPT-5.5", Effort: "Default", Permissions: "Ask for approval", "Plan mode": "Off", "Runs on": undefined }, "no machine, so nothing to choose where it runs");
    assert.deepEqual(await offeredModes("Permissions"), modes("codex-cli"));
    assert.deepEqual((await under(phone, "Permissions")).map(({ label }) => label), ["Ask for approval", "Approve for me", "Full Access"]);
    assert.deepEqual((await under(phone, "Provider")).map(({ label }) => label), ["Claude Code", "Z.ai GLM", "Codex"]);
    await phone.newChat.choose("On");
    await chosenIs(phone, { "Plan mode": "On", Permissions: "Ask for approval" });
    await phone.newChat.choose("Claude Code");
    await says(phone, "model", "Opus 5.5");
    await says(phone, "note", "", "what was said about Codex does not concern a chat on Claude Code");
    await phone.newChat.closeChoices();
    await reopen(phone);
    await says(phone, "model", "GPT-5.5", "left without sending, the choice is gone");

    await phone.newChat.openModel();
    await phone.newChat.choose("Claude Code");
    await chosenIs(phone, { Provider: "Claude Code", Model: "Opus 5.5", Effort: "Default", "Permission mode": "Manual", "Plan mode": undefined });
    assert.deepEqual((await under(phone, "Model")).map(({ label, about }) => [label, about]), [["Opus 5.5", "Default"], ["Haiku 5.5", ""]]);
    assert.deepEqual(await offeredModes("Permission mode"), modes("claude-code"));
    assert.deepEqual((await under(phone, "Permission mode")).map(({ label }) => label), ["Manual", "Accept edits", "Plan", "Auto", "Bypass permissions"]);
    await phone.newChat.choose("Haiku 5.5");
    await phone.newChat.choose("Low");
    await phone.newChat.choose("Accept edits");
    await chosenIs(phone, { Provider: "Claude Code", Model: "Haiku 5.5", Effort: "Low", "Permission mode": "Accept edits" });
    await phone.newChat.closeChoices();
    await says(phone, "model", "Haiku 5.5 Low");

    await phone.newChat.type("@dr");
    await stays(300, "a list of members would open a moment after the letters", async () => assert.deepEqual((await phone.newChat.read()).offers, []));
    await phone.newChat.type("Plan the release with @drew");
    await phone.newChat.start();
    await phone.shows("chat");
    await eventually(async () => assert.equal(await phone.titleMenu.canOpen(), true, "opened in the sessions view"));
    const { metadata } = await made(hub, "Plan the release with @drew");
    assert.equal(metadata.participants.length, 1, "alone: a member named in the text is not added");
    const [main] = metadata.participants;
    assert.notEqual(main.id, MAIN.id, "with an id of its own");
    assert.deepEqual([main.roleConfigId, main.kind, main.model, main.reasoningEffort, main.hostId, main.homeMachineId], ["main-session", "claude-code", "haiku", "low", undefined, undefined]);
    assert.deepEqual([main.agentMode, main.permissions.workspaceWrite, main.permissions.cliApprovals, main.permissions.requestParticipants], ["default", true, true, "allow"]);
    assert.deepEqual([metadata.mainSessionParticipantId, metadata.chatView], [main.id, "sessions"]);
  });
});

test("NEW-2, a computer that offers no models: New chat names the provider alone", () => {
  const mainSession = { id: "t-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" };
  return onNewChat({ offer: { projects: [], assistant: mainSession, mainSession, members: [saved("drew", 1)] } }, async ({ phone, hub }) => {
    const { members, model, provider } = await phone.newChat.read();
    assert.deepEqual([members, model, provider], [undefined, "Claude Code", "claude-code"]);
    assert.doesNotMatch(await phone.words(), /Assistant|members?\b/i);
    await phone.newChat.type("Plan the release");
    await phone.newChat.start();
    const { metadata, first } = await made(hub, "Plan the release");
    assert.deepEqual(metadata.participants.map(({ roleConfigId, kind }) => [roleConfigId, kind]), [["main-session", "claude-code"]]);
    assert.deepEqual([first.metadata.deliveryTargets, metadata.chatView], [[metadata.participants[0].id], "sessions"]);
  });
});

test("NEW-3: the session runs on the machine chosen, held to the projects and the program that machine has", () => onNewChat({
  machines: [machine("m-box", "Cloud box")],
  offer: {
    projects: [SITE, API], defaultProject: SITE.path, mainSession: MAIN, assistant: MAIN,
    members: [saved("boxy", 0, { kind: "codex-cli" }, { machineId: "m-box", projects: [API.path] })],
    mainSessionProviders: [
      { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-5.5", models: [], efforts: LOW_HIGH },
      { kind: "claude-code", hostId: "zai", hostLabel: "Z.ai GLM", hostVendor: "zai", label: "Z.ai GLM", defaultModelLabel: "GLM-5.3", models: [], efforts: LOW_HIGH }
    ],
    // The machine's program is from before Codex's Full Access and Plan mode.
    cliModes: { machines: { "m-box": false } }
  }
}, async ({ phone, hub }) => {
  const runsOn = async () => (await under(phone, "Runs on")).map(({ label, about, chosen: on, off }) => [label, about, on, off]);
  const codexModes = async () => [(await under(phone, "Permissions")).some(({ label }) => label === "Full Access"), (await under(phone, "Plan mode")).length > 0];
  await phone.newChat.openModel();
  await eventually(async () => assert.deepEqual(await runsOn(), [["This computer", "", true, false], ["Cloud box", "Does not have this project", false, false]]));
  assert.deepEqual(await codexModes(), [true, true]);
  await phone.newChat.choose("Cloud box");
  await chosenIs(phone, { "Runs on": "Cloud box" });
  assert.deepEqual(await codexModes(), [false, false], "what the machine's program cannot do is not offered");

  await phone.newChat.choose("Z.ai GLM");
  await chosenIs(phone, { Provider: "Z.ai GLM", "Runs on": "This computer" });
  assert.ok(await (async () => (await runsOn()).every(([label, , , off]) => label === "This computer" || off))(), "an added provider runs on the computer only");
  await phone.newChat.choose("Codex");
  await phone.newChat.choose("Cloud box");
  await chosenIs(phone, { Provider: "Codex", "Runs on": "Cloud box" });
  await phone.newChat.closeChoices();

  await phone.newChat.type("Check the login page");
  await phone.newChat.start();
  await says(phone, "note", "Cloud box does not have this project. Choose a project it has, No project, or This computer.");
  assert.deepEqual(await titlesOnServer(hub), ["Old"]);
  await chooseProject(phone, "api");
  await phone.newChat.start();
  const { repoPath, metadata: { participants: [main] } } = await made(hub, "Check the login page");
  assert.deepEqual([main.roleConfigId, main.homeMachineId, main.permissions.cliApprovals, main.permissions.workspaceWrite, repoPath], ["main-session", "m-box", true, true, API.path]);
}));

test("NEW-4: the session starts in the mode, model and effort her own CLI starts in where it runs, and Full Access asks Codex's question first", () => onNewChat({
  machines: [machine("m-box", "Cloud box")],
  offer: {
    projects: [API], defaultProject: API.path, mainSession: MAIN, assistant: MAIN, cliModes: { machines: { "m-box": true } },
    members: [saved("boxy", 0, { kind: "codex-cli" }, { machineId: "m-box", projects: [API.path] })],
    mainSessionProviders: [{ kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-5.6-Luna", models: [{ id: "gpt-6-luna", label: "GPT-6-Luna" }], efforts: LOW_HIGH, start: { access: "auto-review", reasoningEffort: "low" } }],
    cliStart: { machines: { "m-box": { "codex-cli": { access: "read-only", model: "gpt-5.5", modelLabel: "GPT-5.5" } } } }
  }
}, async ({ phone, hub }) => {
  await says(phone, "model", "GPT-5.6-Luna Low");
  await phone.newChat.openModel();
  await chosenIs(phone, { Permissions: "Approve for me", Effort: "Default", "Runs on": "This computer" });
  assert.deepEqual((await under(phone, "Effort"))[0].about, "Low", "what the default is");
  await phone.newChat.choose("Cloud box");
  await chosenIs(phone, { Permissions: "Read Only", "Runs on": "Cloud box" }, "the machine's CLI reads a config of its own");
  await says(phone, "model", "GPT-5.5");
  await phone.newChat.choose("This computer");
  await chosenIs(phone, { Permissions: "Approve for me", "Runs on": "This computer" });

  await phone.newChat.choose("Full Access");
  await eventually(async () => assert.deepEqual(await phone.newChat.question(), {
    title: "Enable full access?",
    body: "When Codex runs with full access, it can edit any file on your computer and run commands with network, without your approval. Exercise caution when enabling full access. This significantly increases the risk of data loss, leaks, or unexpected behavior.",
    answers: [{ label: "Yes, continue anyway", about: "Apply full access for this session" }, { label: "Cancel", about: "Go back without enabling full access" }]
  }));
  assert.deepEqual(await phone.newChat.choices(), [], "nothing else can be chosen until it is answered");
  await phone.newChat.answer("Cancel");
  await chosenIs(phone, { Permissions: "Approve for me" });
  await phone.newChat.choose("Full Access");
  await phone.newChat.answer("Yes, continue anyway");
  await chosenIs(phone, { Permissions: "Full Access" });
  await phone.newChat.closeChoices();
  await phone.newChat.type("Check the api");
  await phone.newChat.start();
  const { metadata: { participants: [main] } } = await made(hub, "Check the api");
  assert.deepEqual([main.homeMachineId, main.agentMode, main.permissions.cliApprovals, main.model], [undefined, "full-access", true, undefined]);
  assert.equal(selectedChatAccessOption(main.kind, main.agentMode, main.permissions)?.label, "Full Access");
}));

test("NEW-5: New chat starts from the computer's Settings for new chats, and what she chooses there is that chat's only", () => {
  const mainSession = { ...MAIN, model: "gpt-6-luna", reasoningEffort: "high", homeMachineId: "m-box", agentMode: "auto",
    permissions: { repoRead: true, workspaceWrite: false, webAccess: false, requestParticipants: "allow", requestCompaction: "allow", shell: { enabled: false, rules: [] }, cliApprovals: true } };
  return onNewChat({ machines: [machine("m-box", "Cloud box")], offer: {
    projects: [API], defaultProject: API.path, mainSession, assistant: mainSession, cliModes: { machines: { "m-box": true } },
    members: [saved("boxy", 0, { kind: "codex-cli" }, { machineId: "m-box", projects: [API.path] })],
    mainSessionProviders: [
      { kind: "codex-cli", label: "Codex", defaultModelLabel: "GPT-5.6-Luna", models: [{ id: "gpt-6-luna", label: "GPT-6-Luna" }], efforts: LOW_HIGH, start: { access: "workspace-write" } },
      { kind: "claude-code", label: "Claude Code", defaultModelLabel: "Opus 5.5", models: [{ id: "haiku", label: "Haiku 5.5" }], efforts: LOW_HIGH }
    ]
  } }, async ({ phone, hub }) => {
    const fromSettings = { Provider: "Codex", Model: "GPT-6-Luna", Effort: "High", Permissions: "Approve for me", "Runs on": "Cloud box" };
    await says(phone, "model", "GPT-6-Luna High");
    await phone.newChat.openModel();
    await chosenIs(phone, fromSettings);
    await phone.newChat.choose("Claude Code");
    await chosenIs(phone, { Provider: "Claude Code", Model: "Opus 5.5", Effort: "Default", "Permission mode": "Manual", "Runs on": "Cloud box" }, "another provider starts from its own, where it runs stays");
    await phone.newChat.choose("Codex");
    await chosenIs(phone, fromSettings, "back on it, Settings again");
    await phone.newChat.choose("GPT-5.6-Luna");
    await phone.newChat.choose("Low");
    await chosenIs(phone, { ...fromSettings, Model: "GPT-5.6-Luna", Effort: "Low" }, "the CLI's own model stays chosen over Settings'");
    await phone.newChat.closeChoices();
    await phone.newChat.type("Check the login page");
    await phone.newChat.start();
    const { metadata: { participants: [main], chatView } } = await made(hub, "Check the login page");
    assert.deepEqual([main.kind, main.model, main.reasoningEffort, main.agentMode, main.permissions.cliApprovals, main.homeMachineId, main.permissions.requestCompaction, chatView],
      ["codex-cli", undefined, "low", "auto", true, "m-box", "allow", "sessions"]);
  });
});

test("NEW-6: the @ list offers every member, the most used first, and a finger scrolls it to the last", () => {
  const handles = ["drew", "taylor", "alex-manager", "gera", "alex-codex-qa-lead", "maya-design", "sam-product", "stephan", "remote-claude", "victor"];
  const members = handles.map((handle, index) => saved(handle, handles.length - index - 1, ...(handle === "victor" ? [{ cloudRun: {} }, { machineId: "m-cloud", projects: [SITE.path] }] : [])));
  return onNewChat({ machines: [machine("m-cloud", "Cloud run")], offer: {
    projects: [SITE], defaultProject: SITE.path, assistant: ASSISTANT, members: [...members, saved("cass", 0, {}, { unavailable: "QA: Claude Code is not signed in." })]
  } }, async ({ phone, page }) => {
    const { newChat } = phone;
    await newChat.type("@");
    await says(phone, "offers", ["Chat Assistant", ...handles.map((handle) => `@${handle}`)], "all but the one that cannot be added now");
    assert.equal(await newChat.offerInSight("@victor"), false, "more than fits");
    await newChat.dragOffers("@alex-codex-qa-lead", -300);
    await eventually(async () => assert.equal(await newChat.offerInSight("@victor"), true));
    const { words, members: chip } = await newChat.read();
    assert.deepEqual([words, chip, await newChat.writing()], ["@", "Members: Chat Assistant", true], "a drag picks nobody and keeps the keyboard");
    await page.key("Shift", { code: 16 });
    await stays(300, "a key redraws the list a moment later", async () => assert.equal(await newChat.offerInSight("@victor"), true));
    await newChat.pick("@victor");
    await says(phone, "words", "@victor ");
    await says(phone, "members", "Members: Chat Assistant, @victor");
    await says(phone, "offers", []);

    await newChat.type("@victor and @");
    await eventually(async () => assert.equal(await newChat.offerInSight("Chat Assistant"), true, "opened again, it starts at its top"));
    await newChat.dragOffers("@alex-codex-qa-lead", -300);
    await eventually(async () => assert.equal(await newChat.offerInSight("Chat Assistant"), false));
    await page.typeOn("a");
    await eventually(async () => {
      assert.equal((await newChat.read()).offers[0], "Chat Assistant");
      assert.equal(await newChat.offerInSight("Chat Assistant"), true, "narrowed, it starts at the first match");
    });
  });
});

test("NEW-7: a classic New chat names the session that leads by its provider, never as a main session", () => {
  const lead = { id: "t-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" };
  const offer = (mainSession) => ({ projects: [], assistant: mainSession, mainSession, defaultChatView: "classic", members: [saved("drew", 1)] });
  return onNewChat({ offer: offer(lead) }, async ({ phone, hub }) => {
    await says(phone, "members", "Members: Claude Code");
    await phone.newChat.openMembers();
    await eventually(async () => assert.deepEqual((await phone.newChat.choices()).map(({ label }) => label), ["Claude Code", "@drew"]));
    assert.match((await phone.newChat.choices())[0].about, /^@main\b/);
    assert.doesNotMatch(await phone.words(), /main session/i);
    await phone.newChat.closeChoices();
    for (const [mainSession, name] of [[{ ...lead, hostId: "zai", hostLabel: "Z.ai GLM", hostVendor: "zai" }, "Z.ai GLM"], [{ ...lead, kind: "gemini-cli" }, "Antigravity"]]) {
      await publish(hub, offer(mainSession));
      await reopen(phone);
      await says(phone, "members", `Members: ${name}`);
    }
  });
});

/** The offer whose default project carries this name: the name on the screen says which offer was read. */
const offerNamed = (label) => ({ projects: [{ path: `/Users/u/${label}`, label }], defaultProject: `/Users/u/${label}`, assistant: ASSISTANT, members: [saved("drew", 1)] });
const cannotReach = (phone) => eventually(async () => assert.match((await phone.newChat.read()).note, /^Could not reach your server/));
const readAgain = async (phone, label, options) => {
  await eventually(async () => {
    const { project, note } = await phone.newChat.read();
    assert.deepEqual([project, note], [label, ""]);
  }, options);
};

test("NEW-8: an offer that could not be read is read again by itself and at once when the phone is back, but not after a refusal nor behind another screen", () => onNewChat({ offer: offerNamed("site") }, async ({ phone, hub, gate }) => {
  const tries = (name = "new-chat") => hub.requests.filter(reads(name)).length;
  const startsAnew = async () => {
    await phone.relaunch();
    await toNewChat(phone);
  };
  // The new app keeps the last offer usable while it reads it again: only a start of the app has none.
  const opensWithoutOne = startsAnew;
  let answersAgain = gate.drop(reads("new-chat"));
  await startsAnew();
  await cannotReach(phone);
  const failed = await phone.newChat.read();
  assert.doesNotMatch(failed.note, /could not be reached/, "said once");
  await phone.newChat.type("typed while offline");
  await says(phone, "canGo", false);
  answersAgain();
  await readAgain(phone, "site");
  await says(phone, "words", "typed while offline");
  await phone.newChat.type("");

  answersAgain = gate.drop(reads("new-chat"));
  await opensWithoutOne();
  await cannotReach(phone);
  answersAgain();
  await phone.loseSignal();
  await phone.findSignal();
  await readAgain(phone, "site", { timeoutMs: 3_000 });

  answersAgain = gate.refuse(reads("new-chat"), 503, "QA");
  await opensWithoutOne();
  await cannotReach(phone);
  const once = tries();
  await eventually(() => assert.ok(tries() > once, "a server error is tried again"));
  answersAgain();
  await readAgain(phone, "site", { timeoutMs: 25_000 });

  answersAgain = gate.refuse(reads("new-chat"), 404, "Not found.");
  await opensWithoutOne();
  await says(phone, "note", "Your server does not start chats from the phone yet. It will once AccordAgents on your computer has updated.");
  await says(phone, "canGo", false);
  const refused = tries();
  await stays(6_000, "a read that failed is tried again after 5 seconds: one that was refused must not be", () => assert.equal(tries(), refused));
  answersAgain();

  answersAgain = gate.drop(reads("new-chat"));
  await opensWithoutOne();
  await cannotReach(phone);
  await phone.openChat("Old");
  const left = tries();
  const listReads = tries("chats");
  answersAgain();
  await phone.loseSignal();
  await phone.findSignal();
  await eventually(() => assert.ok(tries("chats") > listReads, "the phone is back and reads its chats"));
  await stays(500, "New chat would be read right after the chats", async () => {
    assert.equal(await phone.screen(), "chat");
    assert.equal(tries(), left);
  });
}));

test("NEW-8, left lying: an offer over five minutes old is read again on coming back, unless something on New chat was touched", () => onNewChat({ offer: offerNamed("site") }, async ({ phone, hub }) => {
  const comesBackAfter = async (minutes) => {
    await phone.putAway();
    await phone.minutesPass(minutes);
    const before = hub.requests.filter(reads("chats")).length;
    await phone.comeBack();
    await eventually(() => assert.ok(hub.requests.filter(reads("chats")).length > before));
  };
  await says(phone, "project", "site");
  await publish(hub, offerNamed("api"));
  await comesBackAfter(6);
  await says(phone, "project", "api");
  await phone.newChat.type("a first message");
  await publish(hub, offerNamed("web"));
  await comesBackAfter(20);
  await stays(1_500, "the offer would be read right after the chats", async () => {
    const { project, words } = await phone.newChat.read();
    assert.deepEqual([project, words], ["api", "a first message"]);
  });
}));
