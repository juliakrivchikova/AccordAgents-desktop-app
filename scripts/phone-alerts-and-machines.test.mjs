/**
 * What reaches her from outside a chat's own talk: an urgent alert that will
 * ring her phone (ALERT), a machine that waits for her yes to start
 * (MACHINE), a machine she wakes herself (WAKE). The server is the real one;
 * Telegram, Twilio and AWS are played here, so nothing leaves this computer.
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { homeScreen } from "./phone-driver/lockScreen.mjs";
import { eventually, member, minutesAgo, toNewChat, withPhone } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const { createDeviceIdentity } = require("../dist/main/main/services/deviceIdentity.js");
const { sha256Hex, signHubRequest } = require("../dist/main/main/services/hubAuth.js");
const { machineUnlockText } = require("../dist/main/shared/machineDiskKey.js");

const DREW = member("drew");
const TIME = "\\d\\d:\\d\\d";
const TELEGRAM_CHAT = 4242;
const onPath = (path) => (request) => request.method === "POST" && request.path === path;

/** Telegram and Twilio as the server sees them. */
function outside() {
  const calls = [];
  const messages = [];
  let presses = [];
  const answer = (body) => new Response(JSON.stringify(body), { status: 200 });
  async function fetchImpl(address, init) {
    const url = String(address);
    if (url.startsWith("https://api.telegram.org/")) {
      const method = url.split("/").pop();
      if (method === "getUpdates") {
        // Telegram keeps the question open until there is something to tell.
        for (let turn = 0; turn < 20 && !presses.length && !init?.signal?.aborted; turn += 1) await new Promise((resolve) => setTimeout(resolve, 50));
        const result = presses;
        presses = [];
        return answer({ ok: true, result });
      }
      if (method === "sendMessage") {
        messages.push(JSON.parse(init.body));
        return answer({ ok: true, result: { message_id: messages.length } });
      }
      return answer({ ok: true, result: true });
    }
    if (url.startsWith("https://api.twilio.com/")) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      if (url.endsWith("/Calls.json")) {
        calls.push({ sid: `CA${randomBytes(16).toString("hex")}`, to: form.get("To"), status: "ringing" });
        return answer({ sid: calls.at(-1).sid, status: "queued" });
      }
      const call = calls.find(({ sid }) => url.endsWith(`/Calls/${sid}.json`));
      if (init?.method === "POST") call.status = form.get("Status");
      return answer({ sid: call.sid, status: call.status });
    }
    return new Response("", { status: 201 });
  }
  return {
    fetchImpl, calls, messages,
    /** "Got it" under an alert's message in Telegram. */
    pressInTelegram(alertId) {
      presses.push({ update_id: Date.now(), callback_query: { id: "press", from: { id: 1 }, data: `ack:${alertId}`, message: { message_id: 1, chat: { id: TELEGRAM_CHAT } } } });
    }
  };
}

/** Alerts go to her Telegram, and `waitMinutes` later to her phone. */
async function setUpAlerts(hub, waitMinutes) {
  await hub.call("POST", "/v3/alerts", { action: "settings-carry", copy: {
    telegram: { token: `123456:${"A".repeat(32)}`, botUsername: "alerts_bot", connected: true, chatId: TELEGRAM_CHAT },
    phone: { accountSid: `AC${"1".repeat(32)}`, authToken: "a".repeat(32), from: "+14155550134", to: "+35799000222", trial: false }
  } });
  // Settings take whole minutes from the computer; a call due in seconds is written where they are kept.
  const { value } = await hub.storage.hub().document("urgent-alerts");
  await hub.storage.hub().setDocument("urgent-alerts", { ...value, waitMinutes }, minutesAgo(0));
}

/** A chat in which a member raises alerts. */
const withAlerts = ({ waitMinutes } = {}, scenario) => {
  const world = outside();
  return withPhone({
    hub: { fetchImpl: world.fetchImpl },
    async seed(hub) {
      if (waitMinutes) await setUpAlerts(hub, waitMinutes);
      await hub.createChat("alerts", { title: "Alerts", participants: [DREW], messages: [{ id: "watch", role: "user", content: "Watch the deployment", status: "done", createdAt: minutesAgo(5) }] });
    }
  }, async (all) => {
    let raised = 0;
    await all.phone.openChat("Alerts");
    await scenario({
      ...all, world,
      async raise(text) {
        const { value } = await all.hub.call("POST", "/v3/alerts", { action: "raise", conversationId: "alerts", participantId: DREW.id, text, requestId: `r-${raised += 1}` });
        await eventually(() => all.phone.cards.read(text));
        return value.alertId;
      },
      /** The alert as the server keeps it. */
      onServer: async (alertId) => (await all.hub.storage.getConversation("alerts")).messages.map(({ metadata }) => metadata?.urgentAlert).find((alert) => alert?.id === alertId)
    });
  });
};

