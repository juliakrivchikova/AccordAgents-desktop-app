import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceIdentity } from "../main/services/deviceIdentity";
import { hubCertificateCrypto } from "../main/services/hubAuth";
import { StorageService } from "../main/services/storage";
import { storageParts } from "../main/services/storage/test/storageParts";
import { createHubDeviceIdentity, hubTurnRunId, signHubRequestWeb } from "../shared/hubDeviceClient";
import type { HubOp, HubOpsResponse } from "../shared/hubOps";
import { verifyHubPhoneCertificate, verifyHubPhoneEnrollment, type HubPhoneCertificate, type HubRosterResponse } from "../shared/hubProtocol";
import { encodeMachineProgress } from "../shared/machineProgress";
import { lastMemberTurnEnd } from "../shared/forkToNewChat";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ReviewProgress } from "../shared/types";
import { HubWaker } from "./hubPhoneState";
import { HubRetention, HUB_RETENTION_DEFAULTS } from "./hubRetention";
import { hub, pairPhone } from "./test/hubPhoneFixtures";

type Identity = ReturnType<typeof createDeviceIdentity>;

/** Operations a device writes, signed as the request that carries them. */
function writer(h: Awaited<ReturnType<typeof hub>>) {
  let count = 0;
  const opId = () => `op-${++count}-${randomBytes(3).toString("hex")}`;
  const write = async (identity: Identity, ...ops: HubOp[]) => {
    const answer = await h.call(identity, "POST", "/v3/ops", { ops });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    await h.settle();
    return answer.body as unknown as HubOpsResponse;
  };
  return { opId, write };
}

/** The User's message as the phone writes it: its id is its operation's. */
function phoneMessage(content: string, targets: string[], extra: Partial<ChatMessage["metadata"]> = {}): ChatMessage {
  const messageId = crypto.randomUUID();
  return { id: messageId, role: "user", content, createdAt: new Date().toISOString(), status: "done",
    metadata: { appMessageSource: "mobile-relay", mobileEventId: messageId, threadId: messageId, deliveryTargets: targets, ...extra } as ChatMessage["metadata"] };
}

const machineMember: ChatParticipant = { id: "p-box", handle: "box", roleConfigId: "software-engineer", kind: "claude-code", homeMachineId: "m-1" };
const localMember: ChatParticipant = { id: "p-mac", handle: "mac", roleConfigId: "software-engineer", kind: "codex-cli" };

async function seedChat(h: Awaited<ReturnType<typeof hub>>, machine: Identity) {
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" },
    { deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1" }
  ] });
  const ops = writer(h);
  await ops.write(h.owner, { opId: ops.opId(), kind: "conversation.create", conversationId: "chat-1",
    conversation: { title: "Work", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [machineMember, localMember] } } });
  return ops;
}

test("a phone's message is an operation the server takes once, asking a turn of each member it names", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { identity, client, answer } = await pairPhone(h);
  assert.equal(answer.deviceId, identity.deviceId);
  const message = phoneMessage("@box please look", [machineMember.id]);
  const op: HubOp = { opId: message.id, kind: "message.create", conversationId: "chat-1", message };
  const first = await client.postOps([op]);
  assert.deepEqual(first.results.map((result) => result.status), ["accepted"]);
  // The same operation again (an answer lost on the way): the same one, never a second copy.
  const again = await client.postOps([op]);
  assert.deepEqual(again.results.map((result) => result.status), ["duplicate"]);
  assert.equal(again.results[0].status === "duplicate" && first.results[0].status === "accepted" && again.results[0].seq, first.results[0].status === "accepted" && first.results[0].seq);
  await h.settle();
  const timeline = await client.getJson<{ events: Array<{ messageId: string; mobileEventId?: string; role: string; turns?: Array<{ participantId: string; runId: string; state: string }> }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  const rows = timeline.events.filter((event) => event.messageId === message.id);
  assert.equal(rows.length, 1, "one message, however often it was sent");
  assert.equal(rows[0].role, "you");
  assert.equal(rows[0].mobileEventId, message.id, "the phone's own row settles on it");
  // The turn the message asks of the member, the same id on every device.
  assert.deepEqual(rows[0].turns, [{ participantId: machineMember.id, runId: hubTurnRunId(message.id, machineMember.id), state: "requested" }]);
  assert.equal(hubTurnRunId(message.id, machineMember.id), `turn-${message.id}-${machineMember.id}`);
  // Taken by the member's own device: the page says so.
  await write(machine, { opId: opId(), kind: "turn.claim", conversationId: "chat-1", runId: hubTurnRunId(message.id, machineMember.id), messageId: message.id, participantId: machineMember.id });
  const claimed = await client.getJson<{ events: Array<{ messageId: string; turns?: Array<{ state: string }> }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(claimed.events.find((event) => event.messageId === message.id)?.turns?.map((turn) => turn.state), ["claimed"]);
  // A phone does not write a member's message, and nobody reuses its id.
  const asMember = await client.postOps([{ opId: crypto.randomUUID(), kind: "message.create", conversationId: "chat-1",
    message: { id: crypto.randomUUID(), role: "participant", participantId: machineMember.id, content: "forged", createdAt: new Date().toISOString(), status: "done" } }]);
  assert.equal(asMember.results[0].status, "rejected");
  const reused = await write(h.owner, { opId: message.id, kind: "message.create", conversationId: "chat-1", message: phoneMessage("again", []) });
  assert.equal(reused.results[0].status, "rejected");
});

test("a chat archived while a phone has it open leaves the list, and its page still comes, saying it is archived, with what the archive stopped", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const at = new Date().toISOString();
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1",
    message: { id: "running-1", role: "participant", participantId: localMember.id, content: "", createdAt: at, status: "pending" } as ChatMessage });
  type Page = { archived?: boolean; events: Array<{ messageId: string; status?: string; content?: string }> };
  const open = await client.getJson<Page>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.equal(open.archived, undefined);
  // The computer archives it: the archive stops its member and says so.
  await write(h.owner, { opId: opId(), kind: "conversation.update", conversationId: "chat-1", metadata: { archived: true } });
  await write(h.owner,
    { opId: opId(), kind: "message.update", conversationId: "chat-1",
      message: { id: "running-1", role: "participant", participantId: localMember.id, content: "Interrupted: the chat was archived.", createdAt: at, status: "error" } as ChatMessage },
    { opId: opId(), kind: "message.create", conversationId: "chat-1",
      message: { id: "note-1", role: "system", content: "@mac was interrupted: the chat was archived.", createdAt: new Date().toISOString(), status: "done" } as ChatMessage });
  const chats = await client.getJson<{ chats: Array<{ id: string }> }>("/v1/phone/chats");
  assert.equal(chats.chats.some((chat) => chat.id === "chat-1"), false, "out of the list, as the desktop's Recents");
  const page = await client.getJson<Page>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.equal(page.archived, true);
  const stopped = page.events.find((event) => event.messageId === "running-1");
  assert.deepEqual([stopped?.status, stopped?.content], ["error", "Interrupted: the chat was archived."], "the turn it showed running ended, saying the archive stopped it");
  // A turn it showed running is read by itself too (how a phone learns it ended).
  const one = await client.getJson<Page>("/v1/phone/timeline", { conversationId: "chat-1", messageId: "running-1" });
  assert.equal(one.events[0]?.status, "error");
});

