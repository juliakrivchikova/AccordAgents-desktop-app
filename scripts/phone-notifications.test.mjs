/** Notifications: what a push puts on the lock screen, where a tap on it lands, the subscription behind it, and the number on the icon. */
import assert from "node:assert/strict";
import test from "node:test";
import { homeScreen } from "./phone-driver/lockScreen.mjs";
import { ledByMain, MAIN, mine, task } from "./phone-sessions-chat.mjs";
import { eventually, everything, member, minutesAgo, reads, stays, withPhone } from "./phone-suite.mjs";

const DREW = member("drew");
const reply = (id, minutes, content, extra = {}) => ({ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content, status: "done", createdAt: minutesAgo(minutes), ...extra });
const chatOn = (hub, title, messages = []) => hub.createChat(title.toLowerCase().replaceAll(" ", "-"), { title, participants: [DREW], createdAt: minutesAgo(60), messages });
const asksForTheShell = (hub, chat) => hub.raiseApproval(chat, {
  id: `perm-${chat}`, conversationId: chat, requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId,
  toolName: "Bash", capability: "shell", status: "pending", request: { command: "ls secrets" }, summary: "Use the shell", createdAt: minutesAgo(0), updatedAt: minutesAgo(0)
});

const bodies = async (phone) => (await phone.lockScreen.notifications()).map(({ title, body }) => `${title}: ${body}`).sort();
/** Where the server rings this phone. */
const registered = async (hub) => (await hub.storage.hub().pushSubscriptions()).map(({ endpoint }) => endpoint);
const posts = (hub) => hub.requests.filter(({ method, path }) => method === "POST" && path === "/v1/push-subscription").length;
const alertsLine = async (phone) => (await phone.settings.read()).find(({ title }) => title === "Message alerts").says;
const turnAlertsOn = async (phone, hub) => {
  assert.equal(await phone.chats.alertsOffer(), "Enable message alerts");
  await phone.chats.turnAlertsOn();
  await eventually(async () => {
    assert.equal(await phone.chats.alertsOffer(), "", "the offer is gone");
    assert.deepEqual(await registered(hub), [await phone.rungAt()], "the server knows where to ring");
  });
};

test("PUSH-1: a push names each chat once and what happened there, never the words, and the app counts it as news", () => withPhone({
  ...homeScreen(),
  async seed(hub) {
    await chatOn(hub, "Worker QA");
    await chatOn(hub, "Release notes");
  }
}, async ({ phone, hub, gate }) => {
  await turnAlertsOn(phone, hub);
  await phone.closeApp();
  await hub.addMessages("worker-qa", [reply("w1", 1, "A secret word.")]);
  await asksForTheShell(hub, "worker-qa");
  await hub.addMessages("release-notes", [reply("r1", 1, "Another secret."), reply("r2", 0, "And one more.")]);
  await phone.lockScreen.ring();
  await eventually(async () => assert.deepEqual(await bodies(phone), ["AccordAgents: Approval needed in Worker QA", "AccordAgents: New message in Release notes"]));
  await eventually(async () => assert.equal(await phone.iconNumber(), 2));
  const [{ deviceId }] = await hub.phones();
  await eventually(async () => assert.equal(await hub.storage.hub().phoneSeenNotice(deviceId), await hub.storage.hub().noticeHead(), "the server knows it was shown, and does not ring for it again"));

  // What the push brought is on the phone: it is there with no server to ask.
  gate.drop(everything);
  await phone.relaunch();
  await phone.goToChats();
  await eventually(async () => assert.deepEqual((await phone.chats.sections()).find(({ name }) => name === "Recents").chats.map(({ title, mark }) => [title, mark]).sort(), [["Release notes", "unread"], ["Worker QA", "unread"]]));
}));

