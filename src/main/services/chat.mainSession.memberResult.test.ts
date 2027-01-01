import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { sessionsMembersWaitingOnOwnRequests, sessionsOwnRequestWaitLabel } from "../../shared/mainSessionView";
import { sessionsTaskEntries } from "../../shared/sessionsTaskEntries";
import type { ChatMessage, ChatParticipantRequestBatch, Conversation } from "../../shared/types";
import { CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_STOPPED_BY_USER } from "./chat/constants";
import { mainActor, member, resumesOf, waitFor } from "./chat/test/mainSessionFixtures";
import { selfCompactionResumeRunId } from "./chat/compaction/selfCompactionMarks";
import { addedAnswerFor, closeEndedQuestions, followUpAnswerFor, requestAnswerFor, requestWorkedFor, servedRequestId, settleWaitingItems } from "./chat/requests/requestAnswers";
import { asksMainThenAnswers, batches, itemOf, machineMemberChat, replyText, requestBy, scenario, settle, taskEnded, type Reply } from "./chat/test/ownRequestFixtures";

// A member's final result (the User, 2026-11-28): a member that asks someone
// itself while it works on a task, and ends its turn to wait, answers the
// task with the turn it is resumed in; a background command it left running
// adds a follow-up. Only the device that wrote the task ends it, by the marks
// the member's device writes on its replies (requestAnswers).

const give = (service: ReturnType<typeof scenario>["service"], prompt = "Pick a color: ask me first.") =>
  service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "worker", prompt }] });

const workerReplies = (conversation: Conversation) => conversation.messages.filter((message: ChatMessage) => message.participantId === "worker-id" && message.role === "participant" &&
  !message.metadata?.participantRequest);

test("a member that asks the main session and ends its turn answers the task with the turn its answer resumes; the main session is woken once, with that answer", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers, answer: async () => { await held; return { ok: true, content: "blue" }; } });
  assert.equal((await give(service)).ok, true);

  // Its turn is over, its question out: the task waits, marked by its reply.
  await waitFor(() => workerReplies(storage.current).some((message) => message.status === "done"));
  await settle();
  const waiting = itemOf(storage.current, "main-id")!;
  assert.equal(waiting.status, "running", "the task waits for the member's answer");
  const interim = storage.current.messages.find((message: ChatMessage) => message.id === waiting.replyMessageId)!;
  assert.equal(interim.metadata?.requestAnswer?.state, "interim");
  assert.equal(interim.metadata?.requestAnswer?.waitingOn?.[0], requestBy(storage.current, "worker-id")!.message.id);
  assert.equal(requestBy(storage.current, "worker-id")!.batch.servesRequestId, requestBy(storage.current, "main-id")!.message.id, "its question notes the task it serves");
  assert.equal(taskEnded(runs).length + resumesOf(runs, "main-id").filter((run) => run.prompt.includes("FINAL")).length, 0, "nobody is woken with the interim line");
  const waits = sessionsMembersWaitingOnOwnRequests(storage.current.messages);
  assert.equal(sessionsOwnRequestWaitLabel(waits.get("worker-id")!), "Waiting for @main", "its line says whom it waits for");

  release();
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  await settle();
  const item = itemOf(storage.current, "main-id")!;
  assert.equal(item.status, "answered");
  assert.equal(replyText(storage.current, item.replyMessageId), "FINAL: blue", "its answer is the reply of the turn it was resumed in");
  assert.deepEqual(item.earlierReplyMessageIds?.map((id) => replyText(storage.current, id)), ["I asked the main session; I go on once it answers."]);
  const woken = resumesOf(runs, "main-id").filter((run) => run.prompt.includes("Auto-resumed @main after member request.\nTarget replies"));
  assert.equal(woken.length, 1, "woken once");
  assert.match(woken[0]!.prompt, /FINAL: blue/);
});

