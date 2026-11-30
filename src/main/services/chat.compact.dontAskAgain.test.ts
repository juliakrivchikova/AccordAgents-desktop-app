// "Don't ask again in this chat" on a member's compaction card holds, for a
// member the main session started too (the User, 2026-11-30: in a chat whose
// main session still asks, the card of the member it started came back after
// every answer with the box ticked).
import assert from "node:assert/strict";
import test from "node:test";
import type { ChatParticipant, Conversation } from "../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { compactsByHerAnswer, memberAsItRunsNow } from "../../shared/forkToNewChat";
import { chatParts } from "./chat/test/chatParts";
import { chatConversation, chatParticipant, chatSession, selfCompactionActor, testService, waitFor } from "./chat/test/compactionFixtures";
import { tmpdir } from "node:os";

const asking = normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "ask" });

function chatWithStartedMember(): { conversation: Conversation; member: ChatParticipant } {
  const main = chatParticipant({ id: "main-1", handle: "main", kind: "claude-code", agentMode: "auto", permissions: asking });
  const member = chatParticipant({ id: "codex-fix", handle: "codex-fix", agentMode: "auto", permissions: asking, delegatedByParticipantId: main.id });
  const conversation = chatConversation([main, member], [chatSession(main, "session-main"), chatSession(member, "session-member")]);
  conversation.metadata.mainSessionParticipantId = main.id;
  return { conversation, member };
}

test("Compact with the tick on a started member's card: it is not asked again, though the main session still asks", async () => {
  const { conversation, member } = chatWithStartedMember();
  let compactions = 0;
  const { service, storage } = testService({
    conversation,
    compactSession: async (runParticipant) => {
      compactions += 1;
      return { participant: runParticipant, ok: true, sessionId: "session-member" };
    }
  });
  chatParts(service).chatHistory.ensureHistoryFiles = async () => tmpdir();

  const first = await service.requestSelfCompactionFromTool(selfCompactionActor(member), {});
  assert.equal(first.status, "pending_user_approval");
  await service.respondToAppToolApproval({ conversationId: conversation.id, approvalId: String(first.approvalId), approve: true, scope: "chat" });
  await waitFor(() => compactions === 1);
  const stored = (storage.current.metadata.participants as ChatParticipant[]).find((item) => item.id === member.id);
  assert.equal(normalizeChatAgentPermissions(stored?.permissions).requestCompaction, "allow");
  // The phone forks it by the same rule, with the server's flag.
  const main = (storage.current.metadata.participants as ChatParticipant[]).find((item) => item.id === "main-1");
  assert.ok(stored && main && compactsByHerAnswer(storage.current.metadata.pendingAppToolApprovals, stored));
  assert.equal(normalizeChatAgentPermissions(memberAsItRunsNow(stored, main, true).permissions).requestCompaction, "allow");
  assert.equal(normalizeChatAgentPermissions(memberAsItRunsNow(stored, main).permissions).requestCompaction, "ask", "without her answer: the main session's");

  // Later in the chat (past the cooldown) the member asks again.
  storage.current.metadata.participantSelfCompactionRequestedAtByParticipantId = {};
  const again = await service.requestSelfCompactionFromTool(selfCompactionActor(member), {});
  assert.equal(again.status, "queued", JSON.stringify(again));
  const pending = (storage.current.metadata.pendingAppToolApprovals as Array<{ status: string }>).filter((item) => item.status === "pending");
  assert.equal(pending.length, 0, "no card comes back");
});

test("a started member's \"allow\" it only took from the main session follows the main session's \"ask\"", async () => {
  const { conversation, member } = chatWithStartedMember();
  const participants = conversation.metadata.participants as ChatParticipant[];
  conversation.metadata.participants = participants.map((item) => item.id === member.id
    ? { ...item, permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestCompaction: "allow" }) }
    : item);
  const { service } = testService({
    conversation,
    compactSession: async (runParticipant) => ({ participant: runParticipant, ok: true, sessionId: "session-member" })
  });
  const asked = await service.requestSelfCompactionFromTool(selfCompactionActor(member), {});
  assert.equal(asked.status, "pending_user_approval", "no answer of hers on its card: the main session's right holds");
});
