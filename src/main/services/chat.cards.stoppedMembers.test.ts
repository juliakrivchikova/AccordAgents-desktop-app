import assert from "node:assert/strict";
import test from "node:test";
import { APP_CHAT_REQUEST_PARTICIPANTS_TOOL } from "../../shared/appMcpToolContracts";
import type { ChatAppToolApproval, ChatMessage, ChatParticipantRequestBatch, Conversation } from "../../shared/types";
import { CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_STOPPED_BY_USER } from "./chat/constants";
import { approvalOf, at, chat, desk, linkedDesktop, remote, save, until } from "./chat/test/cardFixtures";

// A member the User stops (her Stop of its wait, Stop all, archiving the
// chat) has its own open cards closed with it (the User, 2026-11-28), by the
// device it runs on: a cloud member's by its machine, whichever device she
// stopped it on (RequestSettling: a request it made for a task that ended, or
// any in an archived chat). Its server card settles, so the phone and the
// computer close it too.

const OWN_CARD = "own-card";

/** The cloud member's own question to the computer's member, as its machine
 *  writes it: the request (asked in its turn on the task, when there is one),
 *  and its card waiting on the User. */
function askedByCloudMember(conversationId: string, inTask: boolean): { messages: ChatMessage[]; approval: ChatAppToolApproval } {
  const batch: ChatParticipantRequestBatch = {
    id: "own-batch", requesterParticipantId: remote.id, requesterHandle: remote.handle, source: "mcp", resumeRequester: true, status: "pending_approval",
    depth: 1, createdAt: at, updatedAt: at, ...(inTask ? { triggerMessageId: "task", requesterTurnSegmentId: "drew-turn-1", servesRequestId: "task" } : {}),
    items: [{ targetParticipantId: desk.id, targetHandle: desk.handle, prompt: "Which color?", status: "pending_approval", createdAt: at, updatedAt: at }]
  };
  // Its turn on the task ended after asking: it waits on the answer.
  const interim = {
    id: "interim", role: "participant", participantId: remote.id, content: "I asked taylor.", createdAt: at, status: "done",
    metadata: { sourceMessageId: "task", runId: "drew-run-1", turnSegmentId: "drew-turn-1" }
  } as unknown as ChatMessage;
  const message = {
    id: "own-ask", role: "participant", participantId: remote.id, content: "@taylor Which color?", createdAt: at, status: "done",
    metadata: { ...(inTask ? { sourceMessageId: "task" } : {}), participantRequest: batch }
  } as unknown as ChatMessage;
  const approval = {
    id: OWN_CARD, conversationId, requesterParticipantId: remote.id, requesterHandle: remote.handle, requesterRoleConfigId: remote.roleConfigId,
    toolName: APP_CHAT_REQUEST_PARTICIPANTS_TOOL, capability: "participants.request", status: "pending",
    request: { requests: [{ target: "taylor", prompt: "Which color?" }], resumeRequester: true, source: "mcp", requestMessageId: "own-ask", batchId: "own-batch" },
    summary: "@drew asks @taylor", createdAt: at, updatedAt: at
  } as unknown as ChatAppToolApproval;
  return { messages: inTask ? [interim, message] : [message], approval };
}

/** The computer's member's task for the cloud member, as the computer writes it. */
function taskFor(status: "running" | "interrupted"): ChatMessage {
  const item = { targetParticipantId: remote.id, targetHandle: remote.handle, prompt: "Pick a color.", status, replyMessageId: "interim", createdAt: at, updatedAt: at,
    ...(status === "interrupted" ? { error: PARTICIPANT_REQUEST_STOPPED_BY_USER } : {}) };
  const batch: ChatParticipantRequestBatch = {
    id: "task-batch", requesterParticipantId: desk.id, requesterHandle: desk.handle, source: "mcp", resumeRequester: true, status, depth: 1,
    createdAt: at, updatedAt: at, items: [item]
  };
  return {
    id: "task", role: "participant", participantId: desk.id, content: "@drew Pick a color.", createdAt: at, status: "done",
    metadata: { participantRequest: batch }
  } as unknown as ChatMessage;
}

async function withCloudMemberCard(t: test.TestContext, conversationId: string, messages: ChatMessage[] = []) {
  const h = await linkedDesktop(t, chat(conversationId, {}, messages));
  await h.startMachine();
  const copy = await until(() => h.machineStorage.getConversation(conversationId), (item) => Boolean(item && messages.every((message) => item.messages.some((m) => m.id === message.id))));
  const own = askedByCloudMember(conversationId, messages.length > 0);
  copy!.messages.push(...own.messages);
  copy!.metadata = { ...copy!.metadata, pendingAppToolApprovals: [own.approval] } as Conversation["metadata"];
  await save(h.machineChat, copy!);
  await until(() => h.card(OWN_CARD), (card) => card?.state === "pending" && card.raisedBy === h.machineIdentity.originId);
  await until(() => approvalOf(h.desktopStorage, conversationId, OWN_CARD), (approval) => approval?.status === "pending");
  return h;
}

async function assertClosedOnEveryDevice(h: Awaited<ReturnType<typeof withCloudMemberCard>>, conversationId: string, text: string, reason: "stopped" | "archived"): Promise<void> {
  await until(() => h.card(OWN_CARD), (card) => card?.state === "settled");
  const machine = (await h.machineStorage.getConversation(conversationId))!;
  assert.equal((await approvalOf(h.machineStorage, conversationId, OWN_CARD))?.status, "denied", "closed on the member's machine");
  const batch = machine.messages.find((message) => message.id === "own-ask")?.metadata?.participantRequest;
  assert.equal(batch?.items[0]?.status, "interrupted");
  assert.equal(batch?.items[0]?.error, text, "its request says why");
  assert.equal(batch?.requesterResumeEnded?.reason, reason, "it resumes nobody");
  await until(() => approvalOf(h.desktopStorage, conversationId, OWN_CARD), (approval) => approval?.status !== "pending");
  await assert.rejects(h.desktopChat.answerAppToolApprovalCard({ conversationId, approvalId: OWN_CARD, approve: true }), /already been answered/);
}

test("a cloud member's own open card closes on its machine when the User archives the chat on the computer, and the computer's copy closes with it", async (t) => {
  const h = await withCloudMemberCard(t, "stop-cards-archive");
  const saved = await h.desktopChat.setArchived({ conversationId: "stop-cards-archive", archived: true } as never);
  assert.equal(saved?.metadata.archived, true);
  await assertClosedOnEveryDevice(h, "stop-cards-archive", CHAT_ARCHIVED_INTERRUPTION, "archived");
});

test("a cloud member's own open card closes on its machine when the User stops, on the computer, the member's wait in a task", async (t) => {
  const h = await withCloudMemberCard(t, "stop-cards-wait", [taskFor("running")]);
  // The computer held the member's wait: her Stop there ends the task as she stopped it.
  const desktop = (await h.desktopStorage.getConversation("stop-cards-wait"))!;
  desktop.messages = desktop.messages.map((message) => message.id === "task" ? taskFor("interrupted") : message);
  await save(h.desktopChat, desktop);
  await assertClosedOnEveryDevice(h, "stop-cards-wait", PARTICIPANT_REQUEST_STOPPED_BY_USER, "stopped");
});