test("the User's Stop of a member waiting on its own question ends only that task, closes its question and stops what it asked; the member is not resumed", async () => {
  let answerSignal: AbortSignal | undefined;
  const { service, storage, runs, workerTurns } = scenario({
    worker: asksMainThenAnswers,
    answer: (_prompt, signal) => new Promise<Reply>((resolve) => {
      answerSignal = signal;
      signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }), { once: true });
    })
  });
  await give(service);
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "running" && Boolean(answerSignal) &&
    storage.current.messages.find((message: ChatMessage) => message.id === itemOf(storage.current, "main-id")?.replyMessageId)?.metadata?.requestAnswer?.state === "interim");
  const task = requestBy(storage.current, "main-id")!.message.id;

  await service.requestSettling.stopWaitingTasks({ conversationId: storage.current.id, requestMessageId: task, participantId: "worker-id" });
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted");
  assert.equal(itemOf(storage.current, "main-id")!.error, PARTICIPANT_REQUEST_STOPPED_BY_USER);
  await waitFor(() => Boolean(requestBy(storage.current, "worker-id")?.batch.requesterResumeEnded));
  assert.equal(requestBy(storage.current, "worker-id")!.batch.requesterResumeEnded!.reason, "stopped");
  await waitFor(() => answerSignal!.aborted, 3000);
  await settle();
  assert.equal(workerTurns(), 1, "the member is not resumed for a task that ended");
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  assert.match(resumesOf(runs, "main-id").at(-1)!.prompt, /Stopped by User/);
});

test("archiving the chat while a member waits on its own question ends its task and question with the archive's words, and wakes nobody", async () => {
  let answerSignal: AbortSignal | undefined;
  const { service, storage, runs, workerTurns } = scenario({
    worker: asksMainThenAnswers,
    answer: (_prompt, signal) => new Promise<Reply>((resolve) => {
      answerSignal = signal;
      signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }), { once: true });
    })
  });
  await give(service);
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "running" && Boolean(answerSignal) &&
    storage.current.messages.find((message: ChatMessage) => message.id === itemOf(storage.current, "main-id")?.replyMessageId)?.metadata?.requestAnswer?.state === "interim");
  const resumesBefore = resumesOf(runs, "main-id").length;

  const saved = await service.setArchived({ conversationId: storage.current.id, archived: true });
  assert.equal(saved?.metadata.archived, true, "archived at once");
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted");
  assert.equal(itemOf(storage.current, "main-id")!.error, CHAT_ARCHIVED_INTERRUPTION);
  await waitFor(() => requestBy(storage.current, "worker-id")?.batch.requesterResumeEnded?.reason === "archived");
  await waitFor(() => answerSignal!.aborted, 3000);
  await settle();
  assert.equal(workerTurns(), 1);
  assert.equal(resumesOf(runs, "main-id").length, resumesBefore, "nothing starts in an archived chat");
});

test("archiving the chat while a member runs stops its turn at once; its reply and its task say the archive stopped them", async () => {
  let started = false;
  const { service, storage } = scenario({
    worker: (_turn, _prompt, _ask, signal) => new Promise<Reply>((resolve) => {
      started = true;
      signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }), { once: true });
    })
  });
  await give(service, "Work on it.");
  await waitFor(() => started);
  const saved = await service.setArchived({ conversationId: storage.current.id, archived: true });
  assert.equal(saved?.metadata.archived, true);
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted", 3000);
  assert.equal(itemOf(storage.current, "main-id")!.error, CHAT_ARCHIVED_INTERRUPTION);
  const reply = storage.current.messages.find((message: ChatMessage) => message.id === itemOf(storage.current, "main-id")!.replyMessageId);
  assert.match(reply?.content ?? "", /archived/);
  await assert.rejects(give(service, "Again.").then((result) => { if (result.ok === false || result.status === "failed") throw new Error(String(result.error)); return result; }), /Unarchive|archived/i);
});

