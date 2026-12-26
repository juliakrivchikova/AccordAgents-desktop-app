import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { ChatMessage, ChatParticipantRequestBatch, Conversation, ParticipantConfig } from "../../shared/types";
import {
  mainActor, mainSession, mainSessionChat, member, quitRequestChat, resumesOf, sessionRecord, testService, waitFor
} from "./chat/test/mainSessionFixtures";

// --- several app_chat_request_participants calls in one requester turn --------

/** Member runs the test ends one at a time, in the order they started. */
function heldRuns() {
  const waiting = new Map<string, Array<(content: string) => void>>();
  const run = (participant: ParticipantConfig, _prompt: string, _options: any, signal?: AbortSignal) =>
    new Promise<any>((resolve) => {
      const queue = waiting.get(participant.id) ?? [];
      queue.push((content) => resolve({ participant, ok: true, content, durationMs: 1 }));
      waiting.set(participant.id, queue);
      signal?.addEventListener("abort", () => resolve({ participant, ok: false, error: "Chat run cancelled.", durationMs: 1 }), { once: true });
    });
  return {
    run,
    started: (id: string, count = 1) => (waiting.get(id)?.length ?? 0) >= count,
    release: (id: string, content: string) => waiting.get(id)?.shift()?.(content)
  };
}

const requestMessages = (conversation: Conversation) => conversation.messages.filter((message) => message.metadata?.participantRequest);
const batchOf = (message: ChatMessage) => message.metadata!.participantRequest!;
const resumeLines = (conversation: Conversation, requestId: string) => conversation.messages.filter((message) =>
  message.role === "system" && message.metadata?.sourceMessageId === requestId && message.content.startsWith("Auto-resumed @main"));

/** The main session's turn "turn-ask" asking with the request tool, as its
 *  CLI calls it (same turn, same run). */
const askingTurn = () => mainActor(undefined, { turnSegmentId: "turn-ask", runId: "run-ask" });

test("two requests to one member in one call are refused whole and said, never cut to the first", async () => {
  const main = mainSession("codex-cli", { model: undefined });
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, member("alpha-id", "alpha")], { participantSessions: [sessionRecord(main, "main-thread")] }) });
  const answer = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: "Count the files." }, { target: "alpha", prompt: "Count the tests." }] });
  assert.equal(answer.ok, false);
  assert.match(JSON.stringify(answer), /Two requests to @alpha in one call/);
  assert.deepEqual([requestMessages(storage.current).length, runs.length], [0, 0]);
});

test("a turn makes a second request while its first still waits, and each resumes the requester once with its own replies", async () => {
  const main = mainSession("codex-cli", { model: undefined });
  const held = heldRuns();
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, member("alpha-id", "alpha"), member("beta-id", "beta")], { participantSessions: [sessionRecord(main, "main-thread")] }),
    run: (participant, prompt, options, signal) => participant.id === "main-id"
      ? Promise.resolve({ participant, ok: true, content: "Continued.", durationMs: 1 })
      : held.run(participant, prompt, options, signal)
  });

  const first = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: "Count the files." }] });
  assert.equal(first.status, "running", JSON.stringify(first));
  await waitFor(() => held.started("alpha-id"));
  // The first request is still waiting: a second call of the same turn is a request of its own.
  const second = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "beta", prompt: "Count the tests." }] });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.status, "running", JSON.stringify(second));
  await waitFor(() => held.started("beta-id"));

  const [alphaRequest, betaRequest] = requestMessages(storage.current);
  assert.equal(batchOf(alphaRequest!).requesterTurnSegmentId, "turn-ask");
  assert.equal(batchOf(betaRequest!).requesterTurnSegmentId, "turn-ask");

  // The second ends first: it resumes the requester with its reply alone.
  held.release("beta-id", "Tests: 7.");
  await waitFor(() => Boolean(batchOf(requestMessages(storage.current)[1]!).autoResumeMessageId));
  assert.equal(resumesOf(runs, "main-id").length, 1);
  assert.equal(batchOf(requestMessages(storage.current)[0]!).autoResumeMessageId, undefined, "the first still waits for its member");
  assert.match(resumesOf(runs, "main-id")[0]!.prompt, /Tests: 7\./);

  held.release("alpha-id", "Files: 12.");
  await waitFor(() => Boolean(batchOf(requestMessages(storage.current)[0]!).autoResumeMessageId));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const resumes = resumesOf(runs, "main-id");
  assert.equal(resumes.length, 2, "one resume per request, none lost or doubled");
  assert.match(resumes[1]!.prompt, /Files: 12\./);
  const [alphaDone, betaDone] = requestMessages(storage.current).map(batchOf);
  assert.notEqual(alphaDone!.autoResumeMessageId, betaDone!.autoResumeMessageId);
  assert.deepEqual([alphaDone!.status, betaDone!.status], ["completed", "completed"]);
  assert.equal(resumeLines(storage.current, alphaRequest!.id).length, 1);
  assert.equal(resumeLines(storage.current, betaRequest!.id).length, 1);
});

