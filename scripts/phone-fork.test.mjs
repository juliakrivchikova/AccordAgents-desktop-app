/** Fork to new chat on the phone: a member's session goes on in a chat of its own, made as the computer makes it. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { eventually, member, minutesAgo, reads, SLOW_ANSWERS, slowAnswers, stays, withPhone, writes } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");

const MAKES = "A new chat that starts from a copy of this session";
const rights = (patch = {}) => ({ repoRead: true, workspaceWrite: false, webAccess: false, requestParticipants: "ask", requestCompaction: "ask", shell: { enabled: false, rules: [] }, ...patch });
const MAIN = member("main", { roleConfigId: "main-session", kind: "codex-cli", model: "gpt-5.5", agentMode: "default", permissions: rights({ webAccess: true, requestParticipants: "allow" }) });
const underMain = (handle, extra) => member(handle, { delegatedByParticipantId: MAIN.id, ...extra });
// It has more rights than the main session that made it may give.
const DREW = underMain("drew", { model: "sonnet", reasoningEffort: "high", agentMode: "auto",
  permissions: rights({ workspaceWrite: true, webAccess: true, cliApprovals: true, shell: { enabled: true, rules: [{ action: "deny", match: "prefix", pattern: "git push" }] } }) });
const TAYLOR = underMain("taylor", { kind: "codex-cli" });
const SAM = underMain("sam", { kind: "gemini-cli", hostId: "gemini-key" });
const BOX = underMain("box", { homeMachineId: "m-box" });

const mine = (id, content, ago, to) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(ago), metadata: { deliveryTargets: to.map((one) => one.id) } });
const reply = (id, who, content, ago, metadata) => ({ id, role: "participant", participantId: who.id, participantLabel: `@${who.handle}`, content, status: "done", createdAt: minutesAgo(ago), metadata });
/** Written anew for each chat: its messages keep their order however long the file has been running. */
const asked = () => [mine("u1", "Fix the login page", 30, [MAIN]), reply("r1", MAIN, "I asked the members.", 29.5, { sourceMessageId: "u1", workedMs: 30_000 })];
const task = (who, prompt, replyMessageId) => ({ targetParticipantId: who.id, targetHandle: who.handle, prompt, status: replyMessageId ? "answered" : "running", createdAt: minutesAgo(28), updatedAt: minutesAgo(20), ...(replyMessageId ? { replyMessageId } : {}) });
const tasks = () => [task(DREW, "Restyle the login button", "drew-reply"), task(TAYLOR, "Run the login tests"), task(SAM, "Read the logs"), task(BOX, "Build it on the box", "box-reply")];
const worked = (items = tasks()) => [
  reply("req", MAIN, items.map(({ targetHandle, prompt }) => `@${targetHandle} ${prompt}`).join("\n"), 28, { sourceMessageId: "u1", participantRequest: {
    id: "batch-req", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
    createdAt: minutesAgo(28), updatedAt: minutesAgo(28), triggerMessageId: "u1", delegation: { start: "clean" }, items
  } }),
  // Its reply ended a turn and recorded where its session stood; what it posted later belongs to a turn still running.
  reply("drew-reply", DREW, "Restyled.", 20, { sourceMessageId: "req", workedMs: 60_000, sessionCut: { sessionId: "s-drew", at: "drew-assistant-1" } }),
  reply("drew-post", DREW, "Now the colors.", 10, { sourceMessageId: "req", appMessageSource: "app_chat_send_message" }),
  reply("box-reply", BOX, "Built.", 19, { sourceMessageId: "req" })
];
const ledByMain = { mainSessionParticipantId: MAIN.id, chatView: "sessions" };