test("PUSH-1: rung while the server is slow, the phone shows something within 4 seconds, and the chat's name once it knows", () => withPhone({
  ...homeScreen(), seed: (hub) => chatOn(hub, "Worker QA")
}, async ({ phone, hub, gate }) => {
  await turnAlertsOn(phone, hub);
  await phone.closeApp();
  await hub.addMessages("worker-qa", [reply("w1", 0, "A secret word.")]);
  const answers = gate.hold(reads("notices"));
  await phone.lockScreen.ring();
  const rungAt = Date.now();
  await eventually(async () => assert.deepEqual(await bodies(phone), ["AccordAgents: Open AccordAgents to sync updates."]));
  // iOS takes the subscription from an app that shows nothing for a push. One that waited for the server would show this after 8 seconds, when it gives up.
  assert.ok(Date.now() - rungAt < 6_500, `it took ${Date.now() - rungAt} ms`);
  answers();
  await eventually(async () => assert.deepEqual(await bodies(phone), ["AccordAgents: New message in Worker QA"], "the named one takes its place"));
}));

test("PUSH-2: a tapped notification opens its chat on the reply, also over a live reply, in its thread and in an archived chat", () => withPhone({
  ...homeScreen(), height: 640,
  seed: (hub) => chatOn(hub, "Release notes", [
    { id: "ask", role: "user", content: "@drew write the release notes", status: "done", createdAt: minutesAgo(35) },
    ...Array.from({ length: 12 }, (_, index) => reply(`early${index}`, 30 - index, `Earlier note ${index}: long enough to take a line or two on a phone screen.`))
  ])
}, async ({ phone, hub }) => {
  await turnAlertsOn(phone, hub);
  const landsOn = (words, screen = "chat") => eventually(async () => {
    assert.equal(await phone.screen(), screen);
    assert.deepEqual([await phone.chat.pointedAt(words), await phone.chat.inSight(words)], [true, true], `on "${words}"`);
  });
  const rings = async (...messages) => {
    await hub.addMessages("release-notes", messages);
    await phone.lockScreen.ring();
  };

  // The app is closed, and the member writes on after what the phone was rung for.
  await phone.closeApp();
  await rings(reply("link", 3, "The changelog link is fixed."));
  await eventually(async () => assert.equal((await bodies(phone)).length, 1));
  await hub.addMessages("release-notes", Array.from({ length: 8 }, (_, index) => reply(`late${index}`, 2 - index * 0.1, `Later note ${index}: also long enough to take a line or two.`)));
  await phone.lockScreen.tap("New message in Release notes");
  await landsOn("The changelog link is fixed.");
  await stays(800, "the messages are placed again once they are all drawn", () => landsOn("The changelog link is fixed."));
  assert.equal(await phone.chat.atLatest(), false, "not just at the chat's end");
  assert.equal(await phone.pairing.address(), phone.home, "a later start does not go there again");

  // The same chat is open with a live reply over it.
  const live = (status, content) => reply("live", 0, content, { status, metadata: { runId: "run-links" } });
  await hub.addMessages("release-notes", [live("pending", "Checking the links now.")]);
  await phone.chat.says("Checking the links now.");
  await phone.chat.openLive("Checking the links now.");
  await phone.putAway();
  await rings(reply("typo", 0, "And a typo is gone."));
  await phone.lockScreen.tap("New message in Release notes");
  await landsOn("And a typo is gone.");
  await hub.updateMessages("release-notes", [live("done", "Links checked.")]);

  await phone.putAway();
  await rings(reply("threaded", 0, "In the thread: linked from the release.", { metadata: { chatThreadRootId: "ask" } }));
  await phone.lockScreen.tap("New message in Release notes");
  await landsOn("In the thread: linked from the release.", "inside a chat");

  await phone.closeApp();
  await rings(reply("last", 0, "Last word before the archive."));
  await eventually(async () => assert.equal((await bodies(phone)).length, 1));
  await hub.changeChat("release-notes", [{ type: "conversation.updated", metadata: { archived: true } }]);
  await phone.lockScreen.tap("New message in Release notes");
  await landsOn("Last word before the archive.");
  assert.equal(await phone.chat.connection(), "Archived");
}));

