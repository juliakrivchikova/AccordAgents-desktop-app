import assert from "node:assert/strict";
import test from "node:test";
import type { HubOp, HubOpsResponse } from "../shared/hubOps";
import type { ChatMessage } from "../shared/types";
import { hub, id } from "./hubOps/test/hubOpsFixtures";

const own = { repoRead: true, webAccess: false, workspaceWrite: false, shell: { enabled: false, rules: [] } };
const desk = { id: "p-desk", handle: "desk", label: "Desk", kind: "claude-code", roleConfigId: "r", agentMode: "default", permissions: own };
const box = { ...desk, id: "p-box", handle: "box", label: "Box", homeMachineId: "machine-1", permissions: { ...own, requestParticipants: "ask" } };

/** A chat with a member on the computer and one on the machine, and a post
 *  of the machine's scheduled task that wakes the one on the computer. */
async function stand(t: test.TestContext) {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, { opId: id("op"), kind: "conversation.create", conversationId: chat,
    conversation: { title: "Watch", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [desk, box] } } } as HubOp);
  const answer = (response: { body: HubOpsResponse }) => response.body.results[0] as { status: string; reason?: string };
  const say = async (device: typeof h.owner, conversationId: string, message: Partial<ChatMessage>) => {
    const message_ = { status: "done", createdAt: new Date().toISOString(), content: "x", ...message, id: id("m") } as ChatMessage;
    return { id: message_.id, ...answer(await h.write(device, { opId: id("op"), kind: "message.create", conversationId, message: message_ })) };
  };
  const wake = async (scriptId: string, metadata: Record<string, unknown> = {}, participantId = "p-desk", conversationId = chat) => {
    const post = await say(h.machine, conversationId, { role: "script", content: "@desk look", metadata: { scriptId, scriptOwner: { conversationId: chat, participantId: "p-box" }, ...metadata } as ChatMessage["metadata"] });
    assert.equal(post.status, "accepted", post.reason);
    return answer(await h.write(h.machine, { opId: id("op"), kind: "turn.request", conversationId, runId: `turn-${id("x")}`, messageId: post.id, participantId } as HubOp));
  };
  return { h, chat, say, wake };
}

test("a machine's scheduled task wakes a member elsewhere once the User approved it for that member, and no other", async (t) => {
  const { h, chat, wake } = await stand(t);
  const refused = await wake("task-1");
  assert.equal(refused.status, "rejected");
  assert.match(refused.reason ?? "", /only when the member that created it may ask other members, or you approved it/);
  const cardId = id("card");
  const approval = { id: cardId, requesterParticipantId: "p-box", toolName: "app_scripts_request_change", capability: "scripts.request",
    request: { kind: "script-change", op: "create", scriptId: "task-1", permissions: { chatIds: [chat], participantIds: ["p-desk", "p-other"], maxWakeupsPerHour: 6 } }, status: "pending" };
  await h.write(h.machine, { opId: id("op"), kind: "card.raise", conversationId: chat, cardId, cardKind: "permission", participantId: "p-box", card: { approval } } as HubOp);
  assert.equal((await wake("task-1")).status, "rejected", "not before her answer");
  await h.write(h.owner, { opId: id("op"), kind: "card.answer", conversationId: chat, cardId, answer: { approve: true, scope: "once" } } as HubOp);
  assert.equal((await wake("task-1")).status, "accepted");
  assert.equal((await wake("task-1")).status, "accepted", "each time it finds something");
  assert.equal((await wake("task-2")).status, "rejected", "another task was not approved");
  // Into another chat of hers: by the same card, not by a right in its own chat.
  const other = id("chat");
  await h.write(h.owner, { opId: id("op"), kind: "conversation.create", conversationId: other,
    conversation: { title: "Other", kind: "chat", createdAt: new Date().toISOString(), metadata: { participants: [{ ...desk, id: "p-other" }, { ...desk, id: "p-third", handle: "third" }] } } } as HubOp);
  assert.equal((await wake("task-1", {}, "p-other", other)).status, "accepted");
  await h.write(h.owner, { opId: id("op"), kind: "conversation.update", conversationId: chat,
    metadata: { participants: [desk, { ...box, permissions: { ...own, requestParticipants: "allow" } }] } } as HubOp);
  assert.equal((await wake("task-1", {}, "p-third", other)).status, "rejected");
  assert.equal((await wake("task-1", { scriptOwner: { conversationId: chat, participantId: "p-desk" } })).status, "rejected", "a task of a member that runs elsewhere is not this machine's");
});

test("a member that may ask others, or creates tasks without a card, lets its task on a machine wake them as on the computer", async (t) => {
  const { h, chat, wake } = await stand(t);
  const put = (member: Record<string, unknown>) => h.write(h.owner, { opId: id("op"), kind: "conversation.update", conversationId: chat, metadata: { participants: [desk, member] } } as HubOp);
  await put({ ...box, permissions: { ...own, requestParticipants: "allow" } });
  assert.equal((await wake("task-1")).status, "accepted");
  await put({ ...box, agentMode: "auto", permissions: { ...own, workspaceWrite: true, shell: { enabled: true, rules: [] }, requestParticipants: "ask" } });
  assert.equal((await wake("task-1")).status, "rejected", "her switch is off");
  const rules = { version: 1, roles: {}, presets: {}, scheduleWithoutAsking: true };
  const saved = await h.call(h.owner, "PUT", "/v1/member-rules", rules);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await wake("task-1")).status, "accepted");
  await put(box);
  assert.equal((await wake("task-1")).status, "rejected", "a member that asks for its commands asks for this too");
});

test("a task that moved to the machine goes on waking whom it woke on the computer: only the computer's own line says so", async (t) => {
  const { chat, h, say, wake } = await stand(t);
  const moved = { role: "system" as const, metadata: { scriptMoved: { scriptId: "task-1", participantIds: ["p-desk"] } } as ChatMessage["metadata"] };
  await say(h.machine, chat, moved);
  assert.equal((await wake("task-1")).status, "rejected", "a machine cannot say it of itself");
  await say(h.phone, chat, moved);
  assert.equal((await wake("task-1")).status, "rejected");
  assert.equal((await say(h.owner, chat, moved)).status, "accepted");
  assert.equal((await wake("task-1")).status, "accepted");
  assert.equal((await wake("task-2")).status, "rejected");
});