const FORK = { judged: true, localProviders: [{ kind: "claude-code" }, { kind: "codex-cli" }], machines: { "m-box": "outdated" }, basePermissions: rights({ requestParticipants: "allow" }) };
const OFFERED_MAIN = { id: "main-session", handle: "main", roleConfigId: "main-session", behaviorRuleIds: [], kind: "codex-cli", agentMode: "default",
  permissions: rights({ requestParticipants: "allow" }), remoteExecution: "local", skipToolchainPreflight: false, autoWatch: false };
/** What the computer told the server of New chat, and of what it can fork. */
const publish = (hub, fork = FORK) => hub.publishCatalog({
  roles: { "software-engineer": "Engineer", "main-session": "Main session", administrator: "Assistant" },
  newChat: { projects: [{ path: "/Users/u/site", label: "site" }], defaultProject: "/Users/u/site", mainSession: OFFERED_MAIN, assistant: OFFERED_MAIN, defaultChatView: "sessions", members: [], ...(fork ? { fork } : {}) }
});
const forksOf = (chat) => (request) => reads("new-chat")(request) && request.query.forkOf === chat;

/** The open item says this; it can be taken only when it says what it makes. */
const forkSays = (phone, about, why) => eventually(async () => {
  const item = await phone.fork.read();
  assert.ok(item, "Fork to new chat is not offered here");
  if (about instanceof RegExp) assert.match(item.about, about, why);
  else assert.equal(item.about, about, why);
  assert.deepEqual([item.label, item.off], ["Fork to new chat", about !== MAKES]);
});
/** Opens the title's menu, reads its fork and closes it again. */
const titleForkSays = async (phone, about, why) => {
  await phone.titleMenu.toggle();
  await forkSays(phone, about, why);
  await phone.titleMenu.toggle();
  await eventually(async () => assert.equal(await phone.titleMenu.read(), undefined));
};
/** A member's own session, by its task: the tasks are under the reply that gave them, folded at first. */
const openSession = async (phone, name) => {
  if (!(await phone.sessions.work("I asked the members.")).open) await phone.sessions.unfold("I asked the members.");
  await phone.sessions.openTask(name);
};
const headed = (phone, title) => eventually(async () => assert.equal(await phone.chat.title(), title));
/** Every chat of this title on the server, whole. */
const onServer = async (hub, title) => {
  const listed = (await hub.storage.listConversations()).filter((chat) => chat.title === title);
  return Promise.all(listed.map(async ({ id }) => ({ ...await hub.storage.getConversation(id), id })));
};
/** The forked chat, once the line that starts it is there too. */
const forked = (hub, title) => eventually(async () => {
  const [chat, ...others] = await onServer(hub, title);
  assert.ok(chat?.messages.length, `no "${title}" on the server yet`);
  assert.equal(others.length, 0);
  return chat;
});
const finishedAt = async (hub, chat, id, workedMs) =>
  new Date(Date.parse((await hub.storage.getConversation(chat)).messages.find((message) => message.id === id).createdAt) + workedMs).toISOString();
const listedForks = async (phone, title) => (await phone.chats.sections()).find(({ name }) => name === "Recents").chats.filter((chat) => chat.title === title);