test("a follow-up its member writes after answering wakes the requester a second time, once, and shows under the task's answer", async () => {
  const { service, storage, runs } = scenario({ worker: async () => ({ ok: true, content: "Started the build; first answer." }) });
  await give(service, "Build it.");
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  const answer = workerReplies(storage.current).find((message) => message.status === "done")!;
  assert.equal(answer.metadata?.requestAnswer?.state, "final");
  const before = resumesOf(runs, "main-id").length + runs.filter((run) => run.prompt.includes("added to its answer")).length;

  // Its background command finished: the CLI went on by itself, from that reply.
  const followUp = { id: "follow-up", role: "participant", participantId: "worker-id", content: "Build finished: 3 tests failed.", createdAt: new Date().toISOString(), status: "done",
    metadata: { sourceMessageId: answer.id, requestAnswer: followUpAnswerFor(storage.current, answer, { status: "done", metadata: {} } as ChatMessage) } } as ChatMessage;
  const parts = chatParts(service);
  const live = await parts.store.requireChat(storage.current.id);
  await parts.store.saveChatChange(live, () => { live.messages.push(followUp); });
  await waitFor(() => runs.some((run) => run.participant.id === "main-id" && run.prompt.includes("added to its answer")));
  await settle();
  // Saved again (any change): it is not woken twice.
  const again = await parts.store.requireChat(storage.current.id);
  await parts.store.saveChatChange(again, () => { again.title = `${again.title} `; });
  await settle();
  const woken = runs.filter((run) => run.participant.id === "main-id" && run.prompt.includes("added to its answer"));
  assert.equal(woken.length, 1);
  assert.ok(resumesOf(runs, "main-id").length + woken.length > before);
  const item = itemOf(storage.current, "main-id")!;
  assert.deepEqual(item.followUpReplyMessageIds, ["follow-up"]);
  assert.equal(item.status, "answered", "its first answer stays the task's answer");
  const request = requestBy(storage.current, "main-id")!;
  const byId = new Map(storage.current.messages.map((message: ChatMessage) => [message.id, message]));
  const entry = sessionsTaskEntries(request.message, request.batch, new Map(), { runningSince: new Map(), finishedAt: new Map(), runningReply: new Map() }, byId, () => "Agent")[0]!;
  assert.equal(entry.line, "Started the build; first answer.");
  assert.equal(entry.followUpLine, "Follow-up: Build finished: 3 tests failed.");
});

test("a scheduled task its member created answering a task wakes the requester with every reply its messages wake that member in; another task's message does not", async () => {
  const { service, storage, runs } = scenario({ worker: async (turn) => turn === 1 ? { ok: true, content: "Watching Slack via a scheduled task." } :
    turn === 2 ? { ok: true, content: "Zhenya said: ship it." } : turn === 3 ? { ok: true, content: "Unrelated note." } : { ok: false, content: "", error: "CLI crashed" } });
  await give(service, "Wait for Zhenya's answer in Slack.");
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  const task = requestBy(storage.current, "main-id")!.message;
  const woken = () => runs.filter((run) => run.participant.id === "main-id" && run.prompt.includes("added to its answer"));
  const post = (content: string, linked: boolean) => service.postScriptMessage({ conversationId: storage.current.id, scriptId: "script-1", scriptName: "Slack reply watcher", content,
    participantIds: ["worker-id"], ...(linked ? { followUpOf: { requestMessageId: task.id, participantId: "worker-id" } } : {}) });

  // Its task's message wakes it: what it writes then reaches the requester.
  const first = await post("@worker Zhenya replied.", true);
  await waitFor(() => woken().length === 1);
  const message = storage.current.messages.find((item: ChatMessage) => item.id === first.messageId)!;
  assert.deepEqual(message.metadata?.scriptFollowUpOf, { requestMessageId: task.id, participantId: "worker-id" });
  const result = workerReplies(storage.current).find((reply) => reply.content === "Zhenya said: ship it.")!;
  assert.deepEqual(result.metadata?.requestAnswer, { requestMessageId: task.id, state: "follow-up" });
  assert.deepEqual(itemOf(storage.current, "main-id")!.followUpReplyMessageIds, [result.id]);

  // A task made outside any request wakes it alone.
  await post("@worker a note.", false);
  await waitFor(() => workerReplies(storage.current).some((reply) => reply.content === "Unrelated note." && reply.status === "done"));
  await settle();
  assert.equal(workerReplies(storage.current).find((reply) => reply.content === "Unrelated note.")!.metadata?.requestAnswer, undefined);
  // A turn that failed adds nothing to the answer.
  await post("@worker Zhenya replied again.", true);
  await waitFor(() => workerReplies(storage.current).some((reply) => reply.status === "error"));
  await settle();
  assert.equal(workerReplies(storage.current).find((reply) => reply.status === "error")!.metadata?.requestAnswer, undefined);
  assert.equal(woken().length, 1, "the requester was woken once, by the task's result");
});

