// While the main session compacts on a card (Settings → General → New chats →
// Compact without asking off), compacting another member asks her on the
// member compaction card, naming that member, instead of being refused (the
// User, 2026-12-03). Its "Don't ask again in this chat" means what it means
// on the main session's own card: its compaction requests in this chat, its
// own and other members'.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ChatAppToolApproval, ChatParticipant, ChatSelfCompactionRequest, Conversation } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { compactionCardSentence, compactionCardTitle, selfCompactionRequestOf } from "../../shared/compactionCard";
import { controlCardFromApproval } from "../../shared/mobileControlCards";
import { chatParts } from "./chat/test/chatParts";
import { chatConversation, chatParticipant, chatSession, testService, waitFor } from "./chat/test/compactionFixtures";

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60_000).toISOString();

/** A main session whose stored "allow" is only the switch's seed, and a member that worked. */
function chat() {
  const main = chatParticipant({ id: "main-id", handle: "main", permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) });
  const worker = chatParticipant({ id: "worker-id", handle: "worker" });
  const conversation: Conversation = chatConversation([main, worker], [chatSession(main, "session-main"), chatSession(worker, "session-worker")]);
  conversation.metadata.mainSessionParticipantId = main.id;
  conversation.metadata.agentContextUsageByParticipant = {
    [worker.id]: { usedTokens: 180_000, contextWindowTokens: 200_000, percentage: 90, source: "claude-code", updatedAt: TWO_HOURS_AGO }
  };
  conversation.messages.push({ id: "worker-reply", role: "participant", participantId: worker.id, content: "Stage one is done.", createdAt: TWO_HOURS_AGO, status: "done",
    metadata: { runId: "old-run" } } as never);
  return { main, worker, conversation };
}

function actorOf(main: ChatParticipant, runId = "main-turn"): any {
  return { conversationId: "chat-compact", participantId: main.id, roleConfigId: main.roleConfigId, roleConfigVersion: 1, capabilities: ["participants.compact", "compaction.request"], runId };
}

function offService() {
  const setup = chat();
  const compacted: string[] = [] as string[];
  const made = testService({
    conversation: setup.conversation,
    compactWithoutAsking: false,
    compactSession: async (runParticipant) => { compacted.push(runParticipant.id); return { participant: runParticipant, ok: true, sessionId: `session-${runParticipant.id}` }; }
  });
  chatParts(made.service).chatHistory.ensureHistoryFiles = async () => tmpdir();
  const cards = (): ChatAppToolApproval[] => (made.storage.current.metadata.pendingAppToolApprovals ?? []) as ChatAppToolApproval[];
  return { ...setup, ...made, compacted, cards };
}

test("switch off: the main session's compaction of another member shows her card naming it, on the desktop and the phone, and runs once she approves", async () => {
  const chatSetup = offService();
  const { service, main, worker, compacted, cards } = chatSetup;
  const asked = await service.compactParticipantFromTool(actorOf(main), { target: "worker", instructions: "Keep the API task." });
  assert.equal(asked.ok, true, JSON.stringify(asked));
  assert.equal(asked.status, "pending_user_approval");
  assert.match(String(asked.next), /User decides on a card/);
  await delay(20);
  assert.equal(compacted.length, 0, "nothing compacted before her answer");
  const card = cards().find((item) => item.id === asked.approvalId)!;
  assert.equal(card.status, "pending");
  assert.equal(card.requesterParticipantId, main.id);
  const request = selfCompactionRequestOf(card)!;
  assert.deepEqual(request, { type: "self_compaction", instructions: "Keep the API task.", contextPercentage: 90, targetParticipantId: worker.id, targetHandle: "worker" });
  assert.equal(compactionCardTitle(request), "Compact @worker's conversation?");
  const phone = controlCardFromApproval(chatSetup.conversation.id, card);
  assert.equal(phone.title, "Compact @worker's conversation?", "the phone says the desktop's words");
  assert.equal(phone.summary, compactionCardSentence(request));

  // Asked again while her card waits: said, not asked twice.
  const again = await service.compactParticipantFromTool(actorOf(main, "main-turn-2"), { target: "worker", instructions: "Keep it." });
  assert.equal(again.status, "pending_user_approval");
  assert.equal(again.ok, false);
  assert.equal(cards().filter((item) => item.status === "pending").length, 1);
  // The card for another member is not the main session's own request.
  const own = await service.requestSelfCompactionFromTool({ ...actorOf(main, "main-turn-3") }, {});
  assert.equal(own.status, "pending_user_approval", JSON.stringify(own));
  assert.equal(cards().filter((item) => item.status === "pending").length, 2);

  await service.respondToAppToolApproval({ conversationId: chatSetup.conversation.id, approvalId: String(asked.approvalId), approve: true, scope: "once" });
  await waitFor(() => compacted.includes(worker.id), 3_000);
  await waitFor(() => chatSetup.storage.current.messages.some((message: any) => message.metadata?.compaction?.outcome === "completed"), 3_000);
  const line = chatSetup.storage.current.messages.find((message: any) => message.metadata?.compaction?.outcome === "completed");
  assert.equal(line.content, "@main compacted @worker context. Focus: Keep the API task.");
  assert.equal(cards().find((item) => item.id === asked.approvalId)?.status, "approved");

  // Once: the next one asks again.
  await waitFor(() => !(chatSetup.storage.current.metadata.activeRunIds ?? []).length, 3_000);
  const next = await service.compactParticipantFromTool(actorOf(main, "main-turn-4"), { target: "worker", instructions: "Keep it." });
  assert.equal(next.status, "pending_user_approval", JSON.stringify(next));
});