test("FORK-1: a session forks to a new chat from the title's menu, from the last reply she saw, and one that cannot be forked says why", () => {
  const box = createDeviceIdentity(minutesAgo(0));
  return withPhone({
    hub: { rosterDevices: [{ deviceId: box.originId, publicKeyDerBase64: box.publicKeyDerBase64, role: "machine", name: "Box", machineId: "m-box" }] },
    async seed(hub) {
      await hub.createChat("conv-main", { title: "Login page", repoPath: "/Users/u/site", participants: [MAIN, DREW, TAYLOR, SAM, BOX], createdAt: minutesAgo(31), metadata: ledByMain, messages: [...asked(), ...worked()] });
      await publish(hub);
    }
  }, async ({ phone, hub, gate }) => {
    await phone.openChat("Login page");
    await titleForkSays(phone, MAKES, "offered for the main session");
    for (const [name, why] of [
      ["Run the login tests", "It has not run yet, so it has no session to copy."],
      ["Read the logs", "Antigravity sessions on a Gemini API key cannot be forked."],
      ["Build it on the box", "Its machine runs an older program. Upgrade its runtime in Settings → Machines."]
    ]) {
      await openSession(phone, name);
      await phone.titleMenu.toggle();
      await forkSays(phone, why);
      await phone.fork.tapAnyway();
      await stays(300, "a tap that did something would show a moment later", () => forkSays(phone, why));
      await phone.titleMenu.toggle();
      await phone.back();
    }

    await openSession(phone, "Restyle the login button");
    await publish(hub, { ...FORK, localProviders: [{ kind: "claude-code", unavailable: "Claude Code requires sign-in." }, { kind: "codex-cli" }] });
    await titleForkSays(phone, "Claude Code requires sign-in.");
    await publish(hub, null);
    await titleForkSays(phone, "Your computer does not fork chats from the phone yet. Update AccordAgents on your computer.");
    await hub.publishCatalog({ roles: {} });
    await titleForkSays(phone, /^Your computer has not told your server about its projects and members yet\./);
    await publish(hub);
    const read = forksOf("conv-main");
    const options = { projects: [], members: [], assistant: OFFERED_MAIN, mainSession: OFFERED_MAIN, fork: FORK };
    for (const [act, why] of [
      [() => gate.answer(read, { type: "mobile.new-chat", options }), "Your server does not fork chats from the phone yet. It will once AccordAgents on your computer has updated."],
      [() => gate.answer(read, { type: "mobile.new-chat", options, fork: { conversationId: "conv-main", title: "Login page" } }), "That member is no longer in its chat."],
      [() => gate.refuse(read, 404, "chat_not_found"), "This chat is not on your server."],
      [() => gate.drop(read), /^Could not reach your server/]
    ]) {
      const end = act();
      await titleForkSays(phone, why);
      end();
    }

    await phone.titleMenu.toggle();
    await forkSays(phone, MAKES);
    const freeStorage = await phone.fillStorage("QA: the phone's storage is full");
    await phone.fork.take();
    await forkSays(phone, "Could not start the chat: QA: the phone's storage is full", "said where she tapped");
    await freeStorage();
    assert.equal(await phone.sendLog.offered(), undefined, "and not in the send log too");
    await phone.titleMenu.toggle();
    await phone.goToChats();
    assert.deepEqual(await listedForks(phone, "Login page (fork)"), [], "nothing is left in the list");
    assert.deepEqual(await onServer(hub, "Login page (fork)"), []);

    await phone.openChat("Login page");
    await openSession(phone, "Restyle the login button");
    await phone.titleMenu.toggle();
    await forkSays(phone, MAKES);
    await phone.fork.take();
    await headed(phone, "Login page (fork)");
    assert.deepEqual([await phone.screen(), (await phone.composer.read()).hint, await phone.chat.messages()], ["chat", "Ask anything", []], "open at once, with nothing in it");
    const chat = await forked(hub, "Login page (fork)");
    const [main, ...others] = chat.metadata.participants;
    assert.deepEqual([others.length, chat.repoPath, chat.metadata.mainSessionParticipantId, chat.metadata.chatView], [0, "/Users/u/site", main.id, "sessions"], "it leads the new chat alone, in the same project");
    assert.deepEqual([main.handle, main.roleConfigId, main.kind, main.model, main.reasoningEffort, main.agentMode, main.homeMachineId, main.avatarId],
      ["main", "main-session", "claude-code", "sonnet", "high", "default", undefined, undefined]);
    assert.deepEqual(main.permissions, { ...rights({ webAccess: true, requestParticipants: "allow", shell: { enabled: false, rules: [{ action: "deny", match: "prefix", pattern: "git push" }] } }), cliApprovals: true },
      "what it may do as it runs under its main session, never more");
    assert.deepEqual(main.forkOrigin, { conversationId: "conv-main", participantId: DREW.id, handle: "drew", conversationTitle: "Login page", kind: "claude-code",
      seen: { messageId: "drew-reply", sessionCut: { sessionId: "s-drew", at: "drew-assistant-1" }, finishedAt: await finishedAt(hub, "conv-main", "drew-reply", 60_000) } },
    "from the last reply that ended a turn, not from what a running one posted");
    assert.deepEqual(chat.messages.map(({ role, content }) => [role, content]), [["system", "Chat started.\nMembers:\n- User\n- @main"]], "nothing is sent for her: her first message makes the copy");
    assert.equal((await hub.storage.getConversation("conv-main")).metadata.participants.length, 5, "the chat it comes from is not touched");
  });
});