test("a machine's card on the server is the phone's card: it rings once, an answer from the phone waits, and settled it leaves", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  await client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/phone-1", keys: { p256dh: "x", auth: "y" } });
  const approval: ChatAppToolApproval = {
    id: "approval-1", conversationId: "chat-1", requesterParticipantId: machineMember.id, requesterHandle: "box", requesterRoleConfigId: "software-engineer",
    toolName: "app_artifact_create", capability: "artifacts.write" as ChatAppToolApproval["capability"], status: "pending", request: {} as ChatAppToolApproval["request"],
    summary: "Create a document", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), homeMachineId: "m-1"
  };
  const raise = () => write(machine, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: approval.id, cardKind: "permission", participantId: machineMember.id, card: { approval } });
  await raise();
  // Raised again while it waits (its device restarted): still one ring.
  await raise();
  let timeline = await client.getJson<{ cards: Array<{ id: string; kind: string; status: string; title: string; options: Array<{ id: string }> }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.kind, card.status, card.title]), [["approval-1", "permission", "pending", "Create a document"]]);
  assert.deepEqual(timeline.cards[0].options.map((option) => option.id), ["allow", "deny"]);
  const chats = await client.getJson<{ chats: Array<{ id: string; pendingCards?: Array<{ id: string }> }> }>("/v1/phone/chats");
  assert.deepEqual(chats.chats.find((chat) => chat.id === "chat-1")?.pendingCards?.map((card) => card.id), ["approval-1"]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.rings.length, 1, "rung once for the card");
  const notices = await client.getJson<{ notices: Array<{ kind: string; conversationId: string; body: string; seq: number; messageId?: string }>; head: number }>("/v1/phone/notices");
  assert.deepEqual(notices.notices.map((notice) => [notice.kind, notice.conversationId, notice.body, notice.messageId]), [["approval", "chat-1", "@box is waiting for your answer.", undefined]],
    "a permission names no message: it waits at the chat's end");
  await client.postJson("/v1/phone/seen", { through: notices.head });
  assert.deepEqual((await client.getJson<{ notices: unknown[] }>("/v1/phone/notices")).notices, [], "seen is not shown again");
  // Answered on the phone: the server holds the answer, the card waits for the machine.
  const waiting = (h.waker as unknown as { waiting: Map<string, { hubSeq: number }> }).waiting;
  assert.equal(waiting.has("m-1"), false, "nothing for the machine to do before the answer");
  const answered = await client.postOps([{ opId: crypto.randomUUID(), kind: "card.answer", conversationId: "chat-1", cardId: approval.id, answer: { approve: true } }]);
  assert.equal(answered.results[0].status, "accepted");
  await h.settle();
  // The answer is the machine's to apply: a stopped machine is woken for it.
  for (let i = 0; i < 50 && !waiting.has("m-1"); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(waiting.get("m-1")?.hubSeq, answered.results[0].status === "accepted" ? answered.results[0].seq : -1, "the answer is work for the member's machine");
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.status, (card as { waiting?: boolean }).waiting, (card as { outcome?: string }).outcome]),
    [["approval-1", "answered", true, "Allowed. Waiting for it to be applied."]]);
  const listed = await client.getJson<{ chats: Array<{ id: string; pendingCards?: unknown[] }> }>("/v1/phone/chats");
  assert.deepEqual(listed.chats.find((chat) => chat.id === "chat-1")?.pendingCards, [], "nothing waits for the User any more");
  // A second answer (another device, a second tap) is refused, with its reason.
  const second = await client.postOps([{ opId: crypto.randomUUID(), kind: "card.answer", conversationId: "chat-1", cardId: approval.id, answer: { approve: false } }]);
  assert.deepEqual(second.results.map((result) => result.status === "rejected" ? result.reason : result.status), ["This card was already answered."]);
  // The machine applied it: the card leaves the phone's views.
  await write(machine, { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: approval.id, outcome: { applied: true } });
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards, []);
});

test("a member's choice raised on the server stands under its message, and its answer is the record once settled", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const choice = { id: "choice-1", title: "Target", question: "Where should it go?", options: [{ id: "a", label: "Staging" }, { id: "b", label: "Main" }],
    recommendedOptionId: "a", status: "pending" as const };
  const asking: ChatMessage = { id: "ask-1", role: "participant", participantId: localMember.id, participantLabel: "@mac", content: "Which one?", status: "done",
    createdAt: new Date().toISOString(), metadata: { pendingChoice: choice } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: asking });
  await write(h.owner, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: choice.id, cardKind: "choice", participantId: localMember.id, messageId: asking.id,
    card: { choice, sourceMessageId: asking.id } });
  await h.settle();
  const notices = await client.getJson<{ notices: Array<{ kind: string; messageId?: string; threadRootId?: string }> }>("/v1/phone/notices");
  assert.deepEqual(notices.notices.filter((notice) => notice.kind === "approval").map((notice) => [notice.messageId, notice.threadRootId]), [["ask-1", undefined]],
    "a tap on the choice's notification lands on the message it waits under");
  let timeline = await client.getJson<{ cards: Array<{ id: string; kind: string; status: string; sourceMessageId?: string; requesterLabel?: string; recommendedOptionId?: string; outcome?: string }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.kind, card.status, card.sourceMessageId, card.requesterLabel, card.recommendedOptionId]),
    [["choice-1", "choice", "pending", "ask-1", "@mac", "a"]]);
  await client.postOps([{ opId: crypto.randomUUID(), kind: "card.answer", conversationId: "chat-1", cardId: choice.id, answer: { selectedOptionId: "b" } }]);
  await h.settle();
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.status, card.outcome]), [["choice-1", "answered", "Main"]]);
  // The member's device applied it: its message says what was chosen, and the card is settled.
  await write(h.owner, { opId: opId(), kind: "message.update", conversationId: "chat-1",
    message: { ...asking, metadata: { pendingChoice: { ...choice, status: "selected", selectedOptionId: "b" } } as ChatMessage["metadata"] } });
  await write(h.owner, { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: choice.id, outcome: { applied: true } });
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  // Opened, as on the desktop: the question, the options, the one picked.
  const record = (timeline.cards[0] as { used?: { summary?: string; options?: Array<{ id: string; picked?: boolean; recommended?: boolean }> } }).used;
  assert.equal(record?.summary, "Where should it go?");
  assert.deepEqual(record?.options?.map((option) => [option.id, Boolean(option.recommended), Boolean(option.picked)]), [["a", true, false], ["b", false, true]]);
});

test("an approved removal on the server waits on the phone, however many cards come after it, until its device settles it", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const at = () => new Date().toISOString();
  const removal: ChatAppToolApproval = {
    id: "removal-1", conversationId: "chat-1", requesterParticipantId: machineMember.id, requesterHandle: "box", requesterRoleConfigId: "software-engineer",
    toolName: "app_participants_request_change", capability: "participants.manage", status: "pending", approvalScope: "once",
    request: { kind: "participant_removal", operations: [{ type: "remove_participant_from_chat", participantId: localMember.id, handle: "mac" }] },
    summary: "Remove @mac from this chat", createdAt: at(), updatedAt: at(), homeMachineId: "m-1"
  };
  await write(machine, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: removal.id, cardKind: "roster", participantId: machineMember.id, card: { approval: removal } });
  let timeline = await client.getJson<{ cards: Array<{ id: string; status: string; waiting?: boolean; title: string; outcome?: string; options: Array<{ label: string }> }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.title, card.options.map((option) => option.label)]),
    [["@box wants to remove @mac from this chat", ["Yes, remove @mac", "No, keep @mac in this chat"]]], "in the desktop card's words");
  await client.postOps([{ opId: crypto.randomUUID(), kind: "card.answer", conversationId: "chat-1", cardId: removal.id, answer: { approve: true } }]);
  // Many cards after it, raised and settled (a member asking permission after permission).
  for (let index = 0; index < 40; index += 1) {
    const other = { ...removal, id: `answered-${index}`, toolName: "app_artifact_create", capability: "artifacts.write" as ChatAppToolApproval["capability"],
      request: {} as ChatAppToolApproval["request"], summary: "Create a document" };
    await write(machine, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: other.id, cardKind: "permission", participantId: machineMember.id, card: { approval: other } },
      { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: other.id, outcome: { withdrawn: true } });
  }
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.status, card.waiting, card.title, card.outcome]),
    [["removal-1", "answered", true, "Removal approved", "Waiting for running turns to finish and for Cloud box to apply it, then @mac leaves this chat."]]);
  await write(machine, { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: removal.id, outcome: { applied: true } });
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards, [], "applied: gone from the phone");
});

