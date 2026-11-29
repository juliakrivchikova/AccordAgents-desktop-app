import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../shared/mainSessionView";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, Conversation } from "../../shared/types";
import { CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION } from "./chat/constants";
import { mainSession, mainSessionChat, member, permissions, resumesOf, sessionRecord, waitFor } from "./chat/test/mainSessionFixtures";
import { closeEndedQuestions, settleWaitingItems } from "./chat/requests/requestAnswers";
import { scenario, settle } from "./chat/test/ownRequestFixtures";

// The releaser's review of the member's final result (2026-11-29): a resume
// that will never be made is written so, and what waits on it ends; archiving
// closes only what is still open; a member waiting in several tasks shows the
// oldest and its Stop stops them all.

const at = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const item = (target: string, handle: string, status: ChatParticipantRequestItem["status"], extra: Partial<ChatParticipantRequestItem> = {}): ChatParticipantRequestItem =>
  ({ targetParticipantId: target, targetHandle: handle, prompt: "…", status, createdAt: at(10), updatedAt: at(9), ...extra });
const batch = (id: string, requester: string, handle: string, items: ChatParticipantRequestItem[], extra: Partial<ChatParticipantRequestBatch> = {}): ChatParticipantRequestBatch =>
  ({ id, requesterParticipantId: requester, requesterHandle: handle, source: "mcp", resumeRequester: true, status: "running", depth: 1, requesterDepth: 0,
    createdAt: at(10), updatedAt: at(9), items, ...extra } as ChatParticipantRequestBatch);
const message = (id: string, participantId: string | undefined, content: string, metadata: ChatMessage["metadata"] = {}, minutesAgo = 9): ChatMessage =>
  ({ id, role: participantId ? "participant" : "user", ...(participantId ? { participantId } : {}), content, status: "done", createdAt: at(minutesAgo), metadata } as ChatMessage);
const batchOf = (conversation: Conversation, id: string): ChatParticipantRequestBatch | undefined =>
  conversation.messages.find((candidate) => candidate.id === id)?.metadata?.participantRequest;

/**
 * The worker asked the main session (r1); answering it, the main session gave
 * the helper a task (r2, servesRequestId r1) and ended its turn to wait. `r2`
 * is how that task stands.
 */
function servedChat(r2: { status: ChatParticipantRequestItem["status"]; error?: string }): Conversation {
  const main = mainSession("claude-code", { model: "sonnet" });
  const worker = member("worker-id", "worker", { kind: "claude-code", model: "sonnet", permissions: permissions({ requestParticipants: "allow" }) });
  const helper = member("helper-id", "helper", { kind: "claude-code", model: "sonnet" });
  const conversation = mainSessionChat([main, worker, helper], { participantSessions: [sessionRecord(main, "main-thread")] });
  conversation.messages.push(
    message("u1", undefined, "@worker go", {}, 12),
    message("r1", "worker-id", "@main Which color?", { sourceMessageId: "u1",
      participantRequest: batch("r1-batch", "worker-id", "worker", [item("main-id", "main", "running", { replyMessageId: "main-interim" })]) }, 11),
    message("r2", "main-id", "@helper Find out.", { sourceMessageId: "r1", turnSegmentId: "main-turn",
      participantRequest: batch("r2-batch", "main-id", "main", [item("helper-id", "helper", r2.status, r2.error ? { error: r2.error } : {})],
        { status: r2.status === "running" ? "running" : "interrupted", servesRequestId: "r1", delegation: { start: "clean", turnId: "main-turn" }, triggerMessageId: "r1",
          requesterTurnSegmentId: "main-turn", depth: 2, requesterDepth: 1 }) }, 10),
    message("main-interim", "main-id", "I gave @helper a task; I answer once it is done.", { sourceMessageId: "r1", turnSegmentId: "main-turn",
      requestAnswer: { requestMessageId: "r1", state: "interim", waitingOn: ["r2"] } }, 10)
  );
  return conversation;
}

