/** Where the phone starts and how she gets around; the list of chats: its sections, marks, pins, folds, search and refresh. */
import assert from "node:assert/strict";
import test from "node:test";
import { eventually, everything, FIRST_SCREEN, member, minutesAgo, reads, stays, toNewChat, withPhone, writes } from "./phone-suite.mjs";

const DREW = member("drew");
const TAYLOR = member("taylor");
const GERA = member("gera");

const mine = (id, minutes, content) => ({ id, role: "user", content, status: "done", createdAt: minutesAgo(minutes) });
const reply = (id, minutes, author, content, extra = {}) => ({ id, role: "participant", participantId: author.id, participantLabel: `@${author.handle}`, content, status: "done", createdAt: minutesAgo(minutes), ...extra });

const titles = (section) => section.chats.map(({ title }) => title);
const section = async (phone, name) => (await phone.chats.sections()).find((one) => one.name === name);
/** The marks of a chat, once for each section it is listed in. */
const marksOf = async (phone, title) => (await phone.chats.sections()).flatMap(({ chats }) => chats).filter((chat) => chat.title === title).map(({ mark }) => mark);
const marked = (phone, title, marks, why) => eventually(async () => assert.deepEqual(await marksOf(phone, title), marks, why));
const heading = (phone, title) => eventually(async () => assert.equal(await phone.chat.title(), title));

