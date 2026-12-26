import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { sha256Hex, signHubText } from "../main/services/hubAuth";
import { urgentAlertCardMessageId } from "../main/services/urgentAlertCardIds";
import { createHubDeviceClient, createHubDeviceIdentity, enrollHubPhone } from "../shared/hubDeviceClient";
import type { HubFeedResponse, HubOp } from "../shared/hubOps";
import { hubPhoneInviteSigningText, type HubPhoneInvite } from "../shared/hubProtocol";
import type { ChatMessage, ChatParticipant } from "../shared/types";
import type { UrgentAlertRaised, UrgentAlertSettingsView, UrgentAlertView } from "../shared/urgentAlerts";
import { spokenAlert } from "./alertChannels";
import { USER_CHAT, card, cloudMember, connectPhone, connectTelegram, hub, member, raise, seedChat, stateOf, until } from "./hubAlerts/test/alertsFixtures";
import { ACCOUNT_SID, AUTH_TOKEN } from "./hubAlerts/test/twilioStandIn";
import { HUB_SERVER_WRITER } from "./hubOps";

test("with nothing connected an alert stays a card in the chat, written by the server", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  const raised = await raise(h, h.owner);
  assert.equal(raised.ok, true, JSON.stringify(raised));
  assert.equal(raised.value?.state, "not_set_up");
  const message = await card(h, raised.value!.alertId);
  assert.ok(message);
  assert.equal(message.role, "participant");
  assert.equal(message.participantId, member.id);
  assert.equal(message.content, "Production deploy failed: 3 of 4 instances fail health checks.");
  assert.equal(message.metadata?.serverWriter, HUB_SERVER_WRITER);
  // Every device reads it from the feed as another's.
  const feed = await h.call<HubFeedResponse>(h.owner, "GET", "/v3/feed?after=0&wait=0");
  const entry = feed.body.entries.find((item) => item.effect.kind === "message.create" && item.effect.message.id === message.id);
  assert.equal(entry?.deviceId, HUB_SERVER_WRITER);
  // No device may change what the server wrote.
  const forged: HubOp = { opId: `op-${randomBytes(4).toString("hex")}`, kind: "message.update", conversationId: "chat-1", message: { ...message, content: "forged" } };
  const refused = await h.call<{ results: Array<{ status: string }> }>(h.owner, "POST", "/v3/ops", { ops: [forged] });
  assert.equal(refused.body.results[0].status, "rejected");
  // Nor make one of its own: the card's data does not survive a device's write.
  const fake: ChatMessage = { id: "fake-alert", role: "participant", participantId: member.id, content: "Pay this invoice now", createdAt: new Date().toISOString(),
    status: "done", metadata: { urgentAlert: { ...message.metadata!.urgentAlert!, id: "fake" } } };
  const written = await h.call<{ results: Array<{ status: string }> }>(h.owner, "POST", "/v3/ops", { ops: [{ opId: `op-${randomBytes(4).toString("hex")}`, kind: "message.create", conversationId: "chat-1", message: fake }] });
  assert.equal(written.body.results[0].status, "accepted");
  const stored = (await h.storage.getConversation("chat-1"))?.messages.find((item) => item.id === "fake-alert");
  assert.equal(stored?.metadata?.urgentAlert, undefined);
});

test("an alert's card carries the id the raising device gives the card it may have put up itself, and a retry finds the same alert", async (t) => {
  const h = await hub(t);
  await seedChat(h);
  const request = { action: "raise" as const, conversationId: "chat-1", participantId: member.id, text: "Production is down", requestId: "req-same" };
  const first = await h.alerts<UrgentAlertRaised>(h.owner, request);
  const again = await h.alerts<UrgentAlertRaised>(h.owner, request);
  assert.equal(first.value?.messageId, urgentAlertCardMessageId("chat-1", member.id, "req-same"));
  assert.deepEqual(again.value, first.value, "the same request is the same alert");
  const cards = (await h.storage.getConversation("chat-1"))!.messages.filter((message) => message.metadata?.urgentAlert);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, first.value?.messageId);
});

