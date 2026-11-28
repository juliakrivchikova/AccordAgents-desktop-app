import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage, Conversation } from "../../shared/types";
import { chatAppToolApprovals } from "./chat/approvals/approvalRecords";
import { CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_STOPPED_BY_USER } from "./chat/constants";
import { scriptApproval } from "./chat/test/cardFixtures";
import { chatParts } from "./chat/test/chatParts";
import { mainActor, resumesOf, testService, waitFor } from "./chat/test/mainSessionFixtures";
import { asksMainThenAnswers, itemOf, machineMemberChat, requestBy, scenario, settle, type Reply } from "./chat/test/ownRequestFixtures";

// Nothing blocks archiving a chat (the User, 2026-11-28): members running or
// waiting in it stop at once, as her Stop all stops them, and what the
// archiving interrupted says so. No member starts in it afterwards. A member
// she stops (Stop, Stop all, archiving) has its own open cards closed with it,
// as Claude Code's prompts go with a stopped turn (the User, 2026-11-28).

const workerCard = (conversation: Conversation) => chatAppToolApprovals(conversation).find((approval) => approval.requesterParticipantId === "worker-id" && approval.id !== "worker-script");

const blocksUntilStopped = (_prompt: string, signal?: AbortSignal): Promise<Reply> => new Promise((resolve) =>
  signal?.addEventListener("abort", () => resolve({ ok: false, content: "", error: "Chat run cancelled." }), { once: true }));

test("archiving a chat while one member runs and another waits on it archives at once, stops both, says why, and wakes nobody", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers, answer: blocksUntilStopped });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "t", runId: "r" }), { requests: [{ target: "worker", prompt: "Pick a color: ask me first." }] });
  // The main session answers the worker's question (runs); the worker waits for it.
  let answering: ChatMessage | undefined;
  await waitFor(() => Boolean(answering = storage.current.messages.find((message: ChatMessage) => message.participantId === "main-id" && message.status === "pending")));
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "running" && storage.current.messages.some((message: ChatMessage) => message.participantId === "worker-id" && message.status === "done"));
  await settle();
  const runsBefore = runs.length;

  const saved = await service.setArchived({ conversationId: storage.current.id, archived: true });
  assert.equal(saved?.metadata.archived, true, "archived at once");

  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted" && itemOf(storage.current, "worker-id")?.status === "interrupted");
  await settle();
  const reply = storage.current.messages.find((message: ChatMessage) => message.id === answering!.id)!;
  assert.equal(reply.status, "error");
  assert.equal(reply.metadata?.terminalReason, "user-stopped");
  assert.match(reply.content, /interrupted: the chat was archived/, "the interrupted reply says the archiving did it");
  assert.equal(itemOf(storage.current, "worker-id")!.error, CHAT_ARCHIVED_INTERRUPTION, "the question the archiving cut says so");
  assert.equal(itemOf(storage.current, "main-id")!.error, CHAT_ARCHIVED_INTERRUPTION, "so does the task whose member waited");
  assert.equal(runs.length, runsBefore, "nobody is resumed or started in the archived chat");
  assert.equal(resumesOf(runs, "main-id").length, 0);
  assert.deepEqual(Object.keys((storage.current.metadata.activeRunParticipantIdsByRunId ?? {}) as Record<string, string>), [], "no run is left");
  assert.notEqual(storage.current.metadata.running, true);
});

test("archiving a chat whose member only waits for the User's card on its question clears the wait and ends the task", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers, workerPermissions: { requestParticipants: "ask" } });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "t", runId: "r" }), { requests: [{ target: "worker", prompt: "Pick a color: ask me first." }] });
  await waitFor(() => itemOf(storage.current, "worker-id")?.status === "pending_approval");
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.participantId === "worker-id" && message.status === "done"));
  await settle();
  assert.equal(itemOf(storage.current, "main-id")!.status, "running", "the task waits for its member");
  const runsBefore = runs.length;

  await service.setArchived({ conversationId: storage.current.id, archived: true });

  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted");
  await settle();
  assert.equal(itemOf(storage.current, "main-id")!.error, CHAT_ARCHIVED_INTERRUPTION);
  assert.equal(runs.length, runsBefore, "nobody is resumed or started");
  assert.equal(requestBy(storage.current, "main-id")!.batch.autoResumeMessageId, undefined, "the main session is not woken in the archived chat");
  // The worker's own card closed with the archiving, and says so.
  await waitFor(() => workerCard(storage.current)?.status !== "pending");
  assert.equal(workerCard(storage.current)!.status, "denied");
  assert.equal(itemOf(storage.current, "worker-id")!.status, "interrupted");
  assert.equal(itemOf(storage.current, "worker-id")!.error, CHAT_ARCHIVED_INTERRUPTION);
  assert.equal(requestBy(storage.current, "worker-id")!.batch.requesterResumeEnded?.reason, "stopped", "its asker is resumed by nobody");
  await assert.rejects(service.respondToAppToolApproval({ conversationId: storage.current.id, approvalId: workerCard(storage.current)!.id, approve: true }), /already been answered/);
});