test("a member its scheduled task woke that asks someone and waits adds the answer it is resumed with, not its waiting line", async () => {
  const { service, storage, runs } = scenario({ worker: async (turn, _prompt, ask) => {
    if (turn === 1) return { ok: true, content: "Watching Slack via a scheduled task." };
    if (turn === 2) { await ask("main", "Zhenya says ship it: may I?"); return { ok: true, content: "Asked @main; waiting." }; }
    return { ok: true, content: "Shipped after main said blue." };
  } });
  await give(service, "Wait for Zhenya's answer in Slack.");
  await waitFor(() => Boolean(requestBy(storage.current, "main-id")?.batch.autoResumeMessageId));
  const task = requestBy(storage.current, "main-id")!.message;
  await service.postScriptMessage({ conversationId: storage.current.id, scriptId: "script-1", scriptName: "Slack reply watcher", content: "@worker Zhenya replied.",
    participantIds: ["worker-id"], followUpOf: { requestMessageId: task.id, participantId: "worker-id" } });
  const woken = () => runs.filter((run) => run.participant.id === "main-id" && run.prompt.includes("added to its answer"));
  await waitFor(() => woken().length === 1);
  await settle();
  const waiting = workerReplies(storage.current).find((reply) => reply.content === "Asked @main; waiting.")!;
  const shipped = workerReplies(storage.current).find((reply) => reply.content === "Shipped after main said blue.")!;
  assert.equal(waiting.metadata?.requestAnswer, undefined, "its waiting line adds nothing");
  assert.equal(requestBy(storage.current, "worker-id")!.batch.servesRequestId, undefined, "what it asked serves no request: its own end closes nothing");
  assert.deepEqual(shipped.metadata?.requestAnswer, { requestMessageId: task.id, state: "follow-up" }, "the turn its answers resume adds to the task's answer");
  assert.deepEqual(itemOf(storage.current, "main-id")!.followUpReplyMessageIds, [shipped.id]);
  assert.equal(woken().length, 1);
});

const messageOf = (conversation: Conversation, id: string) => conversation.messages.find((message) => message.id === id);