test("PUSH-2: the notification of a question opens the question, also where a member asked it in its own session, with the app closed and in that session", () => withPhone({
  ...homeScreen(),
  seed: (hub) => hub.createChat("led", ledByMain("Release", [DREW], [
    mine("ask", 9, "Release it."), reply("split", 8, "@drew write the notes", { participantId: MAIN.id, participantLabel: "@main", metadata: { sourceMessageId: "ask",
      participantRequest: { id: "batch", requesterParticipantId: MAIN.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: minutesAgo(8), updatedAt: minutesAgo(8),
        items: [task(DREW, "Write the notes", "running", 8)] } } })
  ]))
}, async ({ phone, hub }) => {
  await turnAlertsOn(phone, hub);
  const rings = async (id, question) => {
    const asked = reply(`m-${id}`, 0, "It can go two ways.", { metadata: { pendingChoice: { id, title: question, question, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], status: "pending", askedAt: minutesAgo(0) } } });
    await hub.addMessages("led", [asked]);
    await hub.raiseChoice("led", asked);
    await phone.lockScreen.ring();
    await phone.lockScreen.tap("in Release");
    await eventually(async () => assert.ok((await phone.cards.opened())?.says.includes(question), "the tap opens the question"));
    await stays(800, "the chat leads on to the member's session under it", async () => assert.ok((await phone.cards.opened())?.says.includes(question)));
    assert.equal(await phone.screen(), "inside a chat", "over the session it was asked in");
  };
  await phone.closeApp();
  await rings("first", "Which size?");
  await phone.cards.pick("Which size?", "Yes");
  await phone.putAway();
  await rings("second", "Which colour?");
}));

test("PUSH-2: a tap about a chat deleted since lands on the chats, with the app closed and open", () => withPhone({
  ...homeScreen(),
  async seed(hub) {
    await chatOn(hub, "Kept");
    await chatOn(hub, "Deleted one");
    await chatOn(hub, "Deleted two");
  }
}, async ({ phone, hub }) => {
  await turnAlertsOn(phone, hub);
  const rungThenDeleted = async (chat) => {
    await hub.addMessages(chat, [reply(`${chat}-1`, 0, "Gone with its chat.")]);
    await phone.lockScreen.ring();
    await eventually(async () => assert.equal((await bodies(phone)).length, 1));
    await hub.ops([{ opId: hub.nextOpId(), kind: "conversation.delete", conversationId: chat }]);
  };
  const landsOnTheChats = async (...titles) => {
    await phone.shows("chats");
    await eventually(async () => assert.deepEqual([...new Set((await phone.chats.sections()).flatMap(({ chats }) => chats.map(({ title }) => title)))].sort(), titles));
    await stays(800, "the server's answer that there is no such chat comes after the chats are drawn", async () => assert.equal(await phone.screen(), "chats"));
  };
  await phone.closeApp();
  await rungThenDeleted("deleted-one");
  await phone.lockScreen.tap("New message in Deleted one");
  await landsOnTheChats("Deleted two", "Kept");

  await phone.openChat("Kept");
  await phone.putAway();
  await rungThenDeleted("deleted-two");
  await phone.lockScreen.tap("New message in Deleted two");
  await landsOnTheChats("Kept");
}));

test("PUSH-3: a start that cannot reach the server keeps the subscription it has; one that can makes a new one, and so does Reconnect", () => withPhone({
  ...homeScreen(), seed: (hub) => chatOn(hub, "Push QA")
}, async ({ phone, hub, gate }) => {
  await turnAlertsOn(phone, hub);
  const first = await phone.rungAt();
  assert.equal(posts(hub), 1);

  // The server's key is what a new subscription needs. Asked for in vain, it is asked for again after 2 seconds.
  const keyAsked = () => hub.requests.filter(({ method, path }) => method === "GET" && path === "/v1/push/vapid").length;
  const inVain = async (act) => {
    const before = keyAsked();
    const answersAgain = gate.drop(everything);
    await act();
    await eventually(() => assert.ok(keyAsked() > before));
    return answersAgain;
  };
  let answersAgain = await inVain(() => phone.relaunch());
  await stays(500, "the subscription could be given up after the failed read", async () => assert.equal(await phone.rungAt(), first));
  assert.deepEqual([await registered(hub), posts(hub)], [[first], 1]);
  // Closed, so that it is the next start that makes the new one, not another try of this one.
  await phone.closeApp();
  answersAgain();

  await phone.relaunch();
  await eventually(async () => assert.equal(posts(hub), 2));
  const second = await phone.rungAt();
  assert.notEqual(second, first, "a subscription can die without a word, so each start makes a new one");
  await eventually(async () => assert.ok((await registered(hub)).includes(second)));

  await phone.goToChats();
  await phone.openSettings();
  assert.match(await alertsLine(phone), /^On\. You hear about replies and questions while the app is closed\.$/);
  answersAgain = await inVain(() => phone.settings.press("Message alerts", "Reconnect"));
  await eventually(async () => assert.equal(await alertsLine(phone), "On, but reconnecting did not go through. Could not reach your server."));
  assert.deepEqual([await phone.rungAt(), posts(hub)], [second, 2], "and the phone still has the one it had");
  answersAgain();
  await phone.settings.press("Message alerts", "Reconnect");
  await eventually(async () => assert.equal(await alertsLine(phone), "On, and reconnected to this phone just now."));
  const third = await phone.rungAt();
  assert.notEqual(third, second);
  assert.ok((await registered(hub)).includes(third));
}));

