// An answered card opens on the phone as on the desktop (the User,
// 2026-12-13): the server reads it from the card as its device settled it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { HubOp } from "../shared/hubOps";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant } from "../shared/types";
import { hub, pairPhone } from "./test/hubPhoneFixtures";

const localMember: ChatParticipant = { id: "p-mac", handle: "mac", roleConfigId: "software-engineer", kind: "codex-cli" };

async function seedChat(h: Awaited<ReturnType<typeof hub>>) {
  await h.call(h.owner, "PUT", "/v1/roster", { devices: [
    { deviceId: h.owner.originId, publicKeyDerBase64: h.owner.publicKeyDerBase64, role: "desktop", name: "Mac" }
  ] });
  let count = 0;
  const opId = () => `op-${++count}-${randomBytes(3).toString("hex")}`;
  const write = async (identity: typeof h.owner, ...ops: HubOp[]) => {
    const answer = await h.call(identity, "POST", "/v3/ops", { ops });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    await h.settle();
  };
  await write(h.owner, { opId: opId(), kind: "conversation.create", conversationId: "chat-1",
    conversation: { title: "Work", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [localMember] } } });
  return { opId, write };
}

test("an answered question card stands under the reply that asked it, opened as on the desktop; one that leaves no line does not", async (t) => {
  const h = await hub(t);
  const { opId, write } = await seedChat(h);
  const { client } = await pairPhone(h);
  const createdAt = new Date().toISOString();
  const reply: ChatMessage = { id: "reply-1", role: "participant", participantId: localMember.id, participantLabel: "@mac", content: "Asking.", status: "done",
    createdAt, metadata: { runId: "run-q" } as ChatMessage["metadata"] };
  await write(h.owner, { opId: opId(), kind: "message.create", conversationId: "chat-1", message: reply });
  const base = {
    conversationId: "chat-1", requesterParticipantId: localMember.id, requesterHandle: "mac", requesterRoleConfigId: "software-engineer",
    toolName: "app_tool_permission", capability: "permissions.request" as ChatAppToolApproval["capability"], status: "approved" as const,
    createdAt, updatedAt: createdAt, resumeContext: { runId: "run-q", triggerMessageId: "u-1" }
  };
  const question: ChatAppToolApproval = {
    ...base, id: "question-1", summary: "Which color?",
    request: { kind: "toolPermission", toolName: "AskUserQuestion",
      userQuestion: { questions: [{ id: "q1", question: "Which color?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] } },
    questionAnswers: { q1: { selected: ["Blue"], note: "darker" } }
  };
  // A Claude Code permission she answered herself leaves no line (its tool step says it).
  const bash: ChatAppToolApproval = { ...base, id: "bash-1", summary: "Bash: ls", request: { kind: "toolPermission", toolName: "Bash", toolInput: { command: "ls" } } };
  // Raised on the server while they asked, then settled by their device
  // with the approval as it ended (hubCardOutcomeFrom).
  for (const approval of [question, bash]) {
    await write(h.owner, { opId: opId(), kind: "card.raise", conversationId: "chat-1", cardId: approval.id, cardKind: "permission", participantId: localMember.id,
      card: { approval: { ...approval, status: "pending", questionAnswers: undefined } } });
    await write(h.owner, { opId: opId(), kind: "card.settle", conversationId: "chat-1", cardId: approval.id, outcome: { result: "applied", approval } });
  }
  await h.settle();
  const timeline = await client.getJson<{ cards: Array<{ id: string; status: string; sourceMessageId?: string; title: string; outcome?: string;
    used?: { questions?: Array<{ note?: string; options: Array<{ label: string; picked?: boolean }> }> } }> }>("/v1/phone/timeline", { conversationId: "chat-1" });
  assert.deepEqual(timeline.cards.map((card) => [card.id, card.status, card.sourceMessageId, card.title, card.outcome]),
    [["question-1", "answered", "reply-1", "Which color?", "Blue · you"]]);
  const opened = timeline.cards[0].used?.questions?.[0];
  assert.deepEqual(opened?.options.map((option) => [option.label, Boolean(option.picked)]), [["Red", false], ["Blue", true]]);
  assert.equal(opened?.note, "darker");
});
