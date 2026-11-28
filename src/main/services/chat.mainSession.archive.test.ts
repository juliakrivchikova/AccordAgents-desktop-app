import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "../../shared/types";
import { CHAT_ARCHIVED_INTERRUPTION } from "./chat/constants";
import { mainActor, resumesOf, waitFor } from "./chat/test/mainSessionFixtures";
import { asksMainThenAnswers, itemOf, requestBy, scenario, settle, type Reply } from "./chat/test/ownRequestFixtures";

// Nothing blocks archiving a chat (the User, 2026-11-28): members running or
// waiting in it stop at once, as her Stop all stops them, and what the
// archiving interrupted says so. No member starts in it afterwards.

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
});