test("PUSH-4: a phone whose push service the server does not ring says so, asks once, and goes on without alerts", () => withPhone({
  ...homeScreen({ address: "https://attacker.test/collect/" }), seed: (hub) => chatOn(hub, "Push QA")
}, async ({ phone, hub }) => {
  await phone.chats.turnAlertsOn();
  await eventually(async () => assert.equal(await phone.chats.alertsOffer(), "Alerts aren't available in this browser. Messages still arrive when you open the app."));
  await phone.openSettings();
  assert.equal(await alertsLine(phone), "Not available in this browser. Messages still arrive when you open the app.");
  await phone.putAway();
  await phone.comeBack();
  await stays(3_000, "a refused request could be tried again as the others are, after 2 seconds", () => assert.equal(posts(hub), 1));
  assert.deepEqual(await registered(hub), []);
  await phone.openChat("Push QA");
  await phone.composer.send("@drew still here");
  await eventually(async () => assert.deepEqual((await hub.storage.getConversation("push-qa")).messages.map(({ content }) => content), ["@drew still here"]));
}));

test("PUSH-5: the number on the icon is the chats with news, and the chat on the screen is not one of them", () => withPhone({
  ...homeScreen(),
  async seed(hub) {
    for (const title of ["Alpha", "Beta", "Gamma", "Delta"]) await chatOn(hub, title);
  }
}, async ({ phone, hub, gate }) => {
  await turnAlertsOn(phone, hub);
  const showsNumber = (number) => eventually(async () => assert.equal(await phone.iconNumber(), number));
  assert.equal(await phone.iconNumber(), 0);
  await phone.openChat("Alpha");
  await hub.addMessages("beta", [reply("b1", 0, "News.")]);
  await showsNumber(1);
  await hub.addMessages("gamma", [reply("g1", 0, "News.")]);
  await showsNumber(2);

  // A push about the very chat she reads, before the server has heard that she sees it: the worker cannot know, the app takes it back.
  const tellsSeen = gate.hold(({ method, path }) => method === "POST" && path === "/v1/phone/seen");
  await hub.addMessages("alpha", [reply("a1", 0, "Read as it came.")]);
  await phone.chat.says("Read as it came.");
  await phone.lockScreen.ring();
  await eventually(async () => assert.ok((await bodies(phone)).includes("AccordAgents: New message in Alpha")));
  tellsSeen();
  await showsNumber(2);
  await stays(500, "the worker's own count comes with the push", async () => assert.equal(await phone.iconNumber(), 2));

  await phone.closeApp();
  await hub.addMessages("delta", [reply("d1", 0, "News.")]);
  await phone.lockScreen.ring();
  await eventually(async () => assert.ok((await bodies(phone)).includes("AccordAgents: New message in Delta")));
  await showsNumber(3);

  await phone.relaunch();
  await phone.openChat("Beta");
  await showsNumber(2);
  await phone.openChat("Gamma");
  await phone.openChat("Delta");
  await showsNumber(0);
}));