test("FORK-1, the screen changes under the open menu: its fork is of the session on screen, never of the one before", () => withPhone({
  async seed(hub) {
    await hub.createChat("conv-main", { title: "Login page", repoPath: "/Users/u/site", participants: [MAIN, DREW, TAYLOR, SAM, BOX], createdAt: minutesAgo(31), metadata: ledByMain, messages: [...asked(), ...worked()] });
    await publish(hub, { ...FORK, localProviders: [{ kind: "claude-code", unavailable: "Claude Code requires sign-in." }, { kind: "codex-cli" }] });
  }
}, async ({ phone }) => {
  await phone.openChat("Login page");
  await phone.titleMenu.toggle();
  await forkSays(phone, MAKES);
  await phone.notifications.tap({ chat: "conv-main", message: "drew-reply" });
  await headed(phone, "Restyle the login button");
  if (!await phone.titleMenu.read()) await phone.titleMenu.toggle();
  await forkSays(phone, "Claude Code requires sign-in.");
}));

test("FORK-2: in a classic chat each member forks from a small action on its row in the members' list", () => {
  const [ASSISTANT, GERA, SAGE] = [member("assistant", { roleConfigId: "administrator", kind: "codex-cli", model: "gpt-5.5", reasoningEffort: "medium", agentMode: "default", permissions: rights({ webAccess: true }) }), member("gera"), member("sage", { kind: "gemini-cli" })];
  return withPhone({ async seed(hub) {
    await hub.createChat("conv-old", { title: "Old notes", repoPath: "/Users/u/site", participants: [ASSISTANT, GERA, SAGE], createdAt: minutesAgo(41), messages: [
      mine("u1", "Sum up the notes", 40, [ASSISTANT, SAGE]), reply("a1", ASSISTANT, "Summed up.", 39, { sourceMessageId: "u1", workedMs: 5_000 }), reply("s1", SAGE, "Read them.", 38, { sourceMessageId: "u1" })
    ] });
    await publish(hub);
  } }, async ({ phone, hub }) => {
    const underNobody = () => eventually(async () => assert.deepEqual(await phone.fork.under(), []));
    const openList = async () => {
      await phone.titleMenu.toggle();
      await eventually(async () => assert.deepEqual((await phone.members.list()).map(({ name, canFork }) => [name, canFork]), [["Chat Assistant", true], ["@gera", true], ["@sage", true]]));
    };
    await phone.openChat("Old notes");
    assert.equal(await phone.titleMenu.canOpen(), false, "no menu under the title of a classic chat: it opens the members");
    await openList();
    await underNobody();
    for (const name of ["Chat Assistant", "@gera", "@sage"]) assert.ok((await phone.members.forkTarget(name)).every((side) => side >= 40), `${name}: small, but big enough for a finger`);
    const noSession = "It has not run yet, so it has no session to copy.";
    await phone.members.forkMenu("@gera");
    await forkSays(phone, noSession);
    await phone.fork.tapAnyway();
    await stays(300, "a tap that did something would show a moment later", () => forkSays(phone, noSession));
    await phone.members.forkMenu("@sage");
    await forkSays(phone, "Your computer does not fork Antigravity sessions yet. Update AccordAgents on your computer.");
    assert.deepEqual(await phone.fork.under(), ["@sage"], "one at a time");
    await phone.members.forkMenu("@sage");
    await underNobody();
    await publish(hub, null);
    await phone.members.forkMenu("Chat Assistant");
    await forkSays(phone, "Your computer does not fork chats from the phone yet. Update AccordAgents on your computer.");
    await phone.members.close();
    await publish(hub);
    await openList();
    await underNobody();

    await phone.members.forkMenu("Chat Assistant");
    await forkSays(phone, MAKES);
    await hub.addMessages("conv-old", [mine("u-later", "Anything else?", 0, [ASSISTANT])]);
    await phone.chat.says("Anything else?");
    await stays(300, "the list is drawn again with the message", () => forkSays(phone, MAKES));
    assert.deepEqual(await phone.fork.under(), ["Chat Assistant"]);
    const freeStorage = await phone.fillStorage("QA: the phone's storage is full");
    await phone.fork.take();
    await forkSays(phone, "Could not start the chat: QA: the phone's storage is full", "said where she tapped");
    await freeStorage();
    assert.equal(await phone.sendLog.offered(), undefined, "and not in the send log too");
    assert.deepEqual(await onServer(hub, "Old notes (fork)"), []);
    await phone.members.forkMenu("Chat Assistant");
    await underNobody();

    await phone.members.forkMenu("Chat Assistant");
    await forkSays(phone, MAKES);
    await hub.addMessages("conv-old", [reply("a2", ASSISTANT, "Summed up again.", 1, { sourceMessageId: "u1", workedMs: 2_000, sessionCut: { sessionId: "s-assistant", at: "019a-turn-2" } })]);
    await phone.chat.says("Summed up again.");
    await phone.fork.take();
    await headed(phone, "Old notes (fork)");
    assert.deepEqual([await phone.screen(), await phone.members.list()], ["chat", undefined], "open at once, the list gone with the chat it was over");
    const chat = await forked(hub, "Old notes (fork)");
    const [main, ...others] = chat.metadata.participants;
    assert.deepEqual([others.length, chat.repoPath, chat.metadata.mainSessionParticipantId, chat.metadata.chatView], [0, "/Users/u/site", main.id, "sessions"]);
    assert.deepEqual([main.handle, main.roleConfigId, main.kind, main.model, main.reasoningEffort, main.agentMode], ["main", "main-session", "codex-cli", "gpt-5.5", "medium", "default"]);
    assert.deepEqual(main.forkOrigin, { conversationId: "conv-old", participantId: ASSISTANT.id, handle: "assistant", conversationTitle: "Old notes", kind: "codex-cli",
      seen: { messageId: "a2", sessionCut: { sessionId: "s-assistant", at: "019a-turn-2" }, finishedAt: await finishedAt(hub, "conv-old", "a2", 2_000) } }, "with the reply that finished while the action was open");
    assert.deepEqual(chat.messages.map(({ role, content }) => [role, content]), [["system", "Chat started.\nMembers:\n- User\n- @main"]]);
    assert.equal((await hub.storage.getConversation("conv-old")).metadata.participants.length, 3, "the chat it comes from is not touched");
  });
});