test("a machine's live progress shows as the pending row with the turn it is, the reply settling it rings the phone, and an open app is not rung", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client, identity } = await pairPhone(h);
  await client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/phone-2", keys: { p256dh: "x", auth: "y" } });
  const asked = phoneMessage("@box go", [machineMember.id]);
  await client.postOps([{ opId: asked.id, kind: "message.create", conversationId: "chat-1", message: asked }]);
  const runId = hubTurnRunId(asked.id, machineMember.id);
  const pending: ChatMessage = { id: "bubble-1", role: "participant", participantId: machineMember.id, participantLabel: "@box", content: "", createdAt: new Date().toISOString(), status: "pending",
    metadata: { runId, sourceMessageId: asked.id } as ChatMessage["metadata"] };
  await write(machine, { opId: opId(), kind: "turn.claim", conversationId: "chat-1", runId, messageId: asked.id, participantId: machineMember.id },
    { opId: opId(), kind: "message.create", conversationId: "chat-1", message: pending });
  const progress: ReviewProgress = { runId, phase: "debate", message: "working", createdAt: new Date().toISOString(),
    agentProgress: { participantId: machineMember.id, participantLabel: "@box", state: "running", messageId: "bubble-1", partialContent: "Half of the answer" } } as ReviewProgress;
  const frame = encodeMachineProgress(undefined, progress, { conversationId: "chat-1", streamId: "stream-1", sequence: 1 });
  assert.equal((await h.call(machine, "POST", "/v1/progress", { frames: [frame] })).status, 200, "a machine posts its members' progress");
  await h.settle();
  const live = await client.getJson<{ events: Array<{ id: string; content: string; status: string; runId: string; participantId?: string; sourceMessageId?: string }> }>("/v1/phone/progress", { conversationId: "chat-1" });
  assert.deepEqual(live.events.map((event) => [event.id, event.content, event.status, event.runId, event.participantId, event.sourceMessageId]),
    [["bubble-1", "Half of the answer", "pending", runId, machineMember.id, asked.id]], "with what a Stop names its turn by");
  // The phone is looking (its wait for news is open): not rung.
  const changes = await client.getJson<{ instance: string; seq: number }>("/v1/phone/changes", { instance: "none", after: 0 });
  const waiting = client.getJson("/v1/phone/changes", { instance: changes.instance, after: changes.seq, waitMs: 3000 }, { timeoutMs: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(h.phone.isActive(identity.deviceId));
  await write(machine, { opId: opId(), kind: "message.update", conversationId: "chat-1", message: { ...pending, content: "The whole answer", status: "done" } });
  await waiting;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.rings.length, 0, "an open app shows the reply itself");
  const after = await client.getJson<{ events: unknown[] }>("/v1/phone/progress", { conversationId: "chat-1" });
  assert.deepEqual(after.events, [], "a settled reply has no live row");
  const notices = await client.getJson<{ notices: Array<{ kind: string; body: string; messageId?: string; threadRootId?: string }> }>("/v1/phone/notices");
  assert.deepEqual(notices.notices.map((notice) => [notice.kind, notice.body, notice.messageId, notice.threadRootId]), [["reply", "@box replied.", "bubble-1", undefined]],
    "a notice names who, not what, and the reply a tap lands on");
});

test("a reply in a thread rings with its thread, so a tap opens the thread on it", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  await client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/phone-3", keys: { p256dh: "x", auth: "y" } });
  const root: ChatMessage = { id: "root-1", role: "user", content: "@box look at this", createdAt: new Date().toISOString(), status: "done" };
  const reply: ChatMessage = { id: "thread-reply-1", role: "participant", participantId: machineMember.id, participantLabel: "@box", content: "Looked.",
    createdAt: new Date().toISOString(), status: "done", metadata: { chatThreadRootId: root.id } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: root });
  await write(machine, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: reply });
  await h.settle();
  const notices = await client.getJson<{ notices: Array<{ kind: string; messageId?: string; threadRootId?: string }> }>("/v1/phone/notices");
  assert.deepEqual(notices.notices.map((notice) => [notice.kind, notice.messageId, notice.threadRootId]), [["reply", "thread-reply-1", "root-1"]]);
});

test("a picture the phone puts on the server is read back by its message, and a custom avatar from the catalog", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const bytes = new Uint8Array(randomBytes(500_000));
  const blob = await client.uploadBlob(bytes);
  assert.equal(blob.fragments, 2, "split as every device splits a body");
  const message = phoneMessage("", [], { imageAttachments: [{ id: "att-1", filename: "photo.png", mimeType: "image/png", sizeBytes: bytes.length, width: 10, height: 10,
    storageKey: "attachments/att-1.png", createdAt: new Date().toISOString(), hubBlob: blob }] } as unknown as Partial<ChatMessage["metadata"]>);
  assert.equal((await client.postOps([{ opId: message.id, kind: "message.create", conversationId: "chat-1", message }])).results[0].status, "accepted");
  await h.settle();
  const messageId = message.id;
  const picture = await client.getJson<{ dataBase64?: string; mimeType?: string }>("/v1/phone/attachment", { conversationId: "chat-1", messageId, attachmentId: "att-1" });
  assert.equal(picture.mimeType, "image/png");
  assert.equal(Buffer.from(picture.dataBase64 ?? "", "base64").equals(Buffer.from(bytes)), true);
  // The catalog the desktop publishes: roles, prompts, skills, avatars.
  const avatarBytes = randomBytes(2_000);
  const avatarBlob = await client.uploadBlob(new Uint8Array(avatarBytes));
  const catalog = { version: 1, publishedAt: new Date().toISOString(), roles: { "software-engineer": "Engineer" },
    prompts: [{ id: "pr-1", label: "Review", trigger: "review", body: "Please review" }],
    skills: [{ skillId: "s-1", displayName: "Ship", frontmatterName: "ship", description: "Ship it", contentHash: "h", capabilityState: "invocable", variants: [], providerKinds: ["claude-code"] }],
    avatars: { "custom:a1": { mimeType: "image/png", blob: avatarBlob } } };
  assert.equal((await h.call(h.owner, "PUT", "/v1/catalog", { catalog })).status, 200);
  assert.equal((await h.call(machine, "PUT", "/v1/catalog", { catalog })).status, 403, "only the owner publishes it");
  const composer = await client.getJson<{ prompts: Array<{ trigger: string }>; skills: Array<{ frontmatterName: string }>; commands: Array<{ id: string }> }>("/v1/phone/composer", { conversationId: "chat-1", query: "", content: "@box /" });
  assert.deepEqual(composer.prompts.map((prompt) => prompt.trigger), ["review"]);
  assert.deepEqual(composer.skills.map((skill) => skill.frontmatterName), ["ship"], "a skill the target's provider runs");
  assert.deepEqual(composer.commands.map((command) => command.id), ["compact", "goal"], "one clear member: both commands");
  const codexOnly = await client.getJson<{ skills: unknown[] }>("/v1/phone/composer", { conversationId: "chat-1", query: "", content: "@mac /" });
  assert.deepEqual(codexOnly.skills, [], "not a skill another provider's member cannot run");
  const avatar = await client.getJson<{ dataBase64?: string }>("/v1/phone/avatar", { conversationId: "chat-1", avatarId: "custom:a1" });
  assert.equal(Buffer.from(avatar.dataBase64 ?? "", "base64").equals(avatarBytes), true);
  const chats = await client.getJson<{ chats: Array<{ members: Array<{ roleLabel: string }> }> }>("/v1/phone/chats");
  assert.equal(chats.chats[0].members[0].roleLabel, "Engineer", "the role's name as the desktop calls it");
});