test("two requests of one turn to the same member each resume the requester once", async () => {
  const main = mainSession("codex-cli", { model: undefined });
  const held = heldRuns();
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, member("alpha-id", "alpha")], { participantSessions: [sessionRecord(main, "main-thread")] }),
    run: (participant, prompt, options, signal) => participant.id === "main-id"
      ? Promise.resolve({ participant, ok: true, content: "Continued.", durationMs: 1 })
      : held.run(participant, prompt, options, signal)
  });

  await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: "First question." }] });
  await waitFor(() => held.started("alpha-id"));
  const second = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: "Second question." }] });
  assert.equal(second.status, "running", JSON.stringify(second));
  held.release("alpha-id", "First answer.");
  await waitFor(() => held.started("alpha-id"));
  held.release("alpha-id", "Second answer.");
  await waitFor(() => requestMessages(storage.current).every((message) => Boolean(batchOf(message).autoResumeMessageId)));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(resumesOf(runs, "main-id").length, 2);
  for (const message of requestMessages(storage.current)) {
    assert.equal(resumeLines(storage.current, message.id).length, 1);
    assert.equal(batchOf(message).items[0]!.status, "answered");
  }
});

test("the per-turn count still holds: a fifth request of one turn is refused", async () => {
  const main = mainSession("codex-cli", { model: undefined });
  const held = heldRuns();
  const { service } = testService({
    conversation: mainSessionChat([main, member("alpha-id", "alpha")], { participantSessions: [sessionRecord(main, "main-thread")] }),
    run: held.run
  });
  for (let index = 0; index < 4; index += 1) {
    const asked = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: `Question ${index}.` }] });
    assert.equal(asked.ok, true, JSON.stringify(asked));
  }
  const fifth = await service.requestParticipantsFromTool(askingTurn(), { requests: [{ target: "alpha", prompt: "Question 4." }] });
  assert.equal(fifth.ok, false);
  assert.match(String(fifth.error), /member request turn limit \(4\) reached/);
});

/** quitRequestChat's request "request-1" (turn "turn-1"), with a second
 *  request of the same turn that ended earlier and already resumed the
 *  requester, in a turn that wrote after the first one ended. */
function chatWithResumedSibling(): Conversation {
  const conversation = quitRequestChat("interrupted");
  const at = conversation.messages.find((message) => message.id === "request-1")!.createdAt;
  const later = new Date(Date.parse(at) + 60_000).toISOString();
  const sibling: ChatParticipantRequestBatch = {
    ...batchOf(conversation.messages.find((message) => message.id === "request-1")!),
    id: "batch-2", status: "completed", autoResumeMessageId: "sibling-resume-reply",
    items: [{ targetParticipantId: "helper-id", targetHandle: "helper", prompt: "Other job.", status: "answered", createdAt: at, updatedAt: at, replyMessageId: "sibling-reply" }]
  };
  conversation.messages.push(
    { id: "request-2", role: "participant", participantId: "main-id", participantLabel: "@main", content: "@helper Other job.", createdAt: at, status: "done",
      metadata: { sourceMessageId: "user-message", threadId: "user-message", participantRequest: sibling } } as ChatMessage,
    { id: "sibling-reply", role: "participant", participantId: "helper-id", participantLabel: "@helper", content: "Other job done.", createdAt: at, status: "done",
      metadata: { sourceMessageId: "request-2", chatThreadRootId: "request-2" } } as ChatMessage,
    { id: "sibling-resume-line", role: "system", content: "Auto-resumed @main after member request.\nTarget replies/errors are in the transcript above.", createdAt: later, status: "done",
      metadata: { sourceMessageId: "request-2", parentMessageId: "request-2" } } as ChatMessage,
    { id: "sibling-resume-reply", role: "participant", participantId: "main-id", participantLabel: "@main", content: "Got the other job.", createdAt: later, status: "done",
      metadata: { sourceMessageId: "sibling-resume-line", turnSegmentId: "turn-resume-2", runId: "run-resume-2" } } as ChatMessage
  );
  return conversation;
}