test("what a scheduled task keeps: the request its member works for in the turn that makes it, and the replies its message wakes that member in", () => {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const task = conversation.messages.find((message) => message.id === "task")!;
  const member = task.metadata!.participantRequest!.items[0]!.targetParticipantId;
  // The turn the task started, a turn its CLI started after work of that
  // turn finished, and a turn such a task's message woke all work for it.
  assert.equal(requestWorkedFor(conversation, "task", member), "task");
  const answer = { id: "answer", role: "participant", participantId: member, content: "Watching.", createdAt: "", status: "done",
    metadata: { sourceMessageId: "task", requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage;
  const wake = { id: "wake", role: "script", content: "@member Zhenya replied.", createdAt: "", status: "done",
    metadata: { scriptId: "s", scriptFollowUpOf: { requestMessageId: "task", participantId: member } } } as ChatMessage;
  const goOn = { id: "go-on", role: "system", content: "Going on after its compaction.", createdAt: "", status: "done", metadata: { sourceMessageId: "wake" } } as ChatMessage;
  const plain = { id: "plain", role: "script", content: "@member note", createdAt: "", status: "done", metadata: { scriptId: "s2" } } as ChatMessage;
  conversation.messages.push(answer, wake, goOn, plain);
  assert.equal(requestWorkedFor(conversation, "answer", member), "task");
  assert.equal(requestWorkedFor(conversation, "wake", member), "task");
  // Not another member's reply, nor a task's message that woke someone else, nor a plain one.
  assert.equal(requestWorkedFor(conversation, "answer", "someone-else"), undefined);
  assert.equal(requestWorkedFor(conversation, "wake", "someone-else"), undefined);
  assert.equal(requestWorkedFor(conversation, "plain", member), undefined);
  assert.equal(requestWorkedFor(conversation, undefined, member), undefined);

  const reply = (metadata: ChatMessage["metadata"] = {}, status: ChatMessage["status"] = "done") => ({ id: "r", role: "participant", participantId: member, content: "x", createdAt: "", status, metadata }) as ChatMessage;
  assert.deepEqual(addedAnswerFor(conversation, member, wake, reply()), { requestMessageId: "task", state: "follow-up" });
  assert.deepEqual(addedAnswerFor(conversation, member, goOn, reply()), { requestMessageId: "task", state: "follow-up" }, "the turn it goes on in after its own compaction");
  assert.equal(addedAnswerFor(conversation, member, plain, reply()), undefined);
  // The plain task's message and the linked one reached the member in one turn: its reply adds to the answer too.
  assert.deepEqual(addedAnswerFor(conversation, member, plain, reply({ sourceMessageId: "plain", combinedRequestMessageIds: ["wake"] })), { requestMessageId: "task", state: "follow-up" });
  assert.equal(addedAnswerFor(conversation, "someone-else", wake, reply()), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({}, "error")), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ terminalReason: "user-stopped" })), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ turnContinues: true })), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ selfCompaction: { state: "waiting" } })), undefined, "marked once nobody goes on from it");
  // Background work started in such a turn follows the request up too.
  const wokenReply = { ...reply({ sourceMessageId: "wake", requestAnswer: { requestMessageId: "task", state: "follow-up" } }), id: "woken-reply" } as ChatMessage;
  conversation.messages.push(wokenReply);
  assert.deepEqual(followUpAnswerFor(conversation, wokenReply, reply()), { requestMessageId: "task", state: "follow-up" });
  assert.equal(requestWorkedFor(conversation, "woken-reply", member), "task");
  // While what the member asked in this run will resume it, neither is one:
  // the turn its answers resume is marked, as adding to the answer.
  const asked = { id: "asked", role: "participant", participantId: member, content: "@main ship?", createdAt: "", status: "done",
    metadata: { sourceMessageId: "wake", participantRequest: { id: "asked-batch", requesterParticipantId: member, requesterHandle: "remote", source: "mcp", resumeRequester: true,
      requesterRunId: "run-x", status: "running", depth: 2, requesterDepth: 1, chainRootId: "x", createdAt: "", updatedAt: "", items: [] } } } as unknown as ChatMessage;
  conversation.messages.push(asked);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ runId: "run-x" })), undefined);
  assert.equal(followUpAnswerFor(conversation, wokenReply, reply({ runId: "run-x" })), undefined);
  // A question of another run does not hold this one back.
  assert.deepEqual(addedAnswerFor(conversation, member, wake, reply({ runId: "run-y" })), { requestMessageId: "task", state: "follow-up" });
  assert.deepEqual(followUpAnswerFor(conversation, wokenReply, reply({ runId: "run-y" })), { requestMessageId: "task", state: "follow-up" });
  const resumeLine = { id: "resume-asked", role: "system", content: "Auto-resumed", createdAt: "", status: "done", metadata: { sourceMessageId: "asked" } } as ChatMessage;
  conversation.messages.push(resumeLine);
  assert.equal(servedRequestId(conversation, resumeLine, member), undefined, "what it asked serves no request");
  assert.deepEqual(addedAnswerFor(conversation, member, resumeLine, reply({ runId: "run-z" })), { requestMessageId: "task", state: "follow-up" });
  // The turn it goes on in after its own compaction waits on what it asked
  // before compacting.
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ runId: selfCompactionResumeRunId("run-x") })), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ runId: [1, 2, 3, 4, 5].reduce((run) => selfCompactionResumeRunId(run), "run-x") })), undefined, "after several");
  assert.equal(followUpAnswerFor(conversation, wokenReply, reply({ runId: selfCompactionResumeRunId("run-x") })), undefined);
  assert.equal(addedAnswerFor(conversation, member, wake, reply({ runId: "turn-run-x" })), undefined, "the same run under its server name");
  conversation.messages.splice(conversation.messages.indexOf(asked), 2);
  // Many rounds of asking and being resumed still lead back to the task.
  let from = "wake";
  for (let round = 1; round <= 6; round += 1) {
    conversation.messages.push({ ...asked, id: `asked-${round}`, metadata: { ...asked.metadata, sourceMessageId: from,
      participantRequest: { ...asked.metadata!.participantRequest!, id: `asked-batch-${round}`, requesterRunId: `run-${round}`, autoResumeMessageId: `resume-${round}` } } } as ChatMessage,
    { id: `resume-${round}`, role: "system", content: "Auto-resumed", createdAt: "", status: "done", metadata: { sourceMessageId: `asked-${round}` } } as ChatMessage);
    from = `resume-${round}`;
  }
  assert.deepEqual(addedAnswerFor(conversation, member, messageOf(conversation, "resume-6"), reply({ runId: "run-7" })), { requestMessageId: "task", state: "follow-up" });
  conversation.messages.splice(conversation.messages.length - 12, 12);
  // Its answer to the request is still to come: the answer that comes is.
  const unanswered = { messages: conversation.messages.filter((message) => message.id !== "answer") };
  assert.equal(addedAnswerFor(unanswered, member, wake, reply()), undefined);
});