test("the server wakes a machine that leaves a phone's message unread, at most once a while, and the phone's Wake asks it", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-wake-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const machine = createDeviceIdentity(new Date().toISOString());
  await storage.hub().replaceRoster([{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1", addedAt: "" }], new Date().toISOString());
  await storage.hub().replaceMachineWake([{ machineId: "m-1", configJson: JSON.stringify({ machineId: "m-1", instanceId: "i-0123456789abcdef0", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEEXAMPLE12", secretAccessKey: "secretsecretsecretsecretsecret", region: "us-east-1" } }) }], new Date().toISOString());
  let clock = Date.now();
  const calls: Array<{ url: string; body: string; authorization: string }> = [];
  const waker = new HubWaker({ storage, now: () => clock, fetchImpl: (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? ""), authorization: String((init?.headers as Record<string, string>).authorization ?? "") });
    return new Response("<StartInstancesResponse/>", { status: 200 });
  }) as typeof fetch });
  // The machine last read long ago; work for it lands now.
  await storage.hubOps().recordRead(machine.originId, 3, new Date(clock - 3_600_000).toISOString());
  waker.noteWork("m-1", 10);
  await waker.check();
  assert.equal(calls.length, 0, "not before the machine had its chance to read it");
  clock += 31_000;
  await waker.check();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/ec2\.us-east-1\.amazonaws\.com\/$/);
  assert.match(calls[0].body, /Action=StartInstances/);
  assert.match(calls[0].body, /InstanceId\.1=i-0123456789abcdef0/);
  assert.match(calls[0].authorization, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEEXAMPLE12\//);
  assert.equal((await waker.status())[0].waking, true);
  clock += 60_000;
  await waker.check();
  assert.equal(calls.length, 1, "asked again only after a while");
  // The machine came up and read past the work: nothing waits for it.
  await storage.hubOps().recordRead(machine.originId, 12, new Date(clock).toISOString());
  await waker.check();
  assert.equal((await waker.status())[0].waking, false);
  clock += 10 * 60_000;
  const manual = await waker.wakeNow("m-1");
  assert.equal(manual.ok, true);
  assert.equal(calls.length, 2, "the phone's Wake asks at once");
  assert.equal((await waker.wakeNow("m-2")).ok, false, "a machine without a key");
});

test("a phone's message for a machine member that is not reading makes the server wake it", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const message = phoneMessage("@box go", [machineMember.id]);
  await client.postOps([{ opId: message.id, kind: "message.create", conversationId: "chat-1", message }]);
  await h.settle();
  // Work is noted for the machine's home (no key here: nothing is asked of AWS).
  const status = await client.getJson<{ machines: Array<{ machineId: string; canWake: boolean }> }>("/v1/phone/machines");
  assert.deepEqual(status.machines.map((item) => [item.machineId, item.canWake]), [["m-1", false]]);
  const wake = await client.postJson<{ started: boolean; message: string }>("/v1/phone/wake", { machineId: "m-1" });
  assert.equal(wake.started, false);
  assert.match(wake.message, /no key/);
});

test("a task's notice for a member on a machine makes the server wake that machine, as the User's message does; one for a member of the computer wakes none", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const waiting = (h.waker as unknown as { waiting: Map<string, { hubSeq: number }> }).waiting;
  const notice = (id: string, participantId: string) => ({
    id, role: "system", content: "User commented on task \"Ship\"", createdAt: new Date().toISOString(), status: "done",
    metadata: { taskNotice: { kind: "comment", taskId: "t1", project: "/p", taskTitle: "Ship", column: "Backlog", participantId, reason: "assignee", by: "User", body: "Hold the release." } }
  }) as ChatMessage;
  const written = await h.ops.writeServerNotice("chat-1", notice("notice-1", machineMember.id), machineMember.id);
  assert.ok("seq" in written, JSON.stringify(written));
  for (let i = 0; i < 50 && !waiting.has("m-1"); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(waiting.get("m-1")?.hubSeq, written.seq, "the notice is work for the member's machine");
  waiting.clear();
  const local = await h.ops.writeServerNotice("chat-1", notice("notice-2", localMember.id), localMember.id);
  assert.ok("seq" in local, JSON.stringify(local));
  await h.settle();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(waiting.size, 0, "a member of the computer wakes no machine");
});

test("a desktop's card for its own member rings once however often it is raised, and a phone can neither raise one for a member nor post progress, which a machine can", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client, identity } = await pairPhone(h);
  await client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/phone-3", keys: { p256dh: "x", auth: "y" } });
  const approval: ChatAppToolApproval = {
    id: "approval-local", conversationId: "chat-1", requesterParticipantId: localMember.id, requesterHandle: "mac", requesterRoleConfigId: "software-engineer",
    toolName: "app_artifact_create", capability: "artifacts.write" as ChatAppToolApproval["capability"], status: "pending", request: {} as ChatAppToolApproval["request"],
    summary: "Create a document", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  const raise = (card: ChatAppToolApproval) => ({ opId: opId(), kind: "card.raise" as const, conversationId: "chat-1", cardId: card.id, cardKind: "permission" as const, participantId: localMember.id, card: { approval: card } });
  await write(h.owner, raise(approval));
  // The desktop restarted and raised the same waiting card again.
  await write(h.owner, raise({ ...approval }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  let timeline = await client.getJson<{ cards: Array<{ id: string; status: string }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.status]), [["approval-local", "pending"]]);
  assert.equal(h.rings.length, 1, "one ring for one waiting card");
  // Answered on the desktop and applied there: gone from the phone.
  await write(h.owner, { opId: opId(), kind: "card.answer", conversationId: "chat-1", cardId: approval.id, answer: { approve: true } },
    { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: approval.id, outcome: { applied: true } });
  timeline = await client.getJson("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards, [], "answered on the desktop: gone from the phone");
  // A phone writes messages, answers and Stops: not a member's card.
  const forged = await client.postOps([raise({ ...approval, id: "approval-forged" })]);
  assert.deepEqual(forged.results.map((result) => result.status === "rejected" ? result.reason : result.status), ["Only the device this member runs on raises its cards."]);
  // Live progress is posted by the devices members run on, the computer and
  // the machines (and is never stored); a phone runs nothing.
  assert.equal((await h.call(machine, "POST", "/v1/progress", { frames: [] })).status, 200);
  const phoneProgress = await fetch(`${h.base}/v1/progress`, { method: "POST", headers: { "content-type": "application/json",
    authorization: await signHubRequestWeb(identity, { method: "POST", pathWithQuery: "/v1/progress", body: "{\"frames\":[]}" }) }, body: "{\"frames\":[]}" });
  assert.equal(phoneProgress.status, 403);
});

test("a desktop member's live progress reaches the phone by a post the server keeps only in memory", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const runId = "turn-run-local-1";
  const pending: ChatMessage = { id: "bubble-local", role: "participant", participantId: localMember.id, participantLabel: "@mac", content: "", createdAt: new Date().toISOString(), status: "pending", metadata: { runId } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: pending });
  const before = await h.storage.hubOps().head();
  const progress: ReviewProgress = { runId, phase: "debate", message: "working", createdAt: new Date().toISOString(),
    agentProgress: { participantId: localMember.id, participantLabel: "@mac", state: "running", messageId: "bubble-local", partialContent: "Привет, half done 👋" } } as ReviewProgress;
  const frame = encodeMachineProgress(undefined, progress, { conversationId: "chat-1", streamId: "stream-local", sequence: 1 });
  assert.equal((await h.call(h.owner, "POST", "/v1/progress", { frames: [frame] })).status, 200);
  const live = await client.getJson<{ events: Array<{ id: string; content: string }> }>("/v1/phone/progress", { conversationId: "chat-1" });
  assert.deepEqual(live.events.map((event) => [event.id, event.content]), [["bubble-local", "Привет, half done 👋"]]);
  assert.equal(await h.storage.hubOps().head(), before, "nothing of it went into the order");
});

test("a running reply's steps reach the phone as the sessions view's short rows, newest kept, its status-only text marked", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  // The step rows are the sessions view's: a chat with its main session, in that view.
  const main: ChatParticipant = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "claude-code" };
  await write(h.owner, { opId: opId(), kind: "conversation.create", conversationId: "chat-s",
    conversation: { title: "Sessions", kind: "chat", createdAt: new Date().toISOString(),
      metadata: { participants: [main, localMember], mainSessionParticipantId: main.id, chatView: "sessions" } } });
  const runId = "turn-run-steps-1";
  const pending: ChatMessage = { id: "bubble-steps", role: "participant", participantId: localMember.id, participantLabel: "@mac", content: "", createdAt: new Date().toISOString(), status: "pending", metadata: { runId } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-s", message: pending });
  const at = new Date().toISOString();
  const steps = [
    { id: "s1", sequence: 1, kind: "web" as const, label: "Using web search", detail: "EUR to USD", createdAt: at },
    ...Array.from({ length: 14 }, (_, index) => ({ id: `c${index}`, sequence: index + 2, kind: "command" as const, label: "Running command", detail: `npm test ${index}\nmore`, createdAt: at })),
    { id: "long", sequence: 20, kind: "tool" as const, label: "Reading file", detail: `src/${"a".repeat(300)}.ts`, createdAt: at }
  ];
  const progress: ReviewProgress = { runId, phase: "debate", message: "working", createdAt: at,
    agentProgress: { participantId: localMember.id, participantLabel: "@mac", state: "running", messageId: "bubble-steps", activity: "Reading file", activityEvents: steps } } as ReviewProgress;
  const frame = encodeMachineProgress(undefined, progress, { conversationId: "chat-s", streamId: "stream-steps", sequence: 1 });
  assert.equal((await h.call(h.owner, "POST", "/v1/progress", { frames: [frame] })).status, 200);
  const live = await client.getJson<{ events: Array<{ id: string; content: string; liveStatus?: boolean; activity?: Array<{ kind: string; text: string }>; activityMore?: number }> }>(
    "/v1/phone/progress", { conversationId: "chat-s" });
  const [event] = live.events;
  assert.equal(event?.content, "Reading file");
  assert.equal(event?.liveStatus, true, "its text is where the run stands, not words of the reply");
  // A notice about the run in progress is marked: it stays in view under the
  // one live line, which names the step in progress.
  const stalled = { id: "n1", sequence: 30, kind: "status" as const, label: "@mac has produced no provider output for 5 minutes.", createdAt: at };
  const noticeFrame = encodeMachineProgress(progress, { ...progress, agentProgress: { ...progress.agentProgress!, activity: stalled.label, activityEvents: [...steps, stalled] } },
    { conversationId: "chat-s", streamId: "stream-steps", sequence: 2 });
  assert.equal((await h.call(h.owner, "POST", "/v1/progress", { frames: [noticeFrame] })).status, 200);
  const noticed = (await client.getJson<{ events: Array<{ content: string; activity?: Array<{ text: string; notice?: boolean }> }> }>(
    "/v1/phone/progress", { conversationId: "chat-s" })).events[0];
  assert.equal(noticed?.content, stalled.label);
  assert.deepEqual(noticed?.activity?.filter((row) => row.notice).map((row) => row.text), [stalled.label], "and its row is marked as a notice");
  assert.equal(event?.activity?.length, 12, "the newest steps only");
  assert.equal(event?.activityMore, 4);
  assert.deepEqual(event?.activity?.[0], { kind: "shell", text: "npm test 3" }, "the command's first line");
  const last = event!.activity![11]!;
  assert.equal(last.kind, "read");
  assert.equal(last.text.length, 120, "a row stays one short line");
  assert.ok(last.text.endsWith("…"));
  assert.ok(JSON.stringify(event).length < 4_000, "a reply that ran many tools stays small on the wire");

  // A classic chat's running reply carries its step rows too: its one live
  // line opens to them, as the sessions view's does (the User, 2026-11-27).
  const classicRun = "turn-run-classic-1";
  const classicPending: ChatMessage = { ...pending, id: "bubble-classic", metadata: { runId: classicRun } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: classicPending });
  const classicProgress = { ...progress, runId: classicRun, agentProgress: { ...progress.agentProgress!, messageId: "bubble-classic" } } as ReviewProgress;
  const classicFrame = encodeMachineProgress(undefined, classicProgress, { conversationId: "chat-1", streamId: "stream-classic", sequence: 1 });
  assert.equal((await h.call(h.owner, "POST", "/v1/progress", { frames: [classicFrame] })).status, 200);
  const classicLive = await client.getJson<{ events: Array<{ id: string; activity?: unknown; activityMore?: number }> }>("/v1/phone/progress", { conversationId: "chat-1" });
  const classicEvent = classicLive.events.find((item) => item.id === "bubble-classic");
  assert.ok(classicEvent, "the classic chat's running reply is there");
  assert.equal((classicEvent.activity as unknown[] | undefined)?.length, 12, "the newest step rows, as in the sessions view");
  assert.equal(classicEvent.activityMore, 4);
});