test("ALERT-1: an urgent alert stands above the composer and counts down to the call; Got it stops the call, and one that did not reach the server says so", () => withAlerts({ waitMinutes: 2 }, async ({ phone, gate, world, raise, onServer }) => {
  const words = "The deployment failed on step 3";
  const alertId = await raise(words);
  await eventually(async () => assert.equal((await phone.urgent.read(words)).more, "Sent to Telegram. Got it here or there stops the call."));
  const [card] = await phone.cards.waiting();
  assert.equal(card.title, "Urgent alert");
  assert.match(card.who, new RegExp(`^@drew, ${TIME}$`));
  assert.deepEqual(await phone.cards.inChat(), [], "it waits in one place");
  const first = await phone.urgent.read(words);
  assert.match(first.now, /^Calling you in [12]:\d\d$/);
  assert.deepEqual([first.gotIt, first.canClose], ["on", false], "only her Got it takes it away");
  await eventually(async () => assert.ok((await phone.urgent.read(words)).secondsLeft < first.secondsLeft, "the time left does not run"));

  const reachable = gate.drop(onPath("/v3/alerts"));
  await phone.alerts.gotIt(words);
  await eventually(async () => {
    const { failed, gotIt } = await phone.urgent.read(words);
    assert.match(failed, /^Not confirmed: .+\. A call may still come\.$/);
    assert.equal(gotIt, "on", "she can press again");
  });
  assert.equal((await onServer(alertId)).state, "waiting");
  reachable();

  const letThrough = gate.hold(onPath("/v3/alerts"));
  await phone.alerts.gotIt(words);
  await eventually(async () => assert.equal((await phone.urgent.read(words)).gotIt, "off", "one press is on its way"));
  letThrough();
  await eventually(async () => {
    const { folded, outcome } = await phone.urgent.read(words);
    assert.ok(folded);
    assert.match(outcome, new RegExp(`^Got it ${TIME}$`));
  });
  await eventually(async () => assert.deepEqual([(await phone.cards.waiting()).length, (await phone.cards.inChat()).length], [0, 1], "it goes back to its place in the chat"));
  const { state, ackSource, closedAt } = await onServer(alertId);
  assert.deepEqual([state, ackSource, Boolean(closedAt), world.calls.length], ["acknowledged", "app", true, 0]);

  await phone.urgent.unfold(words);
  await eventually(async () => {
    const open = await phone.urgent.read(words);
    assert.match(open.now, new RegExp(`^Got it, you pressed it in the app at ${TIME}$`));
    assert.match(open.more, /Sent to Telegram.*No call was made/);
  });
  await phone.urgent.close(words);
  await eventually(async () => assert.ok((await phone.urgent.read(words)).folded));
}));

test("ALERT-2: when the countdown is over the alert says that her phone rings, and Got it hangs up", () => withAlerts({ waitMinutes: 0.06 }, async ({ phone, world, raise, onServer }) => {
  const words = "The disk is full";
  const alertId = await raise(words);
  assert.match((await phone.urgent.read(words)).now, /^(Calling you in 0:0\d|Placing the call|Calling you now)/);
  await eventually(async () => {
    const { now, more, gotIt } = await phone.urgent.read(words);
    assert.deepEqual([now, more, gotIt], ["Calling you now (call 1 of 3)", "Answer it, or press Got it here.", "on"]);
  });
  assert.deepEqual(world.calls.map(({ to, status }) => [to, status]), [["+35799000222", "ringing"]]);
  await phone.alerts.gotIt(words);
  await eventually(async () => assert.ok((await phone.urgent.read(words)).folded));
  await eventually(() => assert.equal(world.calls[0].status, "canceled", "the phone still rings"));
  assert.equal((await onServer(alertId)).ackSource, "app");
}));