test("the main session's tasks a restart ended, given answering a request asked of it, wake it with the interruption: it owes that request an answer", async () => {
  const { service, storage, runs } = scenario({ worker: async () => ({ ok: true, content: "unused" }) });
  storage.current = servedChat({ status: "interrupted", error: PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION });
  const parts = chatParts(service);
  await parts.store.requireChat(storage.current.id);
  await parts.requesterResumes.autoResumeParticipantRequest(storage.current.id, "r2");
  await waitFor(() => resumesOf(runs, "main-id").length === 1, 3000);
  assert.match(resumesOf(runs, "main-id")[0]!.prompt, /@helper \(task "[^"]*"\): interrupted/, "told how its task ended");
  await waitFor(() => Boolean(batchOf(storage.current, "r2")?.autoResumeMessageId), 3000);
  // Its answer on that turn answers the request it owed: the worker's.
  await waitFor(() => batchOf(storage.current, "r1")?.items[0]?.status === "answered", 3000);
  await settle();
});

test("a resume of a request made answering another that is never made is written so, and the request it serves ends by it instead of waiting for ever", async () => {
  // The chat archived: its requester is not resumed, now or after an unarchive.
  {
    const { service, storage, runs } = scenario({ worker: async () => ({ ok: true, content: "unused" }) });
    storage.current = servedChat({ status: "answered" });
    storage.current.metadata.archived = true;
    const parts = chatParts(service);
    await parts.store.requireChat(storage.current.id);
    await parts.requesterResumes.autoResumeParticipantRequest(storage.current.id, "r2");
    await waitFor(() => Boolean(batchOf(storage.current, "r2")?.requesterResumeEnded), 3000);
    assert.equal(batchOf(storage.current, "r2")!.requesterResumeEnded!.reason, "archived");
    assert.equal(resumesOf(runs, "main-id").length, 0, "nobody is resumed in an archived chat");
    // Unarchived before the device that wrote the worker's request settled it:
    // the request ends by that mark, not by the archive.
    const unarchived = structuredClone(storage.current);
    unarchived.metadata.archived = false;
    assert.deepEqual(settleWaitingItems(unarchived, () => true).ended, ["r1"]);
    assert.equal(batchOf(unarchived, "r1")!.items[0]!.error, CHAT_ARCHIVED_INTERRUPTION);
    await settle();
  }
  // Its requester left the chat.
  {
    const { service, storage } = scenario({ worker: async () => ({ ok: true, content: "unused" }) });
    storage.current = servedChat({ status: "answered" });
    storage.current.metadata.participants = (storage.current.metadata.participants as ChatParticipant[]).filter((participant) => participant.id !== "main-id");
    const parts = chatParts(service);
    await parts.store.requireChat(storage.current.id);
    await parts.requesterResumes.autoResumeParticipantRequest(storage.current.id, "r2");
    await waitFor(() => Boolean(batchOf(storage.current, "r2")?.requesterResumeEnded), 3000);
    assert.equal(batchOf(storage.current, "r2")!.requesterResumeEnded!.reason, "not-made");
    await settle();
  }
});

test("archiving closes only requests still open: settled history (denied, interrupted, never resumed, its requester gone) is left as it is", () => {
  const main = mainSession("claude-code", { model: "sonnet" });
  const worker = member("worker-id", "worker", { kind: "claude-code", model: "sonnet" });
  const helper = member("helper-id", "helper", { kind: "claude-code", model: "sonnet" });
  const conversation = mainSessionChat([main, worker, helper]);
  conversation.messages.push(
    message("denied", "main-id", "@helper a", { participantRequest: batch("denied-batch", "main-id", "main", [item("helper-id", "helper", "denied")], { status: "denied" }) }, 50),
    message("cut", "main-id", "@helper b", { participantRequest: batch("cut-batch", "main-id", "main",
      [item("helper-id", "helper", "interrupted", { error: PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION })], { status: "interrupted", delegation: { start: "clean", turnId: "old-turn" } }) }, 40),
    message("never", "worker-id", "@helper c", { participantRequest: batch("never-batch", "worker-id", "worker", [item("helper-id", "helper", "answered")], { status: "answered", servesRequestId: "denied" }) }, 30),
    message("gone", "former-id", "@helper d", { participantRequest: batch("gone-batch", "former-id", "former", [item("helper-id", "helper", "answered")], { status: "answered" }) }, 20),
    message("open", "main-id", "@worker e", { participantRequest: batch("open-batch", "main-id", "main", [item("worker-id", "worker", "pending_approval")], { status: "pending_approval" }) }, 5)
  );
  conversation.metadata.pendingAppToolApprovals = [{ id: "approval-open", conversationId: conversation.id, requesterParticipantId: "main-id", requesterHandle: "main", requesterRoleConfigId: "main-session", toolName: "app_chat_request_participants",
    capability: "participants.request", status: "pending", request: { requests: [{ target: "worker", prompt: "e" }], requestMessageId: "open" }, summary: "@main asks @worker",
    createdAt: at(5), updatedAt: at(5) } as unknown as ChatAppToolApproval];
  const history = ["denied", "cut", "never", "gone"].map((id) => structuredClone(conversation.messages.find((candidate) => candidate.id === id)));
  conversation.metadata.archived = true;
  assert.deepEqual(closeEndedQuestions(conversation, () => true), [{ requestMessageId: "open", reason: "archived" }]);
  assert.deepEqual(["denied", "cut", "never", "gone"].map((id) => conversation.messages.find((candidate) => candidate.id === id)), history, "history untouched");
  const open = batchOf(conversation, "open")!;
  assert.equal(open.items[0]!.status, "interrupted");
  assert.equal(open.requesterResumeEnded?.reason, "archived");
  assert.equal((conversation.metadata.pendingAppToolApprovals as ChatAppToolApproval[])[0]!.status, "denied", "its card closes");
});

test("archiving closes the main session's tasks of a turn together: one still open keeps the ended ones of its turn from resuming it after an unarchive", () => {
  const main = mainSession("claude-code", { model: "sonnet" });
  const conversation = mainSessionChat([main, member("worker-id", "worker"), member("helper-id", "helper")]);
  conversation.messages.push(
    message("done-task", "main-id", "@worker a", { participantRequest: batch("done-batch", "main-id", "main", [item("worker-id", "worker", "answered")],
      { status: "answered", delegation: { start: "clean", turnId: "turn-1" } }) }, 5),
    message("open-task", "main-id", "@helper b", { participantRequest: batch("open-batch", "main-id", "main", [item("helper-id", "helper", "running")],
      { delegation: { start: "clean", turnId: "turn-1" } }) }, 5)
  );
  conversation.metadata.archived = true;
  assert.deepEqual(closeEndedQuestions(conversation, () => true).map((closed) => closed.requestMessageId).sort(), ["done-task", "open-task"]);
});

test("a member waiting in two tasks: its line names whom it waits for in the oldest, and its Stop stops both", async () => {
  const main = mainSession("claude-code", { model: "sonnet" });
  const worker = member("worker-id", "worker", { kind: "claude-code", model: "sonnet" });
  const helper = member("helper-id", "helper", { kind: "claude-code", model: "sonnet" });
  const other = member("other-id", "other", { kind: "claude-code", model: "sonnet" });
  const conversation = mainSessionChat([main, worker, helper, other]);
  const task = (n: number, asks: { id: string; handle: string }, minutesAgo: number) => [
    message(`task-${n}`, "main-id", `@worker task ${n}`, { participantRequest: batch(`task-${n}-batch`, "main-id", "main", [item("worker-id", "worker", "running", { replyMessageId: `interim-${n}` })]) }, minutesAgo),
    message(`own-${n}`, "worker-id", `@${asks.handle} ?`, { sourceMessageId: `task-${n}`, participantRequest: batch(`own-${n}-batch`, "worker-id", "worker",
      [item(asks.id, asks.handle, "running")], { servesRequestId: `task-${n}` }) }, minutesAgo - 1),
    message(`interim-${n}`, "worker-id", "Asked; I go on once answered.", { sourceMessageId: `task-${n}`,
      requestAnswer: { requestMessageId: `task-${n}`, state: "interim", waitingOn: [`own-${n}`] } }, minutesAgo - 1)
  ];
  conversation.messages.push(...task(1, { id: "helper-id", handle: "helper" }, 20), ...task(2, { id: "other-id", handle: "other" }, 10));
  const wait = sessionsMembersWaitingOnOwnRequests(conversation.messages).get("worker-id")!;
  assert.equal(sessionsOwnRequestWaitLabel(wait), "Waiting for @helper", "the oldest task's");
  assert.equal(wait.requestMessageId, "task-1");
  assert.deepEqual(wait.requestMessageIds, ["task-1", "task-2"]);
  const { service, storage } = scenario({ worker: async () => ({ ok: true, content: "unused" }) });
  storage.current = conversation;
  await chatParts(service).store.requireChat(conversation.id);
  await service.requestSettling.stopWaitingTasks({ conversationId: conversation.id, participantId: "worker-id" });
  assert.deepEqual(["task-1", "task-2"].map((id) => batchOf(storage.current, id)!.items[0]!.status), ["interrupted", "interrupted"]);
  await settle();
});