test("a restart leaves a task waiting on its member's question alone, and the member's later answer from its machine ends it", async () => {
  const conversation = machineMemberChat({ items: "answered", status: "completed" });
  // As the machine wrote them: its reply waits on its own question, which
  // serves the task.
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] }, serverWriter: "machine-device" } as ChatMessage["metadata"];
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task", status: "resuming_requester" };
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = conversation;
  const parts = chatParts(service);
  await parts.store.requireChat(conversation.id);
  await settle();
  assert.equal(itemOf(storage.current, "main-id")!.status, "running", "the restart does not end it");

  const final = { id: "final", role: "participant", participantId: "remote-id", content: "FINAL: blue", createdAt: new Date().toISOString(), status: "done",
    metadata: { sourceMessageId: "resume-line", requestAnswer: { requestMessageId: "task", state: "final" }, serverWriter: "machine-device" } } as ChatMessage;
  const live = await parts.store.requireChat(conversation.id);
  await parts.store.saveChatChange(live, () => { live.messages.push(final); });
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "answered");
  assert.equal(itemOf(storage.current, "main-id")!.replyMessageId, "final");
  await waitFor(() => taskEnded(runs).length + resumesOf(runs, "main-id").length > 0);
});

test("the marks: what a turn answers, interim while its own questions will resume it, final after; settling ends only items this device wrote", () => {
  const conversation = machineMemberChat({ items: "pending_approval", status: "pending_approval", local: true });
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task" };
  const task = conversation.messages.find((message) => message.id === "task")!;
  assert.equal(servedRequestId(conversation, task, "remote-id"), "task");
  const reply = { id: "r1", role: "participant", participantId: "remote-id", content: "asked", createdAt: "", status: "done", metadata: { sourceMessageId: "task" } } as ChatMessage;
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", task, reply), { requestMessageId: "task", state: "interim", waitingOn: ["own"] });
  // Resumed with its question's answers: the line that resumed it leads to the task.
  const resume = { id: "resume", role: "system", content: "Auto-resumed", createdAt: "", status: "done", metadata: { sourceMessageId: "own" } } as ChatMessage;
  conversation.messages.push(resume);
  assert.equal(servedRequestId(conversation, resume, "remote-id"), "task");
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", resume, { ...reply, id: "r2" }), { requestMessageId: "task", state: "final" });
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", resume, { ...reply, id: "r3", status: "error", metadata: { terminalReason: "user-stopped" } }),
    { requestMessageId: "task", state: "ended", reason: "stopped" });

  // Settling: the interim reply holds the item; a final one ends it, but
  // only on the device that wrote the task.
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } } as ChatMessage["metadata"];
  conversation.messages.push({ ...reply, id: "r2", metadata: { requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage);
  const elsewhere = { ...conversation };
  assert.equal(settleWaitingItems(elsewhere, () => false).changed, false, "another device's task is left to it");
  const outcome = settleWaitingItems(conversation, () => true);
  assert.deepEqual(outcome.ended, ["task"]);
  const item = conversation.messages.find((message) => message.id === "task")!.metadata!.participantRequest!.items[0]!;
  assert.equal(item.status, "answered");
  assert.equal(item.replyMessageId, "r2");
  assert.deepEqual(item.earlierReplyMessageIds, ["interim"]);
  // Its question is not closed: the task was answered.
  assert.deepEqual(closeEndedQuestions(conversation, () => true), []);
});