test("ALERT-3: an alert confirmed in Telegram stays open to be read until its cross folds it", () => withAlerts({ waitMinutes: 2 }, async ({ phone, world, raise, onServer }) => {
  const words = "The backup did not run";
  const alertId = await raise(words);
  await eventually(() => assert.ok(world.messages[0]?.text.includes(words), "Telegram has not got it yet"));
  world.pressInTelegram(alertId);
  await eventually(async () => {
    const { now, canClose, folded, gotIt } = await phone.urgent.read(words);
    assert.match(now, new RegExp(`^Got it, you pressed it in Telegram at ${TIME}$`));
    assert.deepEqual([canClose, folded, gotIt], [true, false, undefined]);
  });
  assert.deepEqual([(await phone.cards.waiting()).length, (await phone.cards.inChat()).length], [0, 1]);
  await phone.urgent.close(words);
  await eventually(async () => assert.match((await phone.urgent.read(words)).outcome, new RegExp(`^Got it ${TIME}$`)));
  assert.ok((await onServer(alertId)).closedAt, "folded on every device");
}));

test("ALERT-4: an alert that could not leave the app says how to set alerts up, and is closed by its cross for good", () => withAlerts({}, async ({ phone, gate, raise, onServer }) => {
  const words = "The certificate expires today";
  const alertId = await raise(words);
  const { now, more, hint, canClose, gotIt } = await phone.urgent.read(words);
  assert.deepEqual([now, more, hint], ["Not sent outside the app", "Alerts aren't set up, so @drew could reach you only here.", "Set up alerts on your computer: Settings → Alerts."]);
  assert.deepEqual([canClose, gotIt], [true, undefined], "nothing to confirm: no call comes");

  const reachable = gate.drop(onPath("/v3/alerts"));
  await phone.urgent.close(words);
  await eventually(async () => assert.match((await phone.urgent.read(words)).failed, /^Could not close: .+\.$/));
  reachable();
  await phone.urgent.close(words);
  const closed = () => eventually(async () => assert.equal((await phone.urgent.read(words)).outcome, "Not sent"));
  await closed();
  assert.ok((await onServer(alertId)).closedAt);
  await phone.relaunch();
  await phone.openChat("Alerts");
  await closed();
}));

/** A virtual machine whose disk opens only with the key her server keeps: `asksToStart` is what its boot asks, over and over, until the key comes. */
function machine(name) {
  const identity = createDeviceIdentity(minutesAgo(0));
  const confirmKey = randomBytes(32);
  let start = randomBytes(32).toString("hex");
  const post = async (base, path, body) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  return {
    device: { deviceId: identity.originId, publicKeyDerBase64: identity.publicKeyDerBase64, role: "machine", name, machineId: name },
    async bringKey(base) {
      const [method, pathWithQuery] = ["PUT", "/v1/machine/disk-key/move"];
      const body = JSON.stringify({ record: { generation: 1, confirmKey: confirmKey.toString("hex"), wrappedKey: randomBytes(32).toString("hex") } });
      const response = await fetch(`${base}${pathWithQuery}`, { method, headers: { authorization: signHubRequest(identity, { method, pathWithQuery, body }), "content-type": "application/json" }, body });
      assert.equal(response.status, 200);
    },
    /** `again`: another boot, which she has not answered yet. */
    async asksToStart(base, { again = false } = {}) {
      if (again) start = randomBytes(32).toString("hex");
      const startHash = sha256Hex(start);
      const { nonce, status, error } = await post(base, "/v1/machine/unlock/nonce", { deviceId: identity.originId, startHash });
      if (!nonce) return { status, error };
      const mac = createHmac("sha256", confirmKey).update(machineUnlockText(identity.originId, 1, nonce, startHash)).digest("hex");
      return post(base, "/v1/machine/unlock", { deviceId: identity.originId, generation: 1, nonce, start, mac });
    }
  };
}

// The words that name the card, also once it asks whether to remove the machine.
const START = "“cloud-box”";
const labels = (card) => card.answers.map(({ label }) => label);
/** The card of a machine's start, wherever the phone shows it. */
const startCard = (phone) => eventually(() => phone.cards.read(START));