test("a queued running reply reaches the phone as queued, and a machine's run with the time its own run began", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  const queued: ChatMessage = { id: "bubble-queued", role: "participant", participantId: localMember.id, participantLabel: "@mac", content: "",
    // What a device sends of its queue: the shared word (queuedBehind stays on the device).
    createdAt: new Date(Date.now() - 60_000).toISOString(), status: "pending", metadata: { runId: "run-queued", queuedBehind: { handle: "mac" }, turnQueued: true } as ChatMessage["metadata"] };
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  const remote: ChatMessage = { id: "bubble-remote", role: "participant", participantId: machineMember.id, participantLabel: "@box", content: "",
    createdAt: new Date(Date.now() - 90_000).toISOString(), status: "pending",
    metadata: { runId: "run-remote", remoteRunStatus: { phase: "waiting-for-response", label: "Working", startedAt, updatedAt: startedAt } } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: queued });
  // A machine member's reply is written by its machine.
  await write(machine, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: remote });
  const live = await client.getJson<{ events: Array<{ id: string; queued?: boolean; startedAt?: string }> }>("/v1/phone/progress", { conversationId: "chat-1" });
  const byId = new Map(live.events.map((event) => [event.id, event]));
  assert.equal(byId.get("bubble-queued")?.queued, true, "waiting behind the member's turn before it");
  assert.equal(byId.get("bubble-queued")?.startedAt, undefined);
  assert.equal(byId.get("bubble-remote")?.startedAt, startedAt, "its Working for counts from when its run began");
  assert.equal(byId.get("bubble-remote")?.queued, undefined);
});

test("a certificate is refused when anything in it was changed, or its owner is not the issuer", async (t) => {
  const h = await hub(t);
  const { answer } = await pairPhone(h);
  const check = (certificate: HubPhoneCertificate, issuer: Identity = h.owner) =>
    verifyHubPhoneCertificate(certificate, { issuerDeviceId: issuer.originId, issuerPublicKeyDerBase64: issuer.publicKeyDerBase64, ...hubCertificateCrypto });
  const certificate = answer.certificate as HubPhoneCertificate;
  assert.equal(check(certificate), true);
  assert.equal(check({ ...certificate, invite: { ...certificate.invite, name: "Other" } }), false, "an invite changed after the owner signed it");
  assert.equal(check({ ...certificate, token: randomBytes(32).toString("base64url") }), false, "a token that is not the invite's");
  assert.equal(check({ ...certificate, enrollment: { ...certificate.enrollment, enrolledAt: "2000-01-01T00:00:00.000Z" } }), false, "an enrollment changed after the phone signed it");
  const other = await createHubDeviceIdentity();
  assert.equal(check({ ...certificate, enrollment: { ...certificate.enrollment, deviceId: other.deviceId, publicKeyDerBase64: other.publicKeyDerBase64 } }), false, "another key under the same signature");
  assert.equal(check(certificate, createDeviceIdentity(new Date().toISOString())), false, "not this owner's invite");
});

test("the owner learns a phone that enrolled from the roster, with what it enrolled with, and checks it with its own key", async (t) => {
  const h = await hub(t);
  const { identity, invite } = await pairPhone(h);
  const roster = (await h.call(h.owner, "GET", "/v1/roster")).body as unknown as HubRosterResponse;
  const phone = roster.devices.find((device) => device.deviceId === identity.deviceId);
  assert.equal(phone?.role, "phone");
  assert.equal(phone?.inviteId, invite.inviteId);
  const record = roster.enrollments?.find((item) => item.deviceId === identity.deviceId);
  assert.ok(record, "the roster says what the phone enrolled with");
  const check = (value: unknown, issuer: Identity = h.owner) =>
    verifyHubPhoneEnrollment(value, { issuerDeviceId: issuer.originId, issuerPublicKeyDerBase64: issuer.publicKeyDerBase64, ...hubCertificateCrypto });
  assert.equal(check(record), true, "this owner's invite, accepted with the phone's own key");
  assert.equal(record!.enrollment.publicKeyDerBase64, identity.publicKeyDerBase64);
  assert.equal(check({ ...record!, invite: { ...record!.invite, scope: { scope: "conversation", conversationId: "chat-x" } } }), false, "an invite changed after the owner signed it");
  const other = await createHubDeviceIdentity();
  assert.equal(check({ ...record!, enrollment: { ...record!.enrollment, deviceId: other.deviceId, publicKeyDerBase64: other.publicKeyDerBase64 } }), false, "another key");
  assert.equal(check(record, createDeviceIdentity(new Date().toISOString())), false, "not this owner's invite");
  // Only the owner reads the roster.
  assert.equal((await fetch(`${h.base}/v1/roster`, { headers: { authorization: await signHubRequestWeb(identity, { method: "GET", pathWithQuery: "/v1/roster" }) } })).status, 403);
  // The owner's next roster keeps the phone while its invite is not settled, and names it once it is.
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [{ deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }] });
  assert.ok((await h.storage.hub().devices()).some((device) => device.deviceId === identity.deviceId), "not dropped by a roster that does not name it yet");
});

test("words in any script reach the server as the phone wrote them, and a removed phone is told so", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const { identity, client } = await pairPhone(h);
  const content = "Привет, @box 👋 second line — «quotes» 漢字";
  const message = phoneMessage(content, [machineMember.id]);
  assert.deepEqual((await client.postOps([{ opId: message.id, kind: "message.create", conversationId: "chat-1", message }])).results.map((result) => result.status), ["accepted"]);
  await h.settle();
  const timeline = await client.getJson<{ events: Array<{ messageId: string; content: string }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.equal(timeline.events.find((event) => event.messageId === message.id)?.content, content);
  // An app from before (a mailbox token) is told it was removed.
  const old = await fetch(`${h.base}/v1/phone/chats`, { headers: { authorization: "Bearer old-mailbox-token" } });
  assert.equal(old.status, 401);
  assert.equal((await old.json() as { error: string }).error, "phone_revoked");
  // Off the roster: said as such (the phone asks to be paired again).
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [{ deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }],
    resolvedInviteIds: [(await h.storage.hub().devices()).find((device) => device.deviceId === identity.deviceId)!.inviteId!] });
  await assert.rejects(client.getJson("/v1/phone/chats"), (error: { status?: number; body?: string }) => error.status === 401 && String(error.body).includes("not on the hub's roster"));
  await assert.rejects(client.postOps([{ opId: crypto.randomUUID(), kind: "message.create", conversationId: "chat-1", message: phoneMessage("still here?", []) }]),
    (error: { status?: number }) => error.status === 401, "and writes nothing");
});