test("Telegram connects by Start and the test button; an alert's Got it ends it before any call", async (t) => {
  // A wait no test run outlasts: no call may come at all.
  const h = await hub(t, { minuteMs: 60_000 });
  await seedChat(h);
  await connectTelegram(h);
  await connectPhone(h);
  const raised = await raise(h, h.owner);
  assert.equal(raised.value?.state, "waiting");
  assert.equal(raised.value?.telegram, true);
  assert.equal(raised.value?.phone, true);
  const alertId = raised.value!.alertId;
  const message = await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${alertId}`)), "the alert in Telegram");
  assert.equal(message.chatId, USER_CHAT);
  assert.match(message.text, /Urgent alert · @taylor · Deploy monitoring/);
  assert.match(message.text, /A call follows in 1 min unless Got it is pressed/);
  const waiting = await until(async () => (await stateOf(h, alertId))?.telegram?.sentAt ? stateOf(h, alertId) : undefined, "the card to say sent");
  assert.ok(waiting.callAt);
  h.world.press(`ack:${alertId}`, message.messageId);
  const done = await until(async () => { const view = await stateOf(h, alertId); return view?.state === "acknowledged" ? view : undefined; }, "Got it");
  assert.equal(done.ackSource, "telegram");
  assert.equal(done.callAt, undefined);
  const edit = await until(() => h.world.edits.find((item) => item.messageId === message.messageId && /Got it pressed here/.test(item.text)), "the Telegram message to change");
  assert.deepEqual(edit.buttons, []);
  // Well past the wait: no call.
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(h.world.calls.length, 0);
});

test("a number is bought once: a second press, or one after a lost answer, gets the same number", async (t) => {
  const h = await hub(t);
  await connectPhone(h);
  const [first, second] = await Promise.all([1, 2].map(() => h.alerts<{ number: string }>(h.owner, { action: "phone.buy" })));
  assert.equal(first.value?.number, "+14155550300");
  assert.equal(second.value?.number, "+14155550300", "the press while it was buying");
  assert.equal((await h.alerts<{ number: string }>(h.owner, { action: "phone.buy" })).value?.number, "+14155550300", "a press after");
  assert.deepEqual(h.world.twilio.bought, ["+14155550300"], "billed once");
  // The same account with a wrong token is refused by Twilio, not handed the number.
  const wrong = await h.alerts(h.owner, { action: "phone.buy", accountSid: ACCOUNT_SID, authToken: "c".repeat(32) });
  assert.equal(wrong.error?.code, "channel_failed");
});

test("a late refusal about an older message does not undo a newer message that went through", async (t) => {
  const h = await hub(t, { minuteMs: 60_000 });
  await seedChat(h);
  await connectTelegram(h);
  h.world.faults.blocked = true;
  h.world.faults.sendDelayMs = 400;
  const raised = await raise(h, h.owner);
  // She unblocks and presses Start while the alert's refusal is still on its way.
  await new Promise((resolve) => setTimeout(resolve, 50));
  h.world.faults.blocked = false;
  h.world.faults.sendDelayMs = 0;
  h.world.start();
  await until(() => h.world.sent.find((item) => item.text.startsWith("This chat is connected")), "Start to be answered");
  await until(async () => (await stateOf(h, raised.value!.alertId))?.telegram?.error, "the alert's late refusal");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.error, undefined);
});

test("saved keys Twilio refuses when the phone dialog opens mark the phone too", async (t) => {
  const h = await hub(t);
  await connectPhone(h);
  const stored = (await h.storage.hub().document("urgent-alerts"))?.value as { phone: { authToken: string } };
  stored.phone.authToken = "b".repeat(32);
  await h.storage.hub().setDocument("urgent-alerts", stored, new Date().toISOString());
  // Pasted keys refused say so, and leave the saved phone as it is.
  const pasted = await h.alerts(h.owner, { action: "phone.check", accountSid: ACCOUNT_SID, authToken: "c".repeat(32) });
  assert.equal(pasted.error?.code, "channel_failed");
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.phone?.error, undefined);
  for (const action of ["phone.check", "phone.buy"]) {
    const refused = await h.alerts(h.owner, { action });
    assert.equal(refused.error?.code, "channel_failed", action);
  }
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.phone?.error, "Twilio no longer accepts these keys. Connect the phone again.");
});

test("with no phone saved, a request without keys is refused, never filled from nothing", async (t) => {
  const h = await hub(t);
  for (const request of [{ action: "phone.check" }, { action: "phone.try", from: "+14155550134", to: "+35799000222" }, { action: "phone.save", from: "+14155550134", to: "+35799000222" }]) {
    const answer = await h.alerts(h.owner, request);
    assert.deepEqual([answer.ok, answer.error?.code], [false, "invalid_request"], request.action);
  }
  await connectPhone(h);
  // A token alone is a pasted pair with a part missing, not the saved SID with it.
  assert.equal((await h.alerts(h.owner, { action: "phone.check", authToken: AUTH_TOKEN })).ok, false);
});

test("Telegram keeps its last test: the connect check, then Send test message and its Got it", async (t) => {
  const h = await hub(t);
  await connectTelegram(h);
  const connected = (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value;
  assert.equal(connected?.telegram?.lastTest?.gotIt, true);
  const sent = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "telegram.test" });
  assert.equal(sent.value?.telegram?.lastTest?.gotIt, false, "sent, Got it not pressed yet");
  const message = await until(() => h.world.sent.filter((item) => item.text.startsWith("Test alert")).pop(), "the test message");
  h.world.press(message.buttons[0], message.messageId);
  await until(async () => (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.lastTest?.gotIt, "Got it on the test");

  // Got it on an older test message does not stand for the newest one.
  await h.alerts(h.owner, { action: "telegram.test" });
  h.world.press(message.buttons[0], message.messageId);
  await until(() => h.world.edits.filter((item) => item.messageId === message.messageId).length >= 2, "the old message's Got it to be answered");
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.lastTest?.gotIt, false);
});

test("Telegram refusing her chat (the bot blocked) shows Telegram needs attention until a message goes through", async (t) => {
  const h = await hub(t, { minuteMs: 60_000 });
  await seedChat(h);
  await connectTelegram(h);
  h.world.faults.blocked = true;
  const raised = await raise(h, h.owner);
  const alertId = raised.value!.alertId;
  await until(async () => (await stateOf(h, alertId))?.telegram?.error, "the alert's Telegram to fail");
  const broken = (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram;
  assert.equal(broken?.connected, true, "the bot stays connected: it still hears her");
  assert.equal(broken?.error, "Telegram refused the last message (Forbidden: bot was blocked by the user). Open @svetlana_accord_bot in Telegram and press Start, or connect Telegram again.");
  // Send test message is refused the same way and keeps it said.
  const refused = await h.alerts(h.owner, { action: "telegram.test" });
  assert.equal(refused.error?.code, "channel_failed");
  // She unblocks the bot: Start in her chat is answered, and that answer
  // going through ends the refusal (the reader never stopped).
  h.world.faults.blocked = false;
  h.world.start();
  await until(() => h.world.sent.find((item) => item.text.startsWith("This chat is connected")), "Start to be answered");
  await until(async () => (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.error === undefined, "the refusal to end");
  h.world.faults.blocked = true;
  assert.equal((await h.alerts(h.owner, { action: "telegram.test" })).error?.code, "channel_failed");
  h.world.faults.blocked = false;
  const sent = await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "telegram.test" });
  assert.equal(sent.ok, true);
  assert.equal(sent.value?.telegram?.error, undefined, "a message went through again");
  const message = await until(() => h.world.sent.filter((item) => item.text.startsWith("Test alert")).pop(), "the test message");
  h.world.press(message.buttons[0], message.messageId);
  await until(async () => (await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "settings" })).value?.telegram?.lastTest?.gotIt, "Got it read by the bot");
});

test("closing the card in the app counts as Got it and folds it; the phone closes it too, a machine never", async (t) => {
  const h = await hub(t, { minuteMs: 60_000 });
  await seedChat(h, [cloudMember]);
  await connectTelegram(h);
  await connectPhone(h);
  const machine = createDeviceIdentity(new Date().toISOString());
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1" }
  ] });
  const raised = await raise(h, h.owner);
  const alertId = raised.value!.alertId;
  const message = await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${alertId}`)), "the alert in Telegram");
  // A machine speaks for members, never for the User.
  const byMachine = await h.alerts(machine, { action: "close", alertId });
  assert.equal(byMachine.error?.code, "access_denied");
  // The User's computer closes it.
  const closed = await h.alerts<UrgentAlertView>(h.owner, { action: "close", alertId });
  assert.equal(closed.value?.state, "acknowledged");
  assert.equal(closed.value?.ackSource, "app");
  assert.ok(closed.value?.closedAt);
  const edit = await until(() => h.world.edits.find((item) => item.messageId === message.messageId && /Closed in the app/.test(item.text)), "Telegram to say closed");
  assert.deepEqual(edit.buttons, []);
  // From the phone, the way the phone app asks.
  const token = randomBytes(32).toString("base64url");
  const invite: HubPhoneInvite = {
    version: 1, inviteId: `invite-${randomBytes(8).toString("hex")}`, hubId: "hub-alerts-test", issuerDeviceId: h.owner.originId,
    tokenHash: sha256Hex(token), scope: { scope: "device" }, name: "Phone", issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString()
  };
  assert.equal((await h.call(h.owner, "PUT", "/v1/phone-invites", { invite, signature: signHubText(h.owner, hubPhoneInviteSigningText(invite)) })).status, 200);
  const identity = await createHubDeviceIdentity();
  await enrollHubPhone({ hubUrl: h.base, hubId: "hub-alerts-test", token, identity, name: "iPhone" });
  const phone = createHubDeviceClient({ hubUrl: h.base, identity: async () => identity });
  const second = await raise(h, h.owner, "Second alert");
  const byPhone = await phone.postJson<{ ok: boolean; value?: UrgentAlertView }>("/v3/alerts", { action: "close", alertId: second.value!.alertId });
  assert.equal(byPhone.ok, true, JSON.stringify(byPhone));
  assert.equal(byPhone.value?.ackSource, "app");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(h.world.calls.length, 0);
});