test("MACHINE-1: a machine's start waits for her yes on New chat, says where it came from, and a yes the server refuses says why and can be given again", () => {
  const box = machine("cloud-box");
  return withPhone({ hub: { rosterDevices: [box.device] } }, async ({ phone, hub }) => {
    await box.bringKey(hub.base);
    // It started once before, from this very address, and she said yes on her computer.
    const { requestId } = await box.asksToStart(hub.base);
    const [{ startHash }] = (await hub.call("GET", "/v1/machine-starts")).requests;
    await hub.call("POST", "/v1/machine-starts/confirm", { requestId, startHash });
    assert.equal((await box.asksToStart(hub.base)).state, "released");

    const elsewhere = await hub.composed.server.listenHttp(0, "::1");
    const fromElsewhere = `http://[::1]:${elsewhere.address().port}`;
    assert.equal((await box.asksToStart(fromElsewhere, { again: true })).state, "waiting-owner");
    await phone.relaunch();
    await toNewChat(phone);
    const card = await startCard(phone);
    assert.match(card.says, new RegExp(`Confirm the start of “cloud-box”\\? The disk opens only after confirmation\\. Remote VM\\. Requested at ${TIME} from ::1\\. From a new network \\(last time 127\\.0\\.0\\.1\\)`));
    assert.deepEqual(card.answers.map(({ label, about }) => [label, about]), [["Confirm the start", undefined], ["Remove machine…", "Erases its disk. The server stops releasing its key."]]);

    // The server came back from a copy of its disk: it lets no key go until her computer has checked its devices.
    await hub.composed.server.noteInstance("i-1");
    await hub.composed.server.noteInstance(undefined);
    await phone.cards.pick(START, "Confirm the start");
    await eventually(async () => assert.equal((await phone.cards.read(START)).why, "Your server answered 423: The server waits for its owner's computer before it releases disk keys."));
    await hub.call("PUT", "/v1/roster", { devices: [{ deviceId: hub.owner.originId, publicKeyDerBase64: hub.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }, box.device] });
    assert.equal((await box.asksToStart(fromElsewhere)).state, "waiting-owner", "a refused yes starts nothing");
    await phone.cards.pick(START, "Confirm the start");
    await phone.cards.gone(START);
    assert.equal((await box.asksToStart(fromElsewhere)).state, "released");
  });
});

test("MACHINE-2: over a chat a machine's start stands after the chat's own cards; Remove machine asks once more, can be taken back, and a machine she removed never starts again", () => {
  const box = machine("cloud-box");
  const at = minutesAgo(0);
  return withPhone({
    hub: { rosterDevices: [box.device] },
    seed: (hub) => hub.createChat("work", { title: "Work", participants: [DREW] })
  }, async ({ phone, hub, gate }) => {
    await box.bringKey(hub.base);
    await phone.openChat("Work");
    await phone.putAway();
    await box.asksToStart(hub.base);
    await phone.comeBack();
    await startCard(phone);
    await hub.raiseApproval("work", { id: "run", conversationId: "work", requesterParticipantId: DREW.id, requesterHandle: DREW.handle, requesterRoleConfigId: DREW.roleConfigId, status: "pending", createdAt: at, updatedAt: at,
      toolName: "app_tool_permission", capability: "permissions.request", summary: "Use Bash: npm test", request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: "npm test" } } });
    await eventually(async () => {
      const [own, start] = await phone.cards.waiting();
      assert.ok(own.says.includes("npm test"));
      assert.equal(start?.title, "Confirm the start of “cloud-box”?");
    });

    await phone.cards.pick(START, "Remove machine…");
    const sure = await eventually(async () => {
      const card = await phone.cards.read(START);
      assert.deepEqual(labels(card), ["Remove", "Cancel"]);
      return card;
    });
    assert.match(sure.says, /Remove “cloud-box”\?.*cannot erase its disk itself.*its disk cannot be opened again\. Chats stay on the server\./);
    await phone.cards.pick(START, "Cancel");
    await eventually(async () => assert.deepEqual(labels(await phone.cards.read(START)), ["Confirm the start", "Remove machine…"]));
    assert.equal(hub.requests.filter(onPath("/v1/machine-starts/remove")).length, 0, "nothing was removed yet");

    await phone.cards.pick(START, "Remove machine…");
    const reachable = gate.drop(onPath("/v1/machine-starts/remove"));
    await phone.cards.pick(START, "Remove");
    await eventually(async () => {
      const card = await phone.cards.read(START);
      assert.match(card.why, /^Could not reach your server/);
      assert.deepEqual([labels(card), card.answers.some(({ off }) => off)], [["Remove", "Cancel"], false]);
    });
    reachable();
    const letThrough = gate.hold(onPath("/v1/machine-starts/remove"));
    await phone.cards.pick(START, "Remove");
    await eventually(async () => {
      const card = await phone.cards.read(START);
      assert.deepEqual([card.faded, card.answers.every(({ off }) => off)], [true, true], "one answer is on its way");
    });
    letThrough();
    await phone.cards.gone(START);
    assert.ok((await phone.cards.read("npm test")).answers.length, "the chat's own card still waits");
    assert.deepEqual(await box.asksToStart(hub.base), { status: 410, error: "Its owner removed this machine; the server no longer releases its disk key." });
  });
});