const twoChats = async (hub) => {
  await hub.createChat("conv-alpha", { title: "Alpha plans", participants: [DREW], createdAt: minutesAgo(9), messages: [reply("a1", 8, DREW, "The plan stands.")] });
  await hub.createChat("conv-beta", { title: "Beta bugs", participants: [TAYLOR], createdAt: minutesAgo(9), messages: [reply("b1", 7, TAYLOR, "Two bugs left.")] });
  await hub.publishCatalog({ roles: { administrator: "Chat Assistant" }, newChat: {
    projects: [{ path: "/Users/u/site", label: "site" }], defaultProject: "/Users/u/site",
    assistant: { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" },
    members: [{ configId: "c-drew", uses: 1, participant: member("drew", { id: "t-drew", participantConfigId: "c-drew" }) }]
  } });
};
const bothListed = (phone) => eventually(async () => assert.deepEqual(titles(await section(phone, "Recents")), ["Beta bugs", "Alpha plans"]));

test("LIST-1: a fresh start opens the first screen, New chat leads back to the chats, and only what says where to go opens elsewhere", () => withPhone({
  seed: twoChats
}, async ({ phone, hub }) => {
  assert.equal(await phone.screen(), "chats", "paired from a code, the phone shows the chats it just read");
  await phone.openChat("Alpha plans");
  await phone.relaunch();
  await toNewChat(phone);
  await eventually(async () => assert.equal((await phone.newChat.read()).project, "site", "with what the computer offers"));
  await phone.back();
  await phone.shows("chats");
  await bothListed(phone);

  assert.equal(await phone.chats.canSearch(), true);
  await phone.chats.search("alpha");
  await eventually(async () => assert.deepEqual((await phone.chats.sections()).flatMap(titles), ["Alpha plans"]));
  await phone.chats.stopSearching();
  await bothListed(phone);
  await phone.chats.search("alpha");
  await phone.openChat("Alpha plans");
  await phone.back();
  await phone.shows("search");
  assert.deepEqual((await phone.chats.sections()).flatMap(titles), ["Alpha plans"], "Back leads to what she found");
  await phone.openChat("Alpha plans");
  await phone.openSettings();
  await phone.back();
  await bothListed(phone);

  await phone.newChat.open();
  await phone.back();
  await phone.shows("chats");
  await phone.openChat("Beta bugs");
  assert.equal(await phone.chats.canSearch(), false, "search belongs to the list");
  await phone.newChat.open();
  await hub.addMessages("conv-beta", [reply("b2", 0, TAYLOR, "One bug left.")]);
  await phone.back();
  await phone.shows("chats");
  await marked(phone, "Beta bugs", ["unread", "unread"], "New chat left the chat: what came there meanwhile is not taken as read");

  await phone.openChat("Alpha plans");
  await phone.putAway();
  await phone.comeBack();
  await stays(1_500, "coming back reads the server again, which could draw a start", async () => {
    assert.equal(await phone.screen(), "chat");
    assert.equal(await phone.chat.title(), "Alpha plans");
  });

  await phone.relaunch();
  await phone.notifications.tap({ chat: "conv-beta" });
  await phone.shows("chat");
  await heading(phone, "Beta bugs");
  await phone.notifications.tap({});
  await phone.shows("chats");

  await phone.openSettings();
  await phone.newChat.open();
  await phone.back();
  await phone.shows("settings");
  await phone.openSettings();
  await phone.relaunch();

  const startIsUsed = async () => assert.equal(new URL(await phone.pairing.address()).search, "", "what a notification asked for is used once");
  await phone.notifications.openApp({ chat: "conv-beta" });
  await phone.shows("chat");
  await heading(phone, "Beta bugs");
  await stays(1_000, "a start opens its first screen once the app is up", async () => assert.equal(await phone.screen(), "chat"));
  await startIsUsed();
  await phone.reopen();
  await phone.shows(FIRST_SCREEN);

  await phone.notifications.openAppByOldActivity();
  await phone.shows("chats");
  await bothListed(phone);
  await stays(1_000, "a start opens its first screen once the app is up", async () => assert.equal(await phone.screen(), "chats"));
  assert.doesNotMatch(await phone.words(), /activity/i, "there is no Activity to land on");
  await startIsUsed();
  await phone.reopen();
  await phone.shows(FIRST_SCREEN);
}));

test("LIST-2: a phone paired for one chat starts in it and offers no New chat", () => withPhone({ seed: twoChats }, async ({ phone, page }) => {
  // The server pairs phones for every chat now; one paired for a single chat before keeps this pairing.
  await page.run((see, pairingKey, openKey, conversationId) => {
    const pairing = JSON.parse(localStorage.getItem(pairingKey));
    localStorage.setItem(pairingKey, JSON.stringify({ ...pairing, scope: { scope: "conversation", conversationId } }));
    localStorage.setItem(openKey, conversationId);
  }, "accordagents.mobile.hub.v1", "accordagents.mobile.activeConversationId.v1", "conv-alpha");
  await phone.relaunch("chat");
  await heading(phone, "Alpha plans");
  await stays(1_000, "a start opens its first screen once the app is up", async () => assert.equal(await phone.screen(), "chat"));
  const offers = (...names) => page.run((see, wanted) => wanted.filter((name) => see.control(name, see.front())), names);
  assert.deepEqual(await offers("Back", "Chats", "New chat", "Settings"), ["Settings"], "there is nothing under it");
  await page.tap((see) => see.control("Settings", see.front()));
  await phone.shows("settings");
  assert.deepEqual(await offers("Back", "Chats", "New chat"), ["Back"], "only the way back to the chat");
  await phone.back();
  await heading(phone, "Alpha plans");
}));

const manyChats = async (hub) => {
  for (let index = 0; index < 22; index += 1) {
    await hub.createChat(`chat-${index}`, {
      title: `Chat ${index}`, participants: [DREW], repoPath: index % 2 ? "/Users/me/alpha" : "/Users/me/beta", createdAt: minutesAgo(500 - index),
      messages: [mine(`u-${index}`, 400 - index * 10, `hello ${index}`)],
      ...(index === 0 ? { metadata: { pinned: true, pinnedAt: minutesAgo(5) } } : {})
    });
  }
};

test("LIST-3: Pinned, then the ten newest, then the projects; a long press pins and unpins a chat for every device", () => withPhone({
  seed: manyChats
}, async ({ phone, hub }) => {
  const pinned = async () => titles(await section(phone, "Pinned"));
  const sections = await phone.chats.sections();
  assert.deepEqual(sections.slice(0, 2).map(({ name }) => name), ["Pinned", "Recents"]);
  assert.deepEqual(sections.slice(2).map(({ name }) => name).sort(), ["alpha", "beta"]);
  assert.deepEqual(titles(sections[0]), ["Chat 0"]);
  assert.deepEqual(titles(sections[1]), Array.from({ length: 10 }, (_, index) => `Chat ${21 - index}`), "newest first, the oldest not among them though pinned");
  assert.ok(titles(sections.find(({ name }) => name === "beta")).includes("Chat 0"), "a pinned chat stands under its project too");

  assert.deepEqual(await phone.chats.actionsOf("Chat 19"), ["Pin"], "still open and nothing taken once the finger is lifted");
  assert.equal(await phone.screen(), "chats", "a long press does not open the chat");
  await phone.chats.act("Cancel");
  assert.equal(await phone.chats.openActions(), undefined);
  assert.deepEqual(await pinned(), ["Chat 0"]);
  await phone.chats.drag("Chat 18", -40);
  assert.equal(await phone.chats.openActions(), undefined, "a finger that moves scrolls and opens nothing");
  assert.equal(await phone.screen(), "chats");

  const serverChat = (id) => hub.storage.getConversation(id);
  const { updatedAt } = await serverChat("chat-21");
  await phone.chats.actionsOf("Chat 21");
  await phone.chats.act("Pin");
  assert.equal(await phone.chats.openActions(), undefined);
  await eventually(async () => assert.deepEqual(await pinned(), ["Chat 0", "Chat 21"], "at the bottom of the pinned ones"));
  await eventually(async () => assert.equal((await serverChat("chat-21")).metadata.pinned, true));
  assert.equal((await serverChat("chat-21")).updatedAt, updatedAt, "pinning is not news: the chat keeps its time");
  assert.equal((await hub.phoneOps("conversation.update")).length, 1);

  assert.deepEqual(await phone.chats.actionsOf("Chat 0"), ["Unpin"]);
  await phone.chats.act("Unpin");
  await eventually(async () => assert.deepEqual(await pinned(), ["Chat 21"]));
  await eventually(async () => assert.equal((await serverChat("chat-0")).metadata.pinned, undefined));
}));

test("LIST-3, marks: a chat shows one mark, a member at work before a question to her before news", () => withPhone({
  seed: async (hub) => {
    const asking = reply("ask-1", 5, DREW, "Which store?", { metadata: { pendingChoice: {
      id: "choice-ask-1", title: "Store", question: "Which store?", status: "pending", askedAt: minutesAgo(5), options: [{ id: "a", label: "SQLite" }, { id: "b", label: "Files" }]
    } } });
    await hub.createChat("store", { title: "Store", participants: [DREW], repoPath: "/Users/me/alpha", createdAt: minutesAgo(30), messages: [mine("u1", 6, "@drew pick a store")] });
    await hub.writeMessage("store", asking);
    await hub.raiseChoice("store", asking);
  }
}, async ({ phone, hub }) => {
  // It stands among the newest and under its project, marked alike.
  await marked(phone, "Store", ["waiting", "waiting"]);
  await hub.addMessages("store", [reply("news-1", 2, DREW, "Also, the build is green.")]);
  await eventually(async () => assert.match((await section(phone, "alpha")).chats[0].last, /the build is green/));
  assert.deepEqual(await marksOf(phone, "Store"), ["waiting", "waiting"], "her answer matters more than the news");

  // A turn of its own, not the one that ended on the question.
  const working = reply("work-1", 1, DREW, "", { status: "pending", metadata: { runId: "run-work-1" } });
  await hub.writeMessage("store", working);
  await marked(phone, "Store", ["waiting", "running"]);
  await hub.raiseApproval("store", {
    id: "question-1", conversationId: "store", requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: "software-engineer", toolName: "app_tool_permission",
    capability: "permissions.request", status: "pending", summary: "Which store?", createdAt: minutesAgo(0), updatedAt: minutesAgo(0),
    request: { kind: "toolPermission", toolName: "AskUserQuestion", userQuestion: { questions: [{ id: "Which store?", question: "Which store?", options: [{ label: "SQLite" }, { label: "Files" }], multiSelect: false, allowsOther: true }] } }
  }, { participantId: DREW.id });
  await marked(phone, "Store", ["waiting", "waiting"], "work held by her card waits for her");
  await hub.settleCard("store", "question-1", { applied: true });
  await marked(phone, "Store", ["waiting", "running"], "answered, it works on");
  await hub.rewriteMessage("store", { ...working, status: "done", content: "Done." });
  await marked(phone, "Store", ["waiting", "waiting"], "the first question still waits");
  await hub.answerCard("store", "choice-ask-1", { selectedOptionId: "a" });
  await hub.settleCard("store", "choice-ask-1", { result: "applied" });
  await marked(phone, "Store", ["unread", "unread"], "answered on another device, only the news is left");
}));

test("LIST-3, folds: a folded project stays folded after a start, says how many chats and what news it holds, and hides nothing from a search", () => withPhone({
  seed: async (hub) => {
    await hub.createChat("gamma", { title: "Gamma notes", participants: [GERA], repoPath: "/work/other", createdAt: minutesAgo(90), messages: [reply("c1", 60, GERA, "Notes.")] });
    await hub.createChat("beta", { title: "Beta bugs", participants: [DREW], repoPath: "/work/main", createdAt: minutesAgo(90), messages: [reply("b1", 50, DREW, "Fixed the crash.")] });
    await hub.createChat("alpha", { title: "Alpha planning", participants: [DREW], repoPath: "/work/main", createdAt: minutesAgo(90), messages: [reply("a1", 40, DREW, "The plan.")] });
  }
}, async ({ phone, hub }) => {
  const project = async (name = "main") => {
    const { folded, count, chats } = await section(phone, name);
    return { folded, count, titles: titles({ chats }) };
  };
  const open = { folded: false, count: "", titles: ["Alpha planning", "Beta bugs"] };
  const folded = { folded: true, count: "2", titles: [] };
  assert.deepEqual(await project(), open, "projects start open");
  await phone.chats.fold("main");
  await eventually(async () => assert.deepEqual(await project(), folded));
  assert.deepEqual((await project("other")).titles, ["Gamma notes"]);
  await phone.relaunch();
  await phone.goToChats();
  await eventually(async () => assert.deepEqual(await project(), folded));

  await phone.chats.search("beta");
  await eventually(async () => assert.deepEqual((await phone.chats.sections()).map((one) => [one.name, titles(one)]), [["main", ["Beta bugs"]]]));
  assert.equal(await phone.chats.canFold("main"), false, "a fold it does not show cannot be changed by a tap");
  await phone.chats.stopSearching();
  await eventually(async () => assert.deepEqual(await project(), folded));

  assert.equal(await phone.chats.newsIn("main"), false);
  await hub.addMessages("beta", [reply("b2", 0, DREW, "It crashed again.")]);
  await eventually(async () => assert.equal(await phone.chats.newsIn("main"), true));
  await phone.chats.fold("main");
  await eventually(async () => assert.deepEqual(await project(), { ...open, titles: ["Beta bugs", "Alpha planning"] }));
}));

test("LIST-4: a pin undone at once stays undone while her server catches up with the pin before it", () => withPhone({
  seed: (hub) => hub.createChat("chat-a", { title: "Chat A", participants: [DREW], createdAt: minutesAgo(30), messages: [mine("u-a", 20, "hello")] })
}, async ({ phone, hub, gate }) => {
  const pinned = async () => Boolean(await section(phone, "Pinned"));
  const changes = (check) => (request) => writes("conversation.update")(request) && request.ops.some(check);
  const takesPin = gate.hold(changes((op) => op.metadata?.pinned));
  const takesUnpin = gate.hold(changes((op) => op.removedMetadataKeys?.includes("pinned")));
  await phone.chats.actionsOf("Chat A");
  await phone.chats.act("Pin");
  await eventually(async () => assert.equal(await pinned(), true));
  await phone.chats.actionsOf("Chat A");
  await phone.chats.act("Unpin");
  await eventually(async () => assert.equal(await pinned(), false));

  const onServer = async () => (await hub.storage.getConversation("chat-a")).metadata.pinned;
  const listReads = () => hub.requests.filter((request) => reads("chats")(request) && request.doneAt).length;
  const readBefore = listReads();
  takesPin();
  await eventually(async () => {
    assert.equal(await onServer(), true);
    assert.ok(listReads() > readBefore, "the phone reads a list that still says pinned");
  });
  await stays(1_500, "that list is drawn a moment after it was read", async () => assert.equal(await pinned(), false));
  takesUnpin();
  await eventually(async () => assert.equal(await onServer(), undefined));
  await stays(1_500, "and so is the list after it", async () => assert.equal(await pinned(), false));
}));

test("LIST-5: chats are found by title, project, who wrote last and what they said; news marks a chat until it is opened; a pull and a return ask the server again", () => withPhone({
  seed: async (hub) => {
    await hub.createChat("gamma", { title: "Gamma notes", repoPath: "/work/Other project", participants: [GERA], createdAt: minutesAgo(5_000), messages: [reply("c1", 60 * 49, GERA, "Notes.")] });
    await hub.createChat("beta", { title: "Beta bugs", participants: [DREW], createdAt: minutesAgo(5_000), messages: [mine("b0", 60 * 3 + 5, "Fixed the crash.")] });
    await hub.createChat("alpha", { title: "Alpha planning", participants: [DREW], createdAt: minutesAgo(5_000), messages: [mine("a1", 12, "Latest question?"), reply("a2", 11, DREW, "Latest answer.")] });
  }
}, async ({ phone, hub, gate }) => {
  const found = async () => (await phone.chats.sections()).flatMap(titles);
  assert.deepEqual((await section(phone, "Recents")).chats.map(({ title, time }) => [title, time]), [["Alpha planning", "11m"], ["Beta bugs", "3h"], ["Gamma notes", "2d"]]);
  assert.equal(await phone.newChat.canStart(), true);
  for (const [words, by, title] of [["BETA", "its title", "Beta bugs"], ["gera", "who wrote last", "Gamma notes"], ["latest ans", "what was said last", "Alpha planning"], ["other proj", "its project", "Gamma notes"]]) {
    await phone.chats.search(words);
    await eventually(async () => assert.deepEqual(await found(), [title], `by ${by}`));
  }
  await phone.chats.search("zzz");
  await eventually(async () => assert.match(await phone.chats.note(), /^No matches/, "it says that nothing was found"));
  await phone.chats.stopSearching();
  await eventually(async () => assert.equal(titles(await section(phone, "Recents")).length, 3));

  assert.deepEqual(await marksOf(phone, "Beta bugs"), ["none", "none"]);
  await hub.addMessages("beta", [reply("b1", 0, DREW, "Fixed the crash for real.")]);
  await marked(phone, "Beta bugs", ["unread", "unread"]);
  assert.deepEqual(await marksOf(phone, "Alpha planning"), ["none", "none"]);
  await phone.openChat("Beta bugs");
  await phone.chat.says("Fixed the crash for real.");
  await phone.goToChats();
  await marked(phone, "Beta bugs", ["none", "none"], "opened, it is read");

  await phone.openChat("Alpha planning");
  await phone.chat.says("Latest answer.");
  for (const { mark } of await phone.chat.messages()) assert.match(mark, /^\d\d:\d\d$/, "the time it was written, not a word about sending or being done");

  const asks = (name) => hub.requests.filter(reads(name)).length;
  const refreshes = async (name, pull) => {
    await hub.quiet();
    const before = asks(name);
    const letThrough = gate.hold(reads(name));
    await pull();
    await eventually(async () => {
      assert.ok(asks(name) > before);
      assert.equal(await phone.chats.refreshing(), true);
    });
    letThrough();
    await eventually(async () => assert.equal(await phone.chats.refreshing(), false));
  };
  await refreshes("timeline", () => phone.chat.scroll(260));
  await phone.goToChats();
  await refreshes("chats", () => phone.chats.pull());

  await phone.openChat("Alpha planning");
  await hub.quiet();
  await phone.putAway();
  const before = [asks("chats"), asks("timeline")];
  await hub.addMessages("alpha", [reply("a3", 0, DREW, "Written while she was away.")]);
  await stays(5_000, "only after a real absence has the phone let go of its wait for news", () => assert.deepEqual([asks("chats"), asks("timeline")], before, "put away, it asks for nothing"));
  await phone.comeBack();
  await eventually(async () => {
    assert.ok(asks("chats") > before[0], "asked at once, not at the next tick of a timer");
    assert.equal(await phone.chat.connection(), "Synced");
    await phone.chat.message("Written while she was away.");
  }, { timeoutMs: 5_000 });
}));

test("LIST-6: a chat opened and left before its messages arrive is not marked unread, and what arrived is kept", () => withPhone({
  seed: (hub) => hub.createChat("leave", { title: "Open and leave", participants: [DREW], createdAt: minutesAgo(30), messages: [
    mine("u1", 12, "@drew how is it going?"), reply("d1", 10, DREW, "Done: the build is green.")
  ] })
}, async ({ phone, hub, gate }) => {
  await hub.quiet();
  const letThrough = gate.hold(reads("timeline"));
  await phone.openChat("Open and leave", { read: false });
  const page = await eventually(() => {
    const asks = hub.requests.filter(reads("timeline"));
    assert.equal(asks.length, 1);
    return asks[0];
  });
  await phone.goToChats();
  letThrough();
  await eventually(() => assert.ok(page.doneAt, "the messages arrived after she left"));
  await stays(1_500, "what arrived is stored and judged a moment later", async () => assert.deepEqual(await marksOf(phone, "Open and leave"), ["none", "none"]));
  gate.drop(everything);
  await phone.relaunch();
  await phone.openChat("Open and leave", { read: false });
  await phone.chat.says("Done: the build is green.");
}));