test("the marks of a turn resumed with its tasks of one turn, of a task answered inside its call, and of a follow-up to an answer still to come", () => {
  const conversation = machineMemberChat({ items: "pending_approval", status: "pending_approval", local: true });
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task", delegation: { turnId: "turn-1" } } as ChatParticipantRequestBatch;
  // The member gave two tasks in one turn; both ended and resume it together.
  const ownBatch = own.metadata!.participantRequest!;
  conversation.messages.push({ ...own, id: "own-2", metadata: { ...own.metadata, participantRequest: { ...ownBatch, id: "batch-own-2", status: "resuming_requester",
    items: ownBatch.items.map((item) => ({ ...item, status: "answered" as const, replyMessageId: "answer-2" })) } } } as ChatMessage);
  const resume = { id: "resume", role: "system", content: "Auto-resumed", createdAt: "", status: "done", metadata: { sourceMessageId: "own" } } as ChatMessage;
  conversation.messages.push(resume);
  const reply = { id: "r1", role: "participant", participantId: "remote-id", content: "done", createdAt: "", status: "done", metadata: { sourceMessageId: "resume" } } as ChatMessage;
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", resume, reply), { requestMessageId: "task", state: "final" }, "the other task of that turn is not waited on");

  // A task answered inside its call does not wait: its call returns the reply.
  const task = conversation.messages.find((message) => message.id === "task")!;
  task.metadata!.participantRequest = { ...task.metadata!.participantRequest!, resumeRequester: false };
  conversation.messages.splice(conversation.messages.indexOf(resume));
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", task, reply), { requestMessageId: "task", state: "final" });
  // Its member's later answer (its own question's answers came after the call
  // returned) wakes the requester as a follow-up, once.
  const batch = task.metadata!.participantRequest!;
  task.metadata!.participantRequest = { ...batch, status: "completed", items: batch.items.map((item) => ({ ...item, status: "answered", replyMessageId: "interim" })) };
  conversation.messages.push({ ...reply, id: "later", metadata: { requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage);
  const outcome = settleWaitingItems(conversation, () => true);
  assert.deepEqual(outcome.followUps.map((followUp) => followUp.replyMessageId), ["later"]);
  assert.deepEqual(settleWaitingItems(conversation, () => true).followUps, []);

  // A background command that finishes while the answer is still to come is
  // no follow-up: the answer that comes is.
  const interimAnswer = { ...reply, id: "interim-line", metadata: { requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } } } as ChatMessage;
  const finished = { status: "done", metadata: {} } as ChatMessage;
  const chat = { messages: [interimAnswer] };
  assert.equal(followUpAnswerFor(chat, interimAnswer, finished), undefined);
  // Its member's answer came meanwhile from another member, or ended without
  // one: still none.
  chat.messages.push({ ...reply, id: "other", participantId: "other-id", metadata: { requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage);
  chat.messages.push({ ...reply, id: "ended", metadata: { requestAnswer: { requestMessageId: "task", state: "ended", reason: "stopped" } } } as ChatMessage);
  assert.equal(followUpAnswerFor(chat, interimAnswer, finished), undefined);
  // Once the member answered (it was resumed with its own questions' answers),
  // the work it started in that interim line, finishing now, is a follow-up
  // of the task (Pythia #166: a watch started before asking someone).
  chat.messages.push({ ...reply, id: "answered", metadata: { requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage);
  assert.deepEqual(followUpAnswerFor(chat, interimAnswer, finished), { requestMessageId: "task", state: "follow-up" });
  // A reply that failed, was stopped or goes on is no follow-up either way.
  assert.equal(followUpAnswerFor(chat, interimAnswer, { status: "error", metadata: {} } as ChatMessage), undefined);
  assert.equal(followUpAnswerFor(chat, interimAnswer, { status: "done", metadata: { turnContinues: true } } as ChatMessage), undefined);
  // Without the chat (or the line not in it) only a final origin counts.
  assert.equal(followUpAnswerFor(undefined, interimAnswer, finished), undefined);
  assert.equal(followUpAnswerFor({ messages: [] }, interimAnswer, finished), undefined);
});

test("a member's question for a task that was stopped closes, its card with it; one for an answered task or another task stays", () => {
  const conversation = machineMemberChat({ items: "pending_approval", status: "pending_approval", local: true });
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task" };
  const other = structuredClone(own);
  other.id = "other-own";
  other.metadata!.participantRequest = { ...other.metadata!.participantRequest!, id: "other-batch", servesRequestId: "other-task" };
  conversation.messages.push(other);
  conversation.metadata = { ...conversation.metadata, pendingAppToolApprovals: [
    { id: "card", conversationId: conversation.id, status: "pending", toolName: "app_chat_request_participants", capability: "participants.request", requesterParticipantId: "remote-id",
      requesterHandle: "remote", requesterRoleConfigId: "generic-participant", summary: "@remote asks @main", createdAt: "2026-11-28T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z",
      request: { requests: [{ target: "main", prompt: "?" }], resumeRequester: true, source: "mcp", requestMessageId: "own", batchId: "own-batch" } }
  ] } as Conversation["metadata"];
  assert.deepEqual(closeEndedQuestions(conversation, () => true), [], "its task still runs");
  const task = conversation.messages.find((message) => message.id === "task")!;
  task.metadata!.participantRequest = { ...task.metadata!.participantRequest!, items: task.metadata!.participantRequest!.items.map((item) => ({ ...item, status: "interrupted" as const })) };
  assert.deepEqual(closeEndedQuestions(conversation, () => true), [{ requestMessageId: "own", reason: "stopped" }]);
  const closed = batches(conversation).find((entry) => entry.message.id === "own")!.batch;
  assert.equal(closed.items[0]!.status, "interrupted");
  assert.equal(closed.requesterResumeEnded?.reason, "stopped");
  assert.equal((conversation.metadata.pendingAppToolApprovals as Array<{ status: string }>)[0]!.status, "denied");
  assert.equal(batches(conversation).find((entry) => entry.message.id === "other-own")!.batch.requesterResumeEnded, undefined, "another task's question stays");
});

test("the User's Stop of a member's running turn closes the questions it asked in that turn and stops their targets; it is not resumed with them", async () => {
  let answerSignal: AbortSignal | undefined;
  let asked = false;
  const { service, storage, workerTurns } = scenario({
    worker: async (turn, _prompt, ask, signal) => {
      if (turn > 1) return { ok: true, content: "resumed" };
      await ask("main", "Which color?");
      asked = true;
      return new Promise<Reply>((resolve) => signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }), { once: true }));
    },
    answer: (_prompt, signal) => new Promise<Reply>((resolve) => {
      answerSignal = signal;
      signal?.addEventListener("abort", () => resolve({ ok: false, error: "aborted" }), { once: true });
    })
  });
  await give(service, "Work on it, ask me first.");
  await waitFor(() => asked && Boolean(answerSignal));
  const running = storage.current.messages.find((message: ChatMessage) => message.participantId === "worker-id" && message.status === "pending")!;
  assert.equal(service.cancelRun(running.metadata!.runId!), true);
  await waitFor(() => requestBy(storage.current, "worker-id")?.batch.requesterResumeEnded?.reason === "stopped");
  await waitFor(() => answerSignal!.aborted, 3000);
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted");
  await settle();
  assert.equal(workerTurns(), 1, "not resumed with the answers to a question of a stopped turn");
});

test("a request a member gets goes to its Claude Code as nobody's message; only the User's own go as a person's (claudeWarmUserMessage)", async () => {
  const byUser: unknown[] = [];
  const { service } = scenario({ worker: async () => ({ ok: true, content: "unused" }), others: [member("y-id", "y", { kind: "claude-code", model: "sonnet" })],
    othersRun: async (_participant, runOptions) => { byUser.push(runOptions?.warm?.byUser); return "LEMON"; } });
  assert.equal((await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "y", prompt: "Which fruit?" }] })).ok, true);
  await waitFor(() => byUser.length === 1);
  assert.deepEqual(byUser, [false]);
  await settle();
});