test("MACHINE-3: a tapped notification of a machine's start shows its card over the open chat, or on New chat where none is open or the app was closed", () => {
  const box = machine("cloud-box");
  return withPhone({
    ...homeScreen(),
    hub: { rosterDevices: [box.device] },
    seed: (hub) => hub.createChat("work", { title: "Work", participants: [DREW] })
  }, async ({ phone, hub }) => {
    const opensIt = async (screen) => {
      await phone.shows(screen);
      await eventually(async () => {
        const opened = await phone.cards.opened();
        assert.deepEqual([opened?.title, opened && labels(opened)], ["Confirm the start of “cloud-box”?", ["Confirm the start", "Remove machine…"]], "the tap itself opens the card");
      });
    };
    await box.bringKey(hub.base);
    await phone.closeApp();
    await box.asksToStart(hub.base);
    await phone.lockScreen.ring();
    await phone.lockScreen.tap(START);
    await opensIt("new chat");
    await phone.goToChats();
    await phone.machines.tapNotification();
    await opensIt("new chat");
    await startCard(phone);
    await phone.openChat("Work");
    await startCard(phone);
    await phone.machines.tapNotification();
    await opensIt("chat");
    await eventually(async () => assert.deepEqual([await phone.screen(), (await phone.cards.waiting()).length], ["chat", 1]));
    await phone.cards.pick(START, "Confirm the start");
    await phone.cards.gone(START);
    assert.equal((await box.asksToStart(hub.base)).state, "released");
  });
});

test("WAKE: Settings wakes a machine, says so meanwhile, and says why where it could not", () => {
  const [refused, woken] = [machine("cloud-box"), machine("spare-box")];
  const instances = { "cloud-box": "i-0abcdef1234567890", "spare-box": "i-0fedcba9876543210" };
  const asked = [];
  async function fetchImpl(address, init) {
    if (!String(address).includes("ec2.")) return new Response("", { status: 201 });
    const request = `${address} ${init.body}`;
    asked.push(Object.keys(instances).find((name) => request.includes(instances[name])));
    return asked.at(-1) === "cloud-box"
      ? new Response("<Response><Errors><Error><Code>UnauthorizedOperation</Code></Error></Errors></Response>", { status: 403 })
      : new Response("<StartInstancesResponse/>", { status: 200 });
  }
  return withPhone({
    hub: { rosterDevices: [refused.device, woken.device], fetchImpl },
    seed: (hub) => hub.call("PUT", "/v1/machine-wake", { machines: Object.entries(instances).map(([machineId, instanceId]) => ({ machineId, instanceId, region: "us-east-1",
      credentials: { accessKeyId: "AKIAEXAMPLEWAKEKEY001", secretAccessKey: "syntheticSecretKeyForQaOnly00000", region: "us-east-1" } })) })
  }, async ({ phone, gate }) => {
    const row = async (name) => {
      const { says, offers } = (await phone.settings.read()).find(({ title }) => title === name);
      return { says, offers };
    };
    const offered = [{ label: "Wake", off: false }];
    await phone.goToChats();
    await phone.openSettings();
    await eventually(async () => assert.deepEqual(await row("cloud-box"), { says: "Asleep? Wake it to keep working.", offers: offered }));

    const reachable = gate.drop(onPath("/v1/phone/wake"));
    await phone.settings.press("cloud-box", "Wake");
    await eventually(async () => {
      const { says, offers } = await row("cloud-box");
      assert.match(says, /^Could not reach your server: /);
      assert.deepEqual(offers, offered, "she can press again");
    });
    reachable();

    const letThrough = gate.hold(onPath("/v1/phone/wake"));
    await phone.settings.press("cloud-box", "Wake");
    await eventually(async () => assert.deepEqual(await row("cloud-box"), { says: "Asking your server to start the machine…", offers: [{ label: "Waking…", off: true }] }));
    assert.deepEqual((await row("spare-box")).offers, offered, "the other one is not touched");
    letThrough();
    await eventually(async () => assert.deepEqual(await row("cloud-box"), { says: "AWS refused to start the machine (403: UnauthorizedOperation).", offers: offered }));

    await phone.settings.press("spare-box", "Wake");
    await eventually(async () => assert.equal((await row("spare-box")).says, "Starting the machine."));
    assert.deepEqual(asked, ["cloud-box", "spare-box"], "AWS is asked once for each");
  });
});