test("the server gives up starting a machine that does not read its work after a few tries", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-wake-cap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const machine = createDeviceIdentity(new Date().toISOString());
  await storage.hub().replaceRoster([{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1", addedAt: "" }], new Date().toISOString());
  await storage.hub().replaceMachineWake([{ machineId: "m-1", configJson: JSON.stringify({ machineId: "m-1", instanceId: "i-0123456789abcdef0", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEEXAMPLE12", secretAccessKey: "secretsecretsecretsecretsecret", region: "us-east-1" } }) }], new Date().toISOString());
  let clock = Date.now();
  let calls = 0;
  const waker = new HubWaker({ storage, now: () => clock, fetchImpl: (async () => { calls += 1; return new Response("<StartInstancesResponse/>", { status: 200 }); }) as unknown as typeof fetch });
  await storage.hubOps().recordRead(machine.originId, 3, new Date(clock - 3_600_000).toISOString());
  waker.noteWork("m-1", 10);
  for (let round = 0; round < 8; round += 1) {
    clock += 6 * 60_000;
    await waker.check();
  }
  assert.equal(calls, 3, "three starts for the same unread work, then no more");
  assert.equal((await waker.status())[0].waking, false);
});

test("a phone paired again is rung once, under its new key", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const first = await pairPhone(h);
  const second = await pairPhone(h);
  const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/same-browser", keys: { p256dh: "x", auth: "y" } };
  await first.client.registerPushSubscription(subscription);
  await second.client.registerPushSubscription(subscription);
  const held = (await h.storage.hub().pushSubscriptions()).filter((item) => item.endpoint === subscription.endpoint);
  assert.deepEqual(held.map((item) => item.deviceId), [second.identity.deviceId]);
});

test("after a restart the server rings a phone for what it missed, not again for what it was rung for", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const { client, identity } = await pairPhone(h);
  await client.registerPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/restart", keys: { p256dh: "x", auth: "y" } });
  const notice = { conversationId: "chat-1", kind: "reply" as const, title: "Work", body: "@box replied.", createdAt: new Date().toISOString() };
  const first = await h.storage.hub().addNotice(notice);
  await h.push.noteNotice({ seq: first, conversationId: "chat-1" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.rings.length, 1);
  // The program stops before it rings for the next one.
  await h.storage.hub().addNotice(notice);
  await h.push.rearm();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.rings.length, 2, "rung for the one it missed");
  await h.push.rearm();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(h.rings.length, 2, "and not again");
  assert.equal(await h.storage.hub().phoneRungNotice(identity.deviceId), first + 1);
});

test("under retention a phone holds nothing back, and its pictures, avatars and cards stay", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const { opId, write } = await seedChat(h, machine);
  const { client } = await pairPhone(h);
  // A picture the phone sends, and one it put up but never sent.
  const picture = new Uint8Array(randomBytes(2_000));
  const pictureBlob = await client.uploadBlob(picture);
  const stray = await client.uploadBlob(new Uint8Array(randomBytes(1_500)));
  const sent = phoneMessage("look", [machineMember.id], { imageAttachments: [{ id: "att-r", filename: "p.png", mimeType: "image/png", sizeBytes: picture.length, width: 1, height: 1,
    storageKey: "attachments/att-r.png", createdAt: new Date().toISOString(), hubBlob: pictureBlob }] } as unknown as Partial<ChatMessage["metadata"]>);
  const second = phoneMessage("and this", []);
  assert.deepEqual((await client.postOps([
    { opId: sent.id, kind: "message.create", conversationId: "chat-1", message: sent },
    { opId: second.id, kind: "message.create", conversationId: "chat-1", message: second }
  ])).results.map((result) => result.status), ["accepted", "accepted"]);
  // A desktop's card for its own member, and the catalog with an avatar.
  const avatarBlob = await client.uploadBlob(new Uint8Array(randomBytes(1_000)));
  await h.call(h.owner, "PUT", "/v1/catalog", { catalog: { version: 1, publishedAt: new Date().toISOString(), roles: {}, prompts: [], skills: [], avatars: { "custom:a": { mimeType: "image/png", blob: avatarBlob } } } });
  const approval: ChatAppToolApproval = {
    id: "approval-old", conversationId: "chat-1", requesterParticipantId: localMember.id, requesterHandle: "mac", requesterRoleConfigId: "software-engineer",
    toolName: "Bash", capability: "artifacts.write" as ChatAppToolApproval["capability"], status: "pending", request: {} as ChatAppToolApproval["request"],
    summary: "Run", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  await write(h.owner, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: approval.id, cardKind: "permission", participantId: localMember.id, card: { approval } });
  // Every reader (the computer, the machine) read everything; the phone never reads the feed.
  const head = await h.storage.hubOps().head();
  await h.call(h.owner, "GET", `/v3/feed?after=${head}`);
  await h.call(machine, "GET", `/v3/feed?after=${head}`);
  const later = 40 * 24 * 60 * 60_000;
  // As the server program runs it: the pictures the chats name are pinned again before a sweep.
  const retention = new HubRetention({ storage: h.storage, config: { ...HUB_RETENTION_DEFAULTS, batch: 50 }, now: () => Date.now() + later,
    renewPins: async () => h.storage.deviceEventBlobs().pinOnly(await h.storage.hub().namedPictureHashes(), "attachment") });
  const report = await retention.runOnce();
  assert.ok(report.ops.events >= 3, "what every reader read is forgotten: a phone does not hold the feed back");
  await retention.runOnce();
  await retention.runOnce();
  // The card is still shown; the picture, the avatar stay; the stray goes.
  const timeline = await client.getJson<{ cards: Array<{ id: string }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((item) => item.id), ["approval-old"]);
  const shown = await client.getJson<{ dataBase64?: string }>("/v1/phone/attachment", { conversationId: "chat-1", messageId: sent.id, attachmentId: "att-r" });
  assert.equal(Buffer.from(shown.dataBase64 ?? "", "base64").equals(Buffer.from(picture)), true, "the picture a message names stays");
  const avatar = await client.getJson<{ dataBase64?: string }>("/v1/phone/avatar", { conversationId: "chat-1", avatarId: "custom:a" });
  assert.ok(avatar.dataBase64, "the catalog's avatar stays");
  const strayLeft = await h.storage.deviceEventBlobs().verify(stray);
  assert.equal(strayLeft, false, "a body nothing names goes once its upload's month is over");
  // The phone keeps writing after what was forgotten.
  const third = phoneMessage("back again", []);
  assert.deepEqual((await client.postOps([{ opId: third.id, kind: "message.create", conversationId: "chat-1", message: third }])).results.map((result) => result.status), ["accepted"]);
});

test("a phone's picture put up before its message arrives is kept for a month, then let go", async (t) => {
  const h = await hub(t);
  const { client } = await pairPhone(h);
  const early = await client.uploadBlob(new Uint8Array(randomBytes(1_200)));
  const blobs = h.storage.deviceEventBlobs();
  const sweep = (afterMs: number) => blobs.collectOrphans({ now: Date.now() + afterMs });
  await sweep(2 * 60 * 60_000);
  await sweep(4 * 60 * 60_000);
  assert.equal((await sweep(6 * 60 * 60_000)).deleted, 0, "a day later it is still there");
  const deleted = (await sweep(31 * 24 * 60 * 60_000)).deleted + (await sweep(32 * 24 * 60 * 60_000)).deleted + (await sweep(33 * 24 * 60 * 60_000)).deleted;
  assert.equal(deleted, 1, "a month later, never named, it goes");
  assert.ok(early.blobHash);
});

test("the phone starts a new chat from what the computer published, as the computer would", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  await seedChat(h, machine);
  const assistant: ChatParticipant = { id: "t-assistant", handle: "assistant", roleConfigId: "administrator", kind: "codex-cli" };
  const newChat = { projects: [{ path: "/Users/u/work", label: "work" }], defaultProject: "/Users/u/work", assistant,
    members: [{ configId: "c-mac", uses: 3, participant: { ...localMember, id: "t-mac", participantConfigId: "c-mac" } },
      { configId: "c-box", uses: 0, participant: { ...machineMember, id: "t-box", participantConfigId: "c-box" }, unavailable: "Cloud box is not ready." }] };
  const catalog = { version: 1, publishedAt: new Date().toISOString(), roles: { "software-engineer": "Engineer", administrator: "Chat Assistant" }, prompts: [], skills: [], avatars: {}, newChat };
  const { client } = await pairPhone(h);
  const before = await client.getJson<{ options?: unknown; unavailable?: string }>("/v1/phone/new-chat");
  assert.match(before.unavailable ?? "", /has not told your server/, "nothing published yet: said so");
  assert.equal((await h.call(h.owner, "PUT", "/v1/catalog", { catalog })).status, 200);
  const offer = await client.getJson<{ options: typeof newChat; roles: Record<string, string>; machines: Record<string, string> }>("/v1/phone/new-chat");
  assert.deepEqual(offer.options.projects, newChat.projects);
  assert.equal(offer.options.members[1].unavailable, "Cloud box is not ready.");
  assert.equal(offer.roles["software-engineer"], "Engineer");
  assert.equal(offer.machines["m-1"], "Cloud box", "the machine a member runs on, by name");
  // The phone writes the chat, its first line and its first message, in order.
  const conversationId = crypto.randomUUID();
  const participants = [{ ...assistant, id: crypto.randomUUID() }, { ...localMember, id: crypto.randomUUID(), participantConfigId: "c-mac" }];
  const message = phoneMessage("@mac hello", [participants[1].id]);
  const written = await client.postOps([
    { opId: `op-${crypto.randomUUID()}`, kind: "conversation.create", conversationId,
      conversation: { title: "hello", kind: "chat", createdAt: new Date().toISOString(), repoPath: "/Users/u/work", metadata: { participants } } },
    { opId: `op-${crypto.randomUUID()}`, kind: "message.create", conversationId,
      message: { id: crypto.randomUUID(), role: "system", content: "Chat started.\nMembers:\n- User\n- @assistant\n- @mac", createdAt: new Date().toISOString(), status: "done", metadata: { threadId: "system" } } as ChatMessage },
    { opId: message.id, kind: "message.create", conversationId, message }
  ]);
  assert.deepEqual(written.results.map((result) => result.status), ["accepted", "accepted", "accepted"]);
  const chats = await client.getJson<{ chats: Array<{ id: string; title: string; members: Array<{ handle: string }> }> }>("/v1/phone/chats");
  const listed = chats.chats.find((chat) => chat.id === conversationId);
  assert.equal(listed?.title, "hello");
  assert.deepEqual(listed?.members.map((member) => member.handle), ["assistant", "mac"]);
  const turns = await h.storage.hubOps().requested();
  assert.ok(turns.some((turn) => turn.conversationId === conversationId && turn.participantId === participants[1].id), "the computer's member is asked to answer");
});

test("a phone forking a member reads the member and its chat from the server, and makes the new chat as the computer would", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const ops = await seedChat(h, machine);
  const createdAt = new Date().toISOString();
  // A chat with its main session and a member it made, which answered once;
  // the main session's only reply is still being written.
  const main: ChatParticipant = { id: "p-main", handle: "main", roleConfigId: "main-session", kind: "codex-cli", agentMode: "default" };
  const made: ChatParticipant = { id: "p-made", handle: "made", roleConfigId: "software-engineer", kind: "claude-code", delegatedByParticipantId: "p-main",
    sessionHandoff: { provider: "claude-code", sessionId: "s-1", blob: { blobHash: "a".repeat(64), byteLength: 10 } as never, at: createdAt } };
  await ops.write(h.owner, { opId: ops.opId(), kind: "conversation.create", conversationId: "chat-main",
    conversation: { title: "Login page", kind: "chat", createdAt, repoPath: "/Users/u/site", metadata: { participants: [main, made], mainSessionParticipantId: "p-main", chatView: "sessions" } } });
  await ops.write(h.owner,
    // Its reply ended a turn and recorded where its session stood; a post it
    // wrote during a later turn is not the reply the copy ends with.
    { opId: ops.opId(), kind: "message.create", conversationId: "chat-main", message: { id: "r-made", role: "participant", participantId: "p-made", content: "Done.", createdAt, status: "done",
      metadata: { workedMs: 4_000, sessionCut: { sessionId: "s-1", at: "assistant-uuid-1" } } } as ChatMessage },
    { opId: ops.opId(), kind: "message.create", conversationId: "chat-main", message: { id: "post-made", role: "participant", participantId: "p-made", content: "Working on more.", createdAt, status: "done",
      metadata: { appMessageSource: "app_chat_send_message" } } as ChatMessage },
    { opId: ops.opId(), kind: "message.create", conversationId: "chat-main", message: { id: "r-main", role: "participant", participantId: "p-main", content: "", createdAt, status: "pending" } as ChatMessage });
  const { client } = await pairPhone(h);
  type Answer = { options?: { fork?: unknown }; unavailable?: string; fork?: { conversationId: string; title: string; repoPath?: string; member?: ChatParticipant; mainSession?: ChatParticipant; answered: boolean; seen?: unknown } };
  const read = (forkOf: string, participantId: string) => client.getJson<Answer>("/v1/phone/new-chat", { forkOf, participantId });

  const forMade = await read("chat-main", "p-made");
  const seen = { messageId: "r-made", sessionCut: { sessionId: "s-1", at: "assistant-uuid-1" }, finishedAt: new Date(Date.parse(createdAt) + 4_000).toISOString() };
  assert.deepEqual({ ...forMade.fork, member: undefined, mainSession: undefined },
    { conversationId: "chat-main", title: "Login page", repoPath: "/Users/u/site", member: undefined, mainSession: undefined, answered: true, seen },
    "with the reply the User sees last, by the computer's rule");
  const stored = await h.storage.getConversation("chat-main");
  assert.deepEqual(forMade.fork?.seen, lastMemberTurnEnd(stored!.messages, "p-made"));
  assert.equal(forMade.fork?.member?.id, "p-made");
  assert.equal(forMade.fork?.member?.delegatedByParticipantId, "p-main", "what its rights are judged by");
  assert.equal("sessionHandoff" in (forMade.fork?.member ?? {}), false, "a session a move hands over stays with the devices");
  assert.equal(forMade.fork?.mainSession?.id, "p-main", "the main session whose rights it never goes above");
  assert.equal((await read("chat-main", "p-main")).fork?.answered, false, "a reply still being written is not a session");
  assert.equal((await read("chat-main", "p-main")).fork?.seen, undefined);
  assert.equal((await read("chat-main", "p-main")).fork?.mainSession, undefined);
  assert.equal((await read("chat-main", "p-gone")).fork?.member, undefined, "a member the chat no longer has");
  await assert.rejects(read("no-such-chat", "p-made"), /404|chat_not_found/);
  await assert.rejects(client.getJson("/v1/phone/new-chat", { forkOf: "chat-main" }), /400|participantId/);
  await assert.rejects(read("x".repeat(201), "p-made"), /400|forkOf/, "an id no chat has");
  await assert.rejects(read("chat-main", "p-\u0001made"), /400|participantId/, "nor a member");
  // Nothing published yet: the offer says so, the chat's part still comes.
  assert.match(forMade.unavailable ?? "", /has not told your server/);

  // What the computer offers for a fork reaches the phone as it published it.
  const fork = { judged: true, localProviders: [{ kind: "claude-code" }, { kind: "codex-cli", unavailable: "Codex CLI requires sign-in." }], machines: { "m-1": "supported" },
    basePermissions: { repoRead: true, workspaceWrite: false, webAccess: false, requestParticipants: "allow", requestCompaction: "ask", shell: { enabled: false, rules: [] } } };
  const catalog = { version: 1, publishedAt: createdAt, roles: {}, prompts: [], skills: [], avatars: {},
    newChat: { projects: [], assistant: main, mainSession: main, members: [], fork } };
  assert.equal((await h.call(h.owner, "PUT", "/v1/catalog", { catalog })).status, 200);
  assert.deepEqual((await read("chat-main", "p-made")).options?.fork, fork);

  // The phone's new chat, with the copy as its main session, is taken as any
  // new chat from the phone, its origin with it.
  const conversationId = crypto.randomUUID();
  const forked: ChatParticipant = { id: crypto.randomUUID(), handle: "main", roleConfigId: "main-session", kind: "claude-code", agentMode: "default",
    forkOrigin: { conversationId: "chat-main", participantId: "p-made", handle: "made", conversationTitle: "Login page", kind: "claude-code", seen: seen as never } };
  const written = await client.postOps([{ opId: `op-${crypto.randomUUID()}`, kind: "conversation.create", conversationId,
    conversation: { title: "Login page (fork)", kind: "chat", createdAt, repoPath: "/Users/u/site", metadata: { participants: [forked], mainSessionParticipantId: forked.id, chatView: "sessions" } } }]);
  assert.deepEqual(written.results.map((result) => result.status), ["accepted"]);
  const created = await h.storage.getConversation(conversationId);
  assert.deepEqual((created?.metadata.participants as ChatParticipant[])[0]?.forkOrigin, forked.forkOrigin, "with the reply its copy ends at");
  assert.equal(created?.metadata.mainSessionParticipantId, forked.id);
  // An archived chat is not the phone's to read, nor to fork from.
  await ops.write(h.owner, { opId: ops.opId(), kind: "conversation.update", conversationId: "chat-main", metadata: { archived: true } });
  await assert.rejects(read("chat-main", "p-made"), /404|chat_not_found/);
});

test("a reply still being written is not a member that ran on the server; an error is", async (t) => {
  const h = await hub(t);
  const machine = createDeviceIdentity(new Date().toISOString());
  const ops = await seedChat(h, machine);
  const at = new Date().toISOString();
  const reply = (id: string, status: ChatMessage["status"], metadata?: Record<string, unknown>) =>
    ({ opId: ops.opId(), kind: "message.create", conversationId: "chat-1", message: { id, role: "participant", participantId: localMember.id, content: "", createdAt: at, status, ...(metadata ? { metadata } : {}) } as ChatMessage }) as HubOp;
  await ops.write(h.owner, reply("pending-1", "pending"));
  assert.equal(await h.storage.conversationParticipantAnswered("chat-1", localMember.id), false);
  await ops.write(h.owner, reply("error-1", "error"));
  assert.equal(await h.storage.conversationParticipantAnswered("chat-1", localMember.id), true, "its CLI ran");
  assert.equal(await h.storage.conversationParticipantAnswered("chat-1", machineMember.id), false);
  assert.equal(await h.storage.conversationParticipantAnswered("no-chat", localMember.id), false);
});

test("only turns taken by a device that still exists count as running for the phone's chat list", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-running-turns-"));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  try {
    await storage.init();
    const owner = createDeviceIdentity(new Date().toISOString());
    await storage.hub().setOwner({ deviceId: owner.originId, publicKeyDerBase64: owner.publicKeyDerBase64, name: "Mac", addedAt: new Date().toISOString() });
    assert.equal((await storage.hubOps().runningTurnsByConversation()).size, 0);
    const turn = (runId: string, conversationId: string, state: string, executor: string | null, claimedAt = new Date().toISOString()) =>
      `insert into hub_turns(run_id, conversation_id, message_id, participant_id, state, executor_device_id, claimed_at)
        values ('${runId}', '${conversationId}', 'ask-${runId}', 'taylor', '${state}', ${executor ? `'${executor}'` : "null"}, '${claimedAt}');`;
    await (storageParts(storage).sqlite as unknown as { runSql(sql: string): Promise<void> }).runSql([
      turn("live", "chat-a", "claimed", owner.originId),
      turn("orphan", "chat-b", "claimed", "device-removed-long-ago"),
      turn("waiting", "chat-c", "requested", null),
      turn("ended", "chat-d", "finished", owner.originId),
      // Left open more than the longest run the app allows.
      turn("forgotten", "chat-e", "claimed", owner.originId, new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString())
    ].join("\n"));
    const running = await storage.hubOps().runningTurnsByConversation();
    assert.deepEqual([...running.entries()], [["chat-a", [{ messageId: "ask-live", participantId: "taylor" }]]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a start AWS refuses because the machine is still stopping is asked again soon and shown as waking; one that keeps failing ends as an error", async (t) => {
  // The machine stopped itself a moment ago and left a turn unread: the
  // first start lands while AWS still has it stopping.
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-wake-stopping-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const machine = createDeviceIdentity(new Date().toISOString());
  await storage.hub().replaceRoster([{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1", addedAt: "" }], new Date().toISOString());
  await storage.hub().replaceMachineWake([{ machineId: "m-1", configJson: JSON.stringify({ machineId: "m-1", instanceId: "i-0123456789abcdef0", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEEXAMPLE12", secretAccessKey: "secretsecretsecretsecretsecret", region: "us-east-1" } }) }], new Date().toISOString());
  let clock = Date.now();
  let calls = 0;
  let stopping = true;
  const waker = new HubWaker({ storage, now: () => clock, fetchImpl: (async () => {
    calls += 1;
    return stopping
      ? new Response("<Response><Errors><Error><Code>IncorrectInstanceState</Code></Error></Errors></Response>", { status: 400 })
      : new Response("<StartInstancesResponse/>", { status: 200 });
  }) as unknown as typeof fetch });
  await storage.hubOps().recordRead(machine.originId, 3, new Date(clock).toISOString());
  waker.noteWork("m-1", 10);
  clock += 31_000;
  await waker.check();
  assert.equal(calls, 1);
  let status = (await waker.status())[0];
  assert.equal(status.wakeError, undefined, "still stopping is no error on the phone");
  assert.equal(status.waking, true);
  clock += 31_000;
  stopping = false;
  await waker.check();
  assert.equal(calls, 2, "asked again soon, not in five minutes");
  clock += 60_000;
  await storage.hubOps().recordRead(machine.originId, 12, new Date(clock).toISOString());
  await waker.check();
  assert.equal((await waker.status())[0].waking, false, "it came up and read its work");

  // AWS answers "still stopping" for good (stuck, or gone): asked often for
  // a while, then it is an error that counts, and the server gives up.
  stopping = true;
  calls = 0;
  clock += 60 * 60_000;
  waker.noteWork("m-1", 20);
  for (let step = 0; step < 120; step += 1) {
    clock += 31_000;
    await waker.check();
  }
  assert.ok(calls >= 15 && calls <= 30, `asked ${calls} times`);
  status = (await waker.status())[0];
  assert.match(status.wakeError ?? "", /IncorrectInstanceState/);
});

test("the phone's Wake while the machine is still stopping says to press it again", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-wake-manual-stopping-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  await storage.hub().replaceMachineWake([{ machineId: "m-1", configJson: JSON.stringify({ machineId: "m-1", instanceId: "i-0123456789abcdef0", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEEXAMPLE12", secretAccessKey: "secretsecretsecretsecretsecret", region: "us-east-1" } }) }], new Date().toISOString());
  const waker = new HubWaker({ storage,
    fetchImpl: (async () => new Response("<Response><Errors><Error><Code>IncorrectInstanceState</Code></Error></Errors></Response>", { status: 400 })) as unknown as typeof fetch });
  const answer = await waker.wakeNow("m-1");
  assert.equal(answer.ok, false);
  assert.match(answer.message, /still stopping\. Press Wake again/);
});

test("a start AWS takes while the instance has not stopped yet is not counted and is asked again soon", async (t) => {
  // The machine stopped reading as it stops; AWS still has it running and
  // answers the start with success, which starts nothing.
  const dir = await mkdtemp(path.join(tmpdir(), "accord-hub-wake-not-stopped-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3"), sqliteExecutable: "sqlite3" });
  await storage.init();
  const machine = createDeviceIdentity(new Date().toISOString());
  await storage.hub().replaceRoster([{ deviceId: machine.originId, publicKeyDerBase64: machine.publicKeyDerBase64, role: "machine", name: "Cloud box", machineId: "m-1", addedAt: "" }], new Date().toISOString());
  await storage.hub().replaceMachineWake([{ machineId: "m-1", configJson: JSON.stringify({ machineId: "m-1", instanceId: "i-0123456789abcdef0", region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLEEXAMPLE12", secretAccessKey: "secretsecretsecretsecretsecret", region: "us-east-1" } }) }], new Date().toISOString());
  let clock = Date.now();
  let calls = 0;
  let previous = "running";
  const waker = new HubWaker({ storage, now: () => clock, fetchImpl: (async () => {
    calls += 1;
    return new Response(`<StartInstancesResponse><instancesSet><item><currentState><name>pending</name></currentState><previousState><code>16</code><name>${previous}</name></previousState></item></instancesSet></StartInstancesResponse>`, { status: 200 });
  }) as unknown as typeof fetch });
  await storage.hubOps().recordRead(machine.originId, 3, new Date(clock).toISOString());
  waker.noteWork("m-1", 10);
  clock += 31_000;
  await waker.check();
  assert.equal(calls, 1);
  assert.equal((await waker.status())[0].waking, true);
  clock += 31_000;
  previous = "stopped";
  await waker.check();
  assert.equal(calls, 2, "asked again soon: the first started nothing");
  clock += 31_000;
  await waker.check();
  assert.equal(calls, 2, "a real start waits its turn");
});