test("the User's Stop of a member that waits on its own question closes that member's open card at once, not another member's", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers, workerPermissions: { requestParticipants: "ask" } });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "t", runId: "r" }), { requests: [{ target: "worker", prompt: "Pick a color: ask me first." }] });
  await waitFor(() => itemOf(storage.current, "worker-id")?.status === "pending_approval");
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.participantId === "worker-id" && message.status === "done"));
  await settle();
  // Another member's open question card (the main session's), and a card of
  // the worker's that is no question (a scheduled task it proposed): this Stop leaves both.
  await chatParts(service).store.saveChatChange(storage.current, () => {
    storage.current.metadata.pendingAppToolApprovals = [...chatAppToolApprovals(storage.current),
      { ...workerCard(storage.current)!, id: "main-card", requesterParticipantId: "main-id", requesterHandle: "main" },
      { ...scriptApproval("worker-script", storage.current.id), requesterParticipantId: "worker-id", requesterHandle: "worker" }];
  });
  const byRun = (storage.current.metadata.activeRunParticipantIdsByRunId ?? {}) as Record<string, string>;
  const waitRunId = Object.keys(byRun).find((runId) => byRun[runId] === "worker-id");
  assert.ok(waitRunId, "the worker waits on its question");
  const runsBefore = runs.length;

  service.cancelRun(waitRunId!);

  await waitFor(() => workerCard(storage.current)?.status !== "pending" && itemOf(storage.current, "main-id")?.status === "interrupted");
  await settle();
  assert.equal(workerCard(storage.current)!.status, "denied", "the stopped member's card closed");
  assert.equal(itemOf(storage.current, "worker-id")!.status, "interrupted");
  assert.equal(itemOf(storage.current, "worker-id")!.error, PARTICIPANT_REQUEST_STOPPED_BY_USER, "its question says the User stopped it");
  assert.equal(requestBy(storage.current, "worker-id")!.batch.requesterResumeEnded?.reason, "stopped");
  assert.equal(itemOf(storage.current, "main-id")!.error, PARTICIPANT_REQUEST_STOPPED_BY_USER, "so does the task it waited in");
  assert.equal(chatAppToolApprovals(storage.current).find((approval) => approval.id === "main-card")?.status, "pending", "another member's card stays");
  assert.equal(chatAppToolApprovals(storage.current).find((approval) => approval.id === "worker-script")?.status, "pending", "a card that is no question stays");
  await assert.rejects(service.respondToAppToolApproval({ conversationId: storage.current.id, approvalId: workerCard(storage.current)!.id, approve: true }), /already been answered/);
  // The stopped member is not resumed; the main session hears its task was stopped, as before.
  const after = runs.slice(runsBefore) as Array<{ participant: { id: string }; prompt: string }>;
  assert.deepEqual(after.map((run) => run.participant.id), ["main-id"]);
  assert.match(after[0]!.prompt, /@worker: Stopped by User\./);
});

test("archiving waits for the CLIs it stopped to let go of their processes before it closes them, then archives", async () => {
  // A stopped CLI unwinds for a moment: its process is not closed under it.
  let nativeWork = false;
  const closed: number[] = [];
  const { service, storage } = scenario({
    worker: asksMainThenAnswers,
    answer: (_prompt, signal) => new Promise((resolve) => {
      nativeWork = true;
      signal?.addEventListener("abort", () => setTimeout(() => {
        nativeWork = false;
        resolve({ ok: false, content: "", error: "Chat run cancelled." });
      }, 150), { once: true });
    }),
    closeSessions: async () => {
      if (nativeWork) throw new Error("Chat cannot be closed while native work is running.");
      closed.push(Date.now());
    }
  });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "t", runId: "r" }), { requests: [{ target: "worker", prompt: "Pick a color: ask me first." }] });
  await waitFor(() => nativeWork);
  const saved = await service.setArchived({ conversationId: storage.current.id, archived: true });
  assert.equal(saved?.metadata.archived, true);
  assert.equal(closed.length, 1, "closed once the stopped run let go");
  assert.equal(nativeWork, false);
});

test("a chat archived while this device was away does not wait again on a member's own question at its next look: the task ends as the archiving ended it", async () => {
  const conversation = machineMemberChat({ items: "pending_approval", status: "pending_approval", local: true });
  conversation.metadata = { ...conversation.metadata, archived: true, archivedAt: new Date().toISOString() };
  const { service, storage, runs } = testService({ conversation });
  await chatParts(service).store.requireChat("conversation-1");
  await waitFor(() => itemOf(storage.current, "main-id")?.status !== "running");
  await settle();
  const item = itemOf(storage.current, "main-id")!;
  assert.equal(item.status, "interrupted");
  assert.equal(item.error, CHAT_ARCHIVED_INTERRUPTION);
  assert.equal(runs.length, 0, "nobody is started or resumed in the archived chat");
});