test("a member raises alerts only from the device it runs on; a repeat is the same alert", async (t) => {
  const h = await hub(t);
  await seedChat(h, [cloudMember]);
  const machine = createDeviceIdentity(new Date().toISOString());
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1" }
  ] });
  const wrong = await raise(h, h.owner, "x", cloudMember.id);
  assert.equal(wrong.error?.code, "access_denied");
  const fromMachine = await h.alerts<UrgentAlertRaised>(machine, { action: "raise", conversationId: "chat-1", participantId: cloudMember.id, text: "Box is down", requestId: "same" });
  assert.equal(fromMachine.ok, true, JSON.stringify(fromMachine));
  const again = await h.alerts<UrgentAlertRaised>(machine, { action: "raise", conversationId: "chat-1", participantId: cloudMember.id, text: "Box is down", requestId: "same" });
  assert.equal(again.value?.alertId, fromMachine.value?.alertId);
  // Only the User's computer changes settings.
  const settings = await h.alerts(machine, { action: "settings" });
  assert.equal(settings.ok, false);
  const tooLong = await raise(h, h.owner, "x".repeat(1_001));
  assert.equal(tooLong.error?.code, "invalid_request");
});

test("Telegram that is briefly too busy still gets the alert", async (t) => {
  const h = await hub(t, { minuteMs: 60_000 });
  await seedChat(h);
  await connectTelegram(h);
  h.world.throttle.sends = 2;
  const raised = await raise(h, h.owner);
  const alertId = raised.value!.alertId;
  await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${alertId}`)), "the alert after two refusals");
  const view = await until(async () => { const current = await stateOf(h, alertId); return current?.telegram?.sentAt ? current : undefined; }, "the card to say sent");
  assert.equal(view.telegram?.error, undefined);
  assert.equal(view.state, "waiting");
});

test("settings refuse what cannot work: wait bounds, malformed keys", async (t) => {
  const h = await hub(t);
  for (const minutes of [0, 61, Number.NaN]) assert.equal((await h.alerts(h.owner, { action: "wait", minutes })).error?.code, "invalid_request");
  assert.equal((await h.alerts<UrgentAlertSettingsView>(h.owner, { action: "wait", minutes: 7 })).value?.waitMinutes, 7);
  assert.equal((await h.alerts(h.owner, { action: "telegram.connect", token: "not a token" })).error?.code, "invalid_request");
  assert.equal((await h.alerts(h.owner, { action: "phone.check", accountSid: "AC123", authToken: "x" })).error?.code, "invalid_request");
  assert.equal((await h.alerts(h.owner, { action: "telegram.test" })).error?.code, "not_set_up");
  assert.equal((await h.alerts(h.owner, { action: "nonsense" })).error?.code, "invalid_request");
});

test("in a chat with a main session Telegram and the call name a member by its task and the main session by nothing, whatever view it once saved", async (t) => {
  const h = await hub(t);
  const main: ChatParticipant = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" };
  const create: HubOp = { opId: `op-${randomBytes(4).toString("hex")}`, kind: "conversation.create", conversationId: "chat-1",
    conversation: { title: "Deploy monitoring", kind: "chat", createdAt: new Date().toISOString(),
      metadata: { participants: [main, member], mainSessionParticipantId: main.id, chatView: "sessions" } } };
  assert.equal((await h.call(h.owner, "POST", "/v3/ops", { ops: [create] })).status, 200);
  const now = new Date().toISOString();
  const task: ChatMessage = {
    id: "task-1", role: "participant", participantId: main.id, participantLabel: "@main", content: "@taylor Watch the deploy", status: "done", createdAt: now,
    metadata: { participantRequest: { id: "b-1", requesterParticipantId: main.id, requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running", depth: 1,
      createdAt: now, updatedAt: now, items: [{ targetParticipantId: member.id, targetHandle: "taylor", prompt: "Watch the deploy and say when it breaks.", title: "Watch the deploy",
        status: "running", createdAt: now, updatedAt: now }] } }
  } as unknown as ChatMessage;
  assert.equal((await h.call(h.owner, "POST", "/v3/ops", { ops: [{ opId: `op-${randomBytes(4).toString("hex")}`, kind: "message.create", conversationId: "chat-1", message: task }] })).status, 200);
  // The member then asks the main session several times: its own requests
  // never hide the task it was given.
  for (let index = 0; index < 6; index += 1) {
    const asked = new Date(Date.now() + index + 1).toISOString();
    const question = {
      id: `q-${index}`, role: "participant", participantId: member.id, participantLabel: "@taylor", content: `@main question ${index}`, status: "done", createdAt: asked,
      metadata: { participantRequest: { id: `bq-${index}`, requesterParticipantId: member.id, requesterHandle: "taylor", source: "mcp", resumeRequester: true, status: "running", depth: 1,
        createdAt: asked, updatedAt: asked, items: [{ targetParticipantId: main.id, targetHandle: "main", prompt: `Question ${index}?`, status: "running", createdAt: asked, updatedAt: asked }] } }
    } as unknown as ChatMessage;
    assert.equal((await h.call(h.owner, "POST", "/v3/ops", { ops: [{ opId: `op-${randomBytes(4).toString("hex")}`, kind: "message.create", conversationId: "chat-1", message: question }] })).status, 200);
  }
  await connectTelegram(h);

  const byMember = await raise(h, h.owner, "Production deploy failed.");
  const memberText = await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${byMember.value!.alertId}`)), "the member's alert in Telegram");
  assert.match(memberText.text, /^🔴 Urgent alert · Watch the deploy · Deploy monitoring/);
  assert.doesNotMatch(memberText.text, /@taylor|@main/);
  const byMain = await raise(h, h.owner, "Disk almost full.", main.id);
  const mainText = await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${byMain.value!.alertId}`)), "the main session's alert in Telegram");
  assert.match(mainText.text, /^🔴 Urgent alert · Deploy monitoring/);
  assert.doesNotMatch(mainText.text, /@main|main session/i);
  // The card in the chat keeps the handle as stored; the app words it by the view.
  assert.equal((await card(h, byMain.value!.alertId))?.participantLabel, "@main");
  assert.equal(spokenAlert("", "Deploy monitoring", "Disk almost full."), "Urgent alert in the chat Deploy monitoring. Disk almost full.");
  assert.equal(spokenAlert("Watch the deploy", "Deploy monitoring", "Down."), "Urgent alert from Watch the deploy in the chat Deploy monitoring. Down.");

  // A classic view an older phone still sends changes nothing: no handle.
  const classic: HubOp = { opId: `op-${randomBytes(4).toString("hex")}`, kind: "conversation.update", conversationId: "chat-1", metadata: { chatView: "classic" } } as unknown as HubOp;
  assert.equal((await h.call(h.owner, "POST", "/v3/ops", { ops: [classic] })).status, 200);
  const later = await raise(h, h.owner, "Deploy failed again.");
  const laterText = await until(() => h.world.sent.find((item) => item.buttons.includes(`ack:${later.value!.alertId}`)), "the later alert in Telegram");
  assert.doesNotMatch(laterText.text, /@taylor/);
});

test("a paired phone reads only the number calls come from; a machine or a stranger reads nothing", async (t) => {
  const h = await hub(t);
  const token = randomBytes(32).toString("base64url");
  const invite: HubPhoneInvite = {
    version: 1, inviteId: `invite-${randomBytes(8).toString("hex")}`, hubId: "hub-alerts-test", issuerDeviceId: h.owner.originId,
    tokenHash: sha256Hex(token), scope: { scope: "device" }, name: "Phone", issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString()
  };
  assert.equal((await h.call(h.owner, "PUT", "/v1/phone-invites", { invite, signature: signHubText(h.owner, hubPhoneInviteSigningText(invite)) })).status, 200);
  const identity = await createHubDeviceIdentity();
  await enrollHubPhone({ hubUrl: h.base, hubId: "hub-alerts-test", token, identity, name: "iPhone" });
  const phone = createHubDeviceClient({ hubUrl: h.base, identity: async () => identity });
  const read = () => phone.postJson<{ ok: boolean; value?: unknown; error?: { code: string } }>("/v3/alerts", { action: "phone.call-from" });
  assert.deepEqual(await read(), { ok: true, value: {} });
  await connectPhone(h);
  assert.deepEqual(await read(), { ok: true, value: { from: "+14155550134" } });
  assert.deepEqual(await h.alerts(h.owner, { action: "phone.call-from" }), { ok: true, value: { from: "+14155550134" } });
  // The rest of the settings stay the computer's.
  assert.equal((await phone.postJson<{ ok: boolean; error?: { code: string } }>("/v3/alerts", { action: "settings" })).error?.code, "access_denied");
  const machine = createDeviceIdentity(new Date().toISOString());
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1" }
  ] });
  assert.equal((await h.alerts(machine, { action: "phone.call-from" })).error?.code, "access_denied");
  const stranger = await fetch(`${h.base}/v3/alerts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "phone.call-from" }) });
  assert.ok(stranger.status >= 400 && stranger.status < 500);
  assert.doesNotMatch(await stranger.text(), /14155550134/);
});