test("its box: Compact lets the main session compact members without a card in this chat; Not now turns its compaction requests down", async () => {
  const allowSetup = offService();
  const asked = await allowSetup.service.compactParticipantFromTool(actorOf(allowSetup.main), { target: "worker", instructions: "Keep it." });
  await allowSetup.service.respondToAppToolApproval({ conversationId: allowSetup.conversation.id, approvalId: String(asked.approvalId), approve: true, scope: "chat" });
  await waitFor(() => allowSetup.compacted.length === 1, 3_000);
  await waitFor(() => !(allowSetup.storage.current.metadata.activeRunIds ?? []).length, 3_000);
  const started = await allowSetup.service.compactParticipantFromTool(actorOf(allowSetup.main, "main-turn-2"), { target: "worker", instructions: "Keep it." });
  assert.equal(started.status, "started", JSON.stringify(started));

  const denySetup = offService();
  const declined = await denySetup.service.compactParticipantFromTool(actorOf(denySetup.main), { target: "worker", instructions: "Keep it." });
  await denySetup.service.respondToAppToolApproval({ conversationId: denySetup.conversation.id, approvalId: String(declined.approvalId), approve: false, scope: "chat" });
  const refused = await denySetup.service.compactParticipantFromTool(actorOf(denySetup.main, "main-turn-2"), { target: "worker", instructions: "Keep it." });
  assert.equal(refused.status, "rejected", JSON.stringify(refused));
  assert.equal((await denySetup.service.requestSelfCompactionFromTool(actorOf(denySetup.main, "main-turn-3"), {})).status, "rejected", "its own too");
  await delay(20);
  assert.deepEqual(denySetup.compacted, []);
});

test("approved after the member left: the card ends as not compacted, nothing runs", async () => {
  const setup = offService();
  const asked = await setup.service.compactParticipantFromTool(actorOf(setup.main), { target: "worker", instructions: "Keep it." });
  setup.storage.current.metadata.participants = setup.storage.current.metadata.participants.filter((member: ChatParticipant) => member.id !== setup.worker.id);
  await setup.service.respondToAppToolApproval({ conversationId: setup.conversation.id, approvalId: String(asked.approvalId), approve: true, scope: "once" });
  const card = setup.cards().find((item) => item.id === asked.approvalId)!;
  assert.equal(card.status, "denied");
  assert.match(String(card.error), /@worker is no longer in this chat/);
  assert.equal((card.request as ChatSelfCompactionRequest).targetParticipantId, setup.worker.id);
  await delay(20);
  assert.deepEqual(setup.compacted, []);
});

test("approved after the main session was denied or replaced: refused as the server refuses a machine's, nothing runs", async () => {
  for (const change of ["denied", "replaced"] as const) {
    const setup = offService();
    const asked = await setup.service.compactParticipantFromTool(actorOf(setup.main), { target: "worker", instructions: "Keep it." });
    const metadata = setup.storage.current.metadata;
    if (change === "denied") {
      metadata.participants = metadata.participants.map((member: ChatParticipant) => member.id === setup.main.id
        ? { ...member, permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "deny" }) } : member);
    } else {
      metadata.mainSessionParticipantId = setup.worker.id;
    }
    await setup.service.respondToAppToolApproval({ conversationId: setup.conversation.id, approvalId: String(asked.approvalId), approve: true, scope: "once" });
    const card = setup.cards().find((item) => item.id === asked.approvalId)!;
    assert.equal(card.status, "denied", change);
    assert.match(String(card.error), change === "denied" ? /disabled for @main/ : /no longer the chat's main session/);
    await delay(20);
    assert.equal(setup.compacted.length, 0, change);
  }
});

test("approved when the member has no session left: one line says so, not two", async () => {
  const setup = offService();
  const asked = await setup.service.compactParticipantFromTool(actorOf(setup.main), { target: "worker", instructions: "Keep it." });
  setup.storage.current.metadata.participantSessions = setup.storage.current.metadata.participantSessions
    .filter((session: { participantId: string }) => session.participantId !== setup.worker.id);
  await setup.service.respondToAppToolApproval({ conversationId: setup.conversation.id, approvalId: String(asked.approvalId), approve: true, scope: "once" });
  const lines = () => setup.storage.current.messages.filter((message: any) => message.role === "system" && /@worker/.test(message.content));
  await waitFor(() => lines().length > 0, 3_000);
  await delay(50);
  assert.equal(lines().length, 1, JSON.stringify(lines().map((message: any) => message.content)));
  assert.equal(setup.compacted.length, 0);
});