test("FORK-3: a fork made or failed after she left leaves her where she is: the new chat is in the list, a failure in the send log", () => withPhone({ onEveryPage: SLOW_ANSWERS, async seed(hub) {
  await hub.createChat("conv-main", { title: "Login page", repoPath: "/Users/u/site", participants: [MAIN], createdAt: minutesAgo(31), metadata: ledByMain, messages: asked() });
  await hub.createChat("conv-other", { title: "Other work", repoPath: "/Users/u/site", participants: [MAIN], createdAt: minutesAgo(32), metadata: ledByMain,
    messages: [mine("o1", "Something else", 32, [MAIN]), reply("o2", MAIN, "Done.", 31.5, { sourceMessageId: "o1", workedMs: 10_000 })] });
  await publish(hub);
} }, async ({ phone, hub, page }) => {
  const late = slowAnswers(page);
  /** Taps Fork in "Login page" and goes back to her chats while what the fork reads is still on its way; `letGo` lets it be made. */
  const forkAndLeave = async () => {
    await phone.openChat("Login page");
    await phone.titleMenu.toggle();
    await forkSays(phone, MAKES);
    await late.start("forkOf=conv-main");
    await phone.fork.take();
    await late.given();
    await forkSays(phone, "Starting the new chat…");
    await phone.goToChats();
    return late.letGo;
  };
  const made = (count) => eventually(async () => assert.equal((await onServer(hub, "Login page (fork)")).length, count));
  const marks = async () => (await listedForks(phone, "Login page (fork)")).map(({ mark }) => mark);
  const readAgain = async () => {
    await phone.chats.pull();
    await eventually(async () => assert.equal(await phone.chats.refreshing(), true));
    await eventually(async () => assert.equal(await phone.chats.refreshing(), false));
  };

  let letGo = await forkAndLeave();
  await phone.openChat("Other work");
  await phone.composer.type("typed meanwhile");
  assert.equal((await onServer(hub, "Login page (fork)")).length, 0, "she left before it was made");
  await letGo();
  await made(1);
  await stays(800, "the new chat would open right after it is made", async () => {
    const { words, writing } = await phone.composer.read();
    assert.deepEqual([await phone.screen(), await phone.chat.title(), words, writing], ["chat", "Other work", "typed meanwhile", true], "she goes on typing");
  });

  letGo = await forkAndLeave();
  await phone.openChat("Other work");
  await phone.titleMenu.toggle();
  await forkSays(phone, "Starting the new chat…", "one at a time, wherever she is");
  await letGo();
  await made(2);
  await forkSays(phone, MAKES, "the menu she opened there forks this chat again");
  await stays(800, "the new chat would open right after it is made", async () => {
    assert.equal(await phone.chat.title(), "Other work");
    assert.ok(await phone.titleMenu.read(), "and stays open");
  });
  await phone.titleMenu.toggle();
  await phone.goToChats();
  await readAgain();
  assert.deepEqual(await marks(), ["none", "none"], "a chat she made is not news to her");

  letGo = await forkAndLeave();
  await letGo();
  await made(3);
  await stays(800, "the new chat would open right after it is made", async () => assert.equal(await phone.screen(), "chats"));
  await readAgain();
  assert.deepEqual(await marks(), ["none", "none", "none"]);
  const [{ id, metadata }] = await onServer(hub, "Login page (fork)");
  await hub.addMessages(id, [reply("fork-reply", { id: metadata.mainSessionParticipantId, handle: "main" }, "Picked it up.", 0, { workedMs: 1_000 })]);
  await eventually(async () => assert.deepEqual(await marks(), ["unread", "none", "none"], "a reply in it is, as in any chat"));

  await phone.openChat("Other work");
  assert.equal(await phone.sendLog.offered(), undefined);
  const freeStorage = await phone.fillStorage("The phone's storage is full.");
  letGo = await forkAndLeave();
  await phone.openChat("Other work");
  await letGo();
  await eventually(async () => assert.equal(await phone.sendLog.offered(), "Send log: a chat you started did not start"));
  await freeStorage();
  assert.equal(await phone.chat.title(), "Other work");
  const [{ what, why }] = (await phone.sendLog.read()).tries;
  assert.deepEqual([what, why], ["New chat: Login page (fork)", "Could not start the chat: The phone's storage is full."]);
  await phone.goToChats();
  assert.equal((await marks()).length, 3, "no fourth chat in the list");
  assert.equal((await onServer(hub, "Login page (fork)")).length, 3);
  await phone.openChat("Login page (fork)");
}));