test("after a restart, a request is still resumed when the requester's only later turn was its resume with another request of the same turn", async () => {
  const { service, storage, runs } = testService({ conversation: chatWithResumedSibling() });
  await chatParts(service).store.requireChat("conversation-1");
  await waitFor(() => Boolean(batchOf(storage.current.messages.find((message: ChatMessage) => message.id === "request-1")!).autoResumeMessageId));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(resumesOf(runs, "main-id").length, 1);
  assert.equal(resumeLines(storage.current, "request-1").length, 1);
  assert.equal(resumeLines(storage.current, "request-2").length, 1, "the other request is not resumed again");
});

test("after a restart, a request is still resumed when that other resume asked again and was resumed with that answer", async () => {
  const conversation = chatWithResumedSibling();
  const resumeReply = conversation.messages.find((message) => message.id === "sibling-resume-reply")!;
  const later = new Date(Date.parse(resumeReply.createdAt) + 60_000).toISOString();
  const nested: ChatParticipantRequestBatch = {
    ...batchOf(conversation.messages.find((message) => message.id === "request-2")!),
    id: "batch-3", autoResumeMessageId: "nested-resume-reply", triggerMessageId: "sibling-resume-line", requesterTurnSegmentId: "turn-resume-2",
    items: [{ targetParticipantId: "helper-id", targetHandle: "helper", prompt: "Follow-up.", status: "answered", createdAt: later, updatedAt: later, replyMessageId: "nested-reply" }]
  };
  conversation.messages.push(
    { id: "request-3", role: "participant", participantId: "main-id", participantLabel: "@main", content: "@helper Follow-up.", createdAt: resumeReply.createdAt, status: "done",
      metadata: { sourceMessageId: "sibling-resume-line", participantRequest: nested } } as ChatMessage,
    { id: "nested-resume-line", role: "system", content: "Auto-resumed @main after member request.", createdAt: later, status: "done",
      metadata: { sourceMessageId: "request-3", parentMessageId: "request-3" } } as ChatMessage,
    { id: "nested-resume-reply", role: "participant", participantId: "main-id", participantLabel: "@main", content: "Got the follow-up.", createdAt: later, status: "done",
      metadata: { sourceMessageId: "nested-resume-line", turnSegmentId: "turn-resume-3", runId: "run-resume-3" } } as ChatMessage
  );
  const { service, storage, runs } = testService({ conversation });
  await chatParts(service).store.requireChat("conversation-1");
  await waitFor(() => Boolean(batchOf(storage.current.messages.find((message: ChatMessage) => message.id === "request-1")!).autoResumeMessageId));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(resumesOf(runs, "main-id").length, 1);
});

test("after a restart, another request the asking turn made after this one ended is not the requester going on", async () => {
  const conversation = quitRequestChat("interrupted");
  const first = conversation.messages.find((message) => message.id === "request-1")!;
  const later = new Date(Date.parse(first.createdAt) + 60_000).toISOString();
  conversation.messages.push({ id: "request-2", role: "participant", participantId: "main-id", participantLabel: "@main", content: "@helper Quick check.", createdAt: later, status: "done",
    metadata: { sourceMessageId: "user-message", threadId: "user-message", participantRequest: {
      ...batchOf(first), id: "batch-2", resumeRequester: false, completedInToolCall: true, status: "completed", createdAt: later, updatedAt: later,
      items: [{ targetParticipantId: "helper-id", targetHandle: "helper", prompt: "Quick check.", status: "answered", createdAt: later, updatedAt: later }]
    } } } as ChatMessage);
  const { service, storage, runs } = testService({ conversation });
  await chatParts(service).store.requireChat("conversation-1");
  await waitFor(() => Boolean(batchOf(storage.current.messages.find((message: ChatMessage) => message.id === "request-1")!).autoResumeMessageId));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(resumesOf(runs, "main-id").length, 1);
});

test("after a restart, a request is not resumed when the requester went on in a turn of its own after it ended", async () => {
  const conversation = chatWithResumedSibling();
  const later = conversation.messages.find((message) => message.id === "sibling-resume-reply")!.createdAt;
  conversation.messages.push({ id: "own-turn", role: "participant", participantId: "main-id", participantLabel: "@main", content: "Moving on.", createdAt: later, status: "done",
    metadata: { sourceMessageId: "script-wakeup", turnSegmentId: "turn-other", runId: "run-other" } } as ChatMessage);
  const { service, runs, debugEvents } = testService({ conversation });
  await chatParts(service).store.requireChat("conversation-1");
  await waitFor(() => debugEvents.some((event) => event.event === "chat.participant-request.auto-resume.settled" && event.payload.reason === "moved-on"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(resumesOf(runs, "main-id").length, 0);
});
