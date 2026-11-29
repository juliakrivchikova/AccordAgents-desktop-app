import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, Conversation } from "../../shared/types";
import { PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION } from "./chat/constants";
import { mainActor, resumesOf, waitFor } from "./chat/test/mainSessionFixtures";
import { markAnswersNotContinued } from "./chat/compaction/selfCompactionResumes";
import { selfCompactionResumeRunId } from "./chat/compaction/selfCompactionMarks";
import { closeEndedQuestions, followUpsNotWoken, requestAnswerFor, servedRequestId, settleWaitingItems } from "./chat/requests/requestAnswers";
import { mergeStoredChatMessages } from "./chat/store/mergeStoredChat";
import { asksMainThenAnswers, endProcess, itemOf, machineMemberChat, requestBy, scenario, settle } from "./chat/test/ownRequestFixtures";
import { fakeServerLink, fromServer, memberDeviceAnswers } from "./chat/test/permissionFixtures";
import type { HubOp } from "../../shared/hubOps";

// What a member's final result did not cover at first (the User, 2026-11-29):
// a member that compacts its own context in the turn its question's answers
// resume, and is not called again, still answers its task; and a follow-up
// whose wake a quit or a crash cut wakes its requester at the next start.

const COMPACTING_RUN = "remote-run-2";

/** The main session's task to a local member that asked the main session
 *  itself, was resumed with the answer, and asked to compact its own context
 *  in that turn (its reply waits for the compaction). */
function compactingAfterResumeChat(): Conversation {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } };
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task", autoResumeMessageId: "compacting" };
  const at = new Date().toISOString();
  conversation.messages.push(
    { id: "resume-line", role: "system", content: "Auto-resumed @remote after member request.", createdAt: at, status: "done", metadata: { sourceMessageId: "own" } } as ChatMessage,
    { id: "compacting", role: "participant", participantId: "remote-id", content: "Blue it is. Compacting before I go on.", createdAt: at, status: "done",
      metadata: { sourceMessageId: "resume-line", runId: COMPACTING_RUN, selfCompaction: { state: "waiting" } } } as ChatMessage
  );
  return conversation;
}

test("a member resumed with its question's answers that compacts its own context and is not called again answers its task with that reply; the main session is woken", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = compactingAfterResumeChat();
  const parts = chatParts(service);
  // Its compaction runs (asked in this run of the app).
  parts.selfCompactionResumes.openSelfCompactionResume(storage.current.id, "remote-id", COMPACTING_RUN, false);
  await parts.store.requireChat(storage.current.id);
  await settle();
  assert.equal(itemOf(storage.current, "main-id")!.status, "running", "the task waits while it may go on");

  // It said its work is done: nobody calls it again.
  await parts.selfCompactionResumes.endSelfCompaction(storage.current.id, "remote-id", COMPACTING_RUN, "not-continued");
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "answered");
  const item = itemOf(storage.current, "main-id")!;
  assert.equal(item.replyMessageId, "compacting", "its answer is the reply that asked to compact");
  assert.deepEqual(item.earlierReplyMessageIds, ["interim"]);
  assert.deepEqual(storage.current.messages.find((message: ChatMessage) => message.id === "compacting")!.metadata?.requestAnswer, { requestMessageId: "task", state: "final" });
  await waitFor(() => resumesOf(runs, "main-id").some((run) => run.prompt.includes("Blue it is.")));
});

test("a restart that finds a resumed member's compaction cut short ends its task as interrupted, and wakes the main session", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = compactingAfterResumeChat();
  await chatParts(service).store.requireChat(storage.current.id);
  await waitFor(() => itemOf(storage.current, "main-id")?.status === "interrupted");
  const item = itemOf(storage.current, "main-id")!;
  assert.equal(item.error, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION);
  assert.equal(item.replyMessageId, "compacting");
  await waitFor(() => resumesOf(runs, "main-id").length > 0);
});

test("the marks of a reply that compacted: none while it may go on, none once the turn it went on in wrote, ended with the compaction's reason", () => {
  const conversation = compactingAfterResumeChat();
  const compacting = () => conversation.messages.find((message) => message.id === "compacting")!;
  assert.equal(markAnswersNotContinued(conversation, "remote-id", COMPACTING_RUN), false, "still waiting for its compaction");

  // It went on: the turn it went on in answers (its own mark), not this reply.
  const wentOn = structuredClone(conversation);
  wentOn.messages.find((message) => message.id === "compacting")!.metadata!.selfCompaction = { state: "resumed", reason: "failed" };
  wentOn.messages.push({ id: "went-on", role: "participant", participantId: "remote-id", content: "FINAL", createdAt: new Date().toISOString(), status: "done",
    metadata: { sourceMessageId: "compacting", runId: selfCompactionResumeRunId(COMPACTING_RUN) } } as ChatMessage);
  assert.equal(markAnswersNotContinued(wentOn, "remote-id", COMPACTING_RUN), false);

  for (const [reason, status, error] of [["stopped", "interrupted", undefined], ["failed", "failed", "No session to go on in."], ["interrupted", "interrupted", PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION]] as const) {
    const ended = structuredClone(conversation);
    ended.messages.find((message) => message.id === "compacting")!.metadata!.selfCompaction = { state: "ended", reason, ...(reason === "failed" ? { error: "No session to go on in." } : {}) };
    assert.equal(markAnswersNotContinued(ended, "remote-id", COMPACTING_RUN), true, reason);
    assert.deepEqual(ended.messages.find((message) => message.id === "compacting")!.metadata?.requestAnswer, { requestMessageId: "task", state: "ended", reason });
    assert.equal(settleWaitingItems(ended, () => true).ended[0], "task");
    const item = ended.messages.find((message) => message.id === "task")!.metadata!.participantRequest!.items[0]!;
    assert.equal(item.status, status, reason);
    if (error) assert.equal(item.error, error);
  }
  // A reply that errored itself keeps its own words as the task's error.
  const errored = structuredClone(conversation);
  const erroredReply = errored.messages.find((message) => message.id === "compacting")!;
  erroredReply.status = "error";
  erroredReply.content = "Claude Code exited: out of credits.";
  erroredReply.metadata!.selfCompaction = { state: "ended", reason: "not-continued" };
  assert.equal(markAnswersNotContinued(errored, "remote-id", COMPACTING_RUN), true);
  settleWaitingItems(errored, () => true);
  assert.equal(errored.messages.find((message) => message.id === "task")!.metadata!.participantRequest!.items[0]!.error, "Claude Code exited: out of credits.");
  assert.equal(compacting().metadata?.requestAnswer, undefined, "the chat itself is untouched");
});

/** A task answered, then followed up by its member; the follow-up recorded
 *  on the task as the device that wrote it records it. `line`: the line
 *  that woke the main session with it, as a quit or a Stop left it. */
function followedUpChat(line?: { notRun?: true; answered?: true }): Conversation {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  conversation.messages = conversation.messages.filter((message) => message.id !== "own" && message.id !== "main-answer");
  const task = conversation.messages.find((message) => message.id === "task")!;
  const batch = task.metadata!.participantRequest!;
  task.metadata!.participantRequest = { ...batch, status: "completed", autoResumeMessageId: "task-resume",
    items: batch.items.map((item) => ({ ...item, status: "answered" as const, followUpReplyMessageIds: ["follow-up"] })) };
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "final" } };
  const at = new Date().toISOString();
  conversation.messages.push({ id: "follow-up", role: "participant", participantId: "remote-id", content: "Build finished: 3 tests failed.", createdAt: at, status: "done",
    metadata: { sourceMessageId: "interim", requestAnswer: { requestMessageId: "task", state: "follow-up" } } } as ChatMessage);
  if (line) {
    conversation.messages.push({ id: "wake-line", role: "system", content: "@remote added to its answer to your request.", createdAt: at, status: "done",
      metadata: { sourceMessageId: "task", followUpWake: { requestMessageId: "task", replyMessageId: "follow-up", ...(line.notRun ? { notRun: true as const } : {}),
        ...(line.answered ? { ran: true as const } : {}) } } } as ChatMessage);
    if (line.answered) {
      conversation.messages.push({ id: "main-woken", role: "participant", participantId: "main-id", content: "Noted.", createdAt: at, status: "done",
        metadata: { sourceMessageId: "wake-line" } } as ChatMessage);
    }
  }
  return conversation;
}

const followUpWakes = (runs: ReturnType<typeof scenario>["runs"]) => runs.filter((run) => run.participant.id === "main-id" && run.prompt.includes("added to its answer"));

test("a follow-up whose wake a quit cut, before its line or while its turn waited, wakes the main session once at the next start", async () => {
  for (const line of [undefined, {}]) {
    const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
    storage.current = followedUpChat(line);
    const parts = chatParts(service);
    await parts.store.requireChat(storage.current.id);
    await waitFor(() => followUpWakes(runs).length > 0);
    await settle();
    const again = await parts.store.requireChat(storage.current.id);
    await parts.store.saveChatChange(again, () => { again.title = `${again.title} `; });
    await settle();
    assert.equal(followUpWakes(runs).length, 1, line ? "its line's turn runs" : "woken once");
    const lines = storage.current.messages.filter((message: ChatMessage) => message.metadata?.followUpWake?.replyMessageId === "follow-up");
    assert.equal(lines.length, 1, "one line, taken again when it was written");
    assert.ok(storage.current.messages.some((message: ChatMessage) => message.participantId === "main-id" && message.metadata?.sourceMessageId === lines[0]!.id), "the main session answered it");
    assert.equal(lines[0]!.metadata?.followUpWake?.ran, true, "its line says its turn ran");
  }
});

test("a follow-up's wake its line says a Stop ended, or that its requester answered, is not made again", async () => {
  for (const line of [{ notRun: true as const }, { answered: true as const }]) {
    assert.deepEqual(followUpsNotWoken(followedUpChat(line), () => true), [], JSON.stringify(line));
    const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
    storage.current = followedUpChat(line);
    await chatParts(service).store.requireChat(storage.current.id);
    await settle();
    assert.equal(followUpWakes(runs).length, 0, JSON.stringify(line));
  }
  assert.equal(followUpsNotWoken(followedUpChat(), () => false).length, 0, "only the device that wrote the task wakes");
});

test("a follow-up nobody can be woken with here (an archived chat, a requester gone) is kept on its request: no line in the chat, the chat keeps its time, and no later start wakes it", async () => {
  for (const nobody of ["archived", "gone"] as const) {
    const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
    storage.current = followedUpChat();
    if (nobody === "archived") storage.current.metadata.archived = true;
    else storage.current.metadata.participants = (storage.current.metadata.participants as ChatParticipant[]).filter((participant) => participant.id !== "main-id");
    const updatedAt = storage.current.updatedAt;
    const parts = chatParts(service);
    await parts.store.requireChat(storage.current.id);
    await waitFor(() => itemOf(storage.current, "main-id")?.unwokenFollowUpIds?.includes("follow-up") === true);
    await settle();
    assert.equal(followUpWakes(runs).length, 0, nobody);
    assert.equal(storage.current.messages.some((message: ChatMessage) => message.metadata?.followUpWake), false, `${nobody}: no line in the chat`);
    assert.equal(storage.current.updatedAt, updatedAt, `${nobody}: the chat keeps its time`);
    assert.deepEqual(followUpsNotWoken({ ...storage.current, metadata: { ...storage.current.metadata, archived: false } }, () => true), [], `${nobody}: nothing left to wake later`);
  }
});

test("a follow-up whose requester runs on another device wakes it there through the server, as any turn of it is asked; its line says it ran once that device answered", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = followedUpChat();
  // The main session moved to a cloud machine after it gave the task here:
  // this computer wrote the task (the server says so) and settles it.
  storage.current.metadata.participants = (storage.current.metadata.participants as ChatParticipant[])
    .map((participant) => participant.id === "main-id" ? { ...participant, homeMachineId: "machine-1" } : participant);
  const task = storage.current.messages.find((message: ChatMessage) => message.id === "task")!;
  task.metadata = { ...task.metadata, serverWriter: "desktop-device" };
  const link = fakeServerLink("desktop-device");
  service.setServerLink(link);
  const parts = chatParts(service);
  await parts.store.requireChat(storage.current.id);
  const asked = () => link.ops.filter((op): op is Extract<HubOp, { kind: "turn.request" }> => op.kind === "turn.request" && op.participantId === "main-id");
  await waitFor(() => asked().length === 1, 3000);
  const line = storage.current.messages.find((message: ChatMessage) => message.metadata?.followUpWake?.replyMessageId === "follow-up");
  assert.ok(line, "its line, the turn's trigger");
  assert.equal(asked()[0]!.messageId, line!.id, "the main session's own device is asked for that turn");
  assert.equal(itemOf(storage.current, "main-id")?.unwokenFollowUpIds, undefined, "not given up as nobody to wake");
  assert.equal(followUpWakes(runs).length, 0, "never run on this computer");
  const main = (storage.current.metadata.participants as ChatParticipant[]).find((participant) => participant.id === "main-id")!;
  await memberDeviceAnswers(service, asked()[0]!, { participant: main, content: "Noted: 3 tests failed.", deviceId: "machine-1-device" });
  await waitFor(() => storage.current.messages.find((message: ChatMessage) => message.id === line!.id)?.metadata?.followUpWake?.ran === true, 3000);
  await settle();
  assert.equal(asked().length, 1, "asked once");
  assert.deepEqual(followUpsNotWoken(storage.current, () => true), [], "nothing left to wake at a later start");
});

test("a task's first answer resumes a requester that moved to another device there, through the server (the device that wrote the task resumes it)", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = followedUpChat();
  storage.current.messages = storage.current.messages.filter((message: ChatMessage) => message.id !== "follow-up");
  const task = storage.current.messages.find((message: ChatMessage) => message.id === "task")!;
  const batch = task.metadata!.participantRequest!;
  const { autoResumeMessageId: _resumed, ...waiting } = batch;
  task.metadata = { ...task.metadata, serverWriter: "desktop-device", participantRequest: { ...waiting, status: "answered",
    items: batch.items.map(({ followUpReplyMessageIds: _followUps, ...item }) => ({ ...item, status: "answered" as const, replyMessageId: "interim" })) } };
  storage.current.metadata.participants = (storage.current.metadata.participants as ChatParticipant[])
    .map((participant) => participant.id === "main-id" ? { ...participant, homeMachineId: "machine-1" } : participant);
  const link = fakeServerLink("desktop-device");
  service.setServerLink(link);
  const parts = chatParts(service);
  await parts.store.requireChat(storage.current.id);
  await parts.requesterResumes.autoResumeParticipantRequest(storage.current.id, "task");
  const asked = () => link.ops.filter((op): op is Extract<HubOp, { kind: "turn.request" }> => op.kind === "turn.request" && op.participantId === "main-id");
  await waitFor(() => asked().length === 1, 3000);
  const trigger = storage.current.messages.find((message: ChatMessage) => message.id === asked()[0]!.messageId);
  assert.match(trigger?.content ?? "", /^Auto-resumed @main after member request\./, "asked of its device with its answers");
  assert.equal(runs.some((run) => run.participant.id === "main-id"), false, "never run on this computer");
  const main = (storage.current.metadata.participants as ChatParticipant[]).find((participant) => participant.id === "main-id")!;
  const reply = await memberDeviceAnswers(service, asked()[0]!, { participant: main, content: "Thanks, noted.", deviceId: "machine-1-device" });
  await waitFor(() => storage.current.messages.find((message: ChatMessage) => message.id === "task")?.metadata?.participantRequest?.status === "completed", 3000);
  assert.equal(storage.current.messages.find((message: ChatMessage) => message.id === "task")?.metadata?.participantRequest?.autoResumeMessageId, reply.id);
  await settle();
  assert.equal(asked().length, 1, "resumed once");
});

test("the main session on the computer is woken here by a follow-up its cloud member's machine writes after it answered (@main's scenario)", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = followedUpChat();
  storage.current.messages = storage.current.messages.filter((message: ChatMessage) => message.id !== "follow-up");
  storage.current.metadata.participants = (storage.current.metadata.participants as ChatParticipant[])
    .map((participant) => participant.id === "remote-id" ? { ...participant, homeMachineId: "machine-1" } : participant);
  const task = storage.current.messages.find((message: ChatMessage) => message.id === "task")!;
  const batch = task.metadata!.participantRequest!;
  task.metadata = { ...task.metadata, serverWriter: "desktop-device", participantRequest: { ...batch,
    items: batch.items.map(({ followUpReplyMessageIds: _followUps, ...item }) => item) } };
  const interim = storage.current.messages.find((message: ChatMessage) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, serverWriter: "machine-1-device" };
  const link = fakeServerLink("desktop-device");
  service.setServerLink(link);
  const parts = chatParts(service);
  await parts.store.requireChat(storage.current.id);
  await settle();
  assert.equal(followUpWakes(runs).length, 0, "nothing to wake yet");
  // The member's background command finished on its machine: its CLI wrote
  // on its own, and the server brings that here.
  await service.applyServerEntries([fromServer(storage.current.id, "machine-1-device", { kind: "message.create", message: {
    id: "follow-up", role: "participant", participantId: "remote-id", content: "Build finished: 3 tests failed.", createdAt: new Date().toISOString(), status: "done",
    metadata: { sourceMessageId: "interim", runId: "remote-self-run", serverWriter: "machine-1-device", serverSeq: 30_001, requestAnswer: { requestMessageId: "task", state: "follow-up" } } } as ChatMessage }) ]);
  await waitFor(() => followUpWakes(runs).length === 1, 3000);
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.metadata?.followUpWake?.replyMessageId === "follow-up" && message.metadata.followUpWake.ran === true), 3000);
  await settle();
  assert.equal(followUpWakes(runs).length, 1, "woken once, here");
  assert.equal(link.ops.some((op) => op.kind === "turn.request" && op.participantId === "main-id"), false, "the main session runs here, not asked elsewhere");
});

test("a follow-up's wake cut by a quit after its turn began, or by a crash that left its reply half written, is woken again at the next start", async () => {
  let quitNow!: () => void;
  const quit = new Promise<void>((resolve) => { quitNow = resolve; });
  const first = scenario({
    worker: asksMainThenAnswers,
    answer: async (prompt) => {
      if (!prompt.includes("added to its answer")) return { ok: true, content: "blue" };
      await quit;
      return { ok: false, error: "Claude Code process exited with code 143" };
    }
  });
  first.storage.current = followedUpChat();
  await chatParts(first.service).store.requireChat(first.storage.current.id);
  await waitFor(() => first.storage.current.messages.some((message: ChatMessage) => message.participantId === "main-id" && message.status === "pending" &&
    first.storage.current.messages.find((line: ChatMessage) => line.id === message.metadata?.sourceMessageId)?.metadata?.followUpWake));
  first.service.beginQuit();
  quitNow();
  await waitFor(() => first.storage.current.messages.some((message: ChatMessage) => message.participantId === "main-id" && message.status === "error" &&
    message.metadata?.terminalReason === "user-stopped"));
  await settle();
  endProcess(first.service);
  const cut = structuredClone(first.storage.current);
  assert.deepEqual(followUpsNotWoken(cut, () => true).map((followUp) => followUp.replyMessageId), ["follow-up"], "the stopped reply the quit left is no end of it");

  // A crash: the reply it was writing saved half written.
  const crashed = followedUpChat({});
  crashed.messages.push({ id: "half", role: "participant", participantId: "main-id", content: "Looking at the fail", createdAt: new Date().toISOString(), status: "pending",
    metadata: { sourceMessageId: "wake-line", runId: "crashed-run" } } as ChatMessage);
  assert.equal(followUpsNotWoken(crashed, () => true).length, 1, "a half-written reply is no end of it");

  const next = scenario({ worker: asksMainThenAnswers });
  next.storage.current = cut;
  await chatParts(next.service).store.requireChat(next.storage.current.id);
  await waitFor(() => followUpWakes(next.runs).length > 0);
  await settle();
  assert.equal(followUpWakes(next.runs).length, 1, "woken again, once");
  const line = next.storage.current.messages.find((message: ChatMessage) => message.metadata?.followUpWake?.replyMessageId === "follow-up")!;
  assert.equal(line.metadata?.followUpWake?.ran, true);
});

test("a woken turn that could not start fails visibly and comes again at the next start; one a Stop ended before it began does not; one whose replies could not be written is not run again", async () => {
  for (const how of ["no CLI", "stopped first", "not written"] as const) {
    const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
    storage.current = followedUpChat();
    const parts = chatParts(service);
    const errors: string[] = [];
    const deps = (service.requestSettling as unknown as { deps: { onReviewProgress?: (event: { phase: string; message: string }) => void } }).deps;
    const progress = deps.onReviewProgress;
    deps.onReviewProgress = (event) => { if (event.phase === "error") errors.push(event.message); progress?.(event); };
    const turns = parts.turnQueue as unknown as { runParticipantTurnSerialized: (...args: unknown[]) => Promise<ChatMessage[]> };
    const run = turns.runParticipantTurnSerialized.bind(turns);
    turns.runParticipantTurnSerialized = async (...args: unknown[]) => {
      const [, participant, , runId] = args as [Conversation, { id: string }, ChatMessage, string];
      if (participant.id !== "main-id") return run(...args);
      if (how === "no CLI") throw new Error("spawn claude ENOENT");
      if (how === "stopped first") {
        service.cancelRun(runId);
        throw new Error("Chat run cancelled.");
      }
      return run(...args);
    };
    if (how === "not written") {
      const replies = parts.pendingReplies as unknown as { appendParticipantTurnMessages: (...args: unknown[]) => Promise<unknown> };
      const append = replies.appendParticipantTurnMessages.bind(replies);
      replies.appendParticipantTurnMessages = async (...args: unknown[]) => {
        if ((args[1] as { id: string }).id === "main-id") throw new Error("disk I/O error");
        return append(...args);
      };
    }
    await parts.store.requireChat(storage.current.id);
    const lineOf = () => storage.current.messages.find((message: ChatMessage) => message.metadata?.followUpWake?.replyMessageId === "follow-up");
    await waitFor(() => Boolean(lineOf()));
    await settle();
    await settle();
    const wake = lineOf()!.metadata!.followUpWake!;
    if (how === "no CLI") {
      assert.equal(wake.notRun, undefined, "not given up");
      assert.deepEqual(errors, ["spawn claude ENOENT"], "the run's failure is shown");
      assert.equal(followUpsNotWoken(storage.current, () => true).length, 1, "the next start wakes it again");
    } else if (how === "stopped first") {
      assert.equal(wake.notRun, true);
      assert.deepEqual(errors, [], "a Stop is no failure");
      assert.deepEqual(followUpsNotWoken(storage.current, () => true), []);
    } else {
      assert.equal(followUpWakes(runs).length, 1, "its turn ran");
      assert.equal(wake.ran, true, "its line says so although its replies were lost");
      assert.deepEqual(followUpsNotWoken(storage.current, () => true), [], "not run again");
    }
    endProcess(service);
  }
});

test("an older copy of a message does not take back its answer mark or a wake that did not run", () => {
  const stored = followedUpChat({ notRun: true }).messages;
  const older = structuredClone(stored);
  const olderLine = older.find((message) => message.id === "wake-line")!;
  olderLine.metadata = { ...olderLine.metadata, followUpWake: { requestMessageId: "task", replyMessageId: "follow-up" } };
  const olderInterim = older.find((message) => message.id === "interim")!;
  const { requestAnswer: _mark, ...withoutMark } = olderInterim.metadata!;
  olderInterim.metadata = withoutMark;
  const merged = mergeStoredChatMessages(stored, older);
  assert.equal(merged.find((message) => message.id === "wake-line")!.metadata?.followUpWake?.notRun, true);
  assert.deepEqual(merged.find((message) => message.id === "interim")!.metadata?.requestAnswer, { requestMessageId: "task", state: "final" });
});

// What the releaser's review of the member's final result found (2026-11-29):
// a follow-up climbed every requester above, a request record without
// resumeRequester did not wait, and a request of the turn the answers
// resumed counted as answered while still open.

/** The main session's task, answered by a local member after the main
 *  session answered the member's own request; then the main session's own
 *  background work followed up on that request (its device records it). */
function followUpToOwnRequestChat(): Conversation {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const at = new Date().toISOString();
  const task = conversation.messages.find((message) => message.id === "task")!;
  const taskBatch = task.metadata!.participantRequest!;
  task.metadata!.participantRequest = { ...taskBatch, status: "completed", autoResumeMessageId: "task-resume",
    items: taskBatch.items.map((item) => ({ ...item, status: "answered" as const, replyMessageId: "remote-final", earlierReplyMessageIds: ["interim"] })) };
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } };
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task", autoResumeMessageId: "own-resume" };
  const answer = conversation.messages.find((message) => message.id === "main-answer")!;
  answer.metadata = { ...answer.metadata, requestAnswer: { requestMessageId: "own", state: "final" } };
  conversation.messages.push(
    { id: "own-resume", role: "system", content: "Auto-resumed @remote after member request.", createdAt: at, status: "done", metadata: { sourceMessageId: "own" } } as ChatMessage,
    { id: "remote-final", role: "participant", participantId: "remote-id", content: "FINAL: blue", createdAt: at, status: "done",
      metadata: { sourceMessageId: "own-resume", runId: "remote-run-2", requestAnswer: { requestMessageId: "task", state: "final" } } } as ChatMessage,
    { id: "main-follow-up", role: "participant", participantId: "main-id", content: "Checked again: navy is closer.", createdAt: at, status: "done",
      metadata: { sourceMessageId: "main-answer", requestAnswer: { requestMessageId: "own", state: "follow-up" } } } as ChatMessage
  );
  return conversation;
}

test("a member woken by a follow-up to its own request answers nothing with that turn: its task's requester (and every one above) is not woken again", async () => {
  const { service, storage, runs } = scenario({ worker: async () => ({ ok: true, content: "FINAL: navy, after the follow-up." }) });
  storage.current = followUpToOwnRequestChat();
  await chatParts(service).store.requireChat(storage.current.id);
  let woken: ChatMessage | undefined;
  await waitFor(() => Boolean(woken = storage.current.messages.find((message: ChatMessage) => message.participantId === "remote-id" && message.status === "done" &&
    storage.current.messages.find((line: ChatMessage) => line.id === message.metadata?.sourceMessageId)?.metadata?.followUpWake)));
  await settle();
  assert.equal(woken!.metadata?.requestAnswer, undefined, "the woken turn's reply is no answer to the task");
  assert.equal(itemOf(storage.current, "main-id")!.followUpReplyMessageIds, undefined, "nothing recorded on the main session's task");
  assert.equal(followUpWakes(runs).length, 0, "the main session is not woken");

  // A request it makes in that turn serves nothing either.
  const line = storage.current.messages.find((message: ChatMessage) => message.id === woken!.metadata?.sourceMessageId)!;
  assert.equal(servedRequestId(storage.current, line, "remote-id"), undefined);
  assert.equal(requestAnswerFor(storage.current, "remote-id", line, woken!), undefined);
});

test("a task whose record has no resumeRequester waits on the member's own open request, as every other reader takes it", () => {
  const conversation = machineMemberChat({ items: "pending_approval", status: "pending_approval", local: true });
  const task = conversation.messages.find((message) => message.id === "task")!;
  const { resumeRequester: _field, ...batch } = task.metadata!.participantRequest!;
  task.metadata!.participantRequest = batch as ChatParticipantRequestBatch;
  const own = conversation.messages.find((message) => message.id === "own")!;
  own.metadata!.participantRequest = { ...own.metadata!.participantRequest!, servesRequestId: "task" };
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", task, interim), { requestMessageId: "task", state: "interim", waitingOn: ["own"] });
  task.metadata!.participantRequest = { ...batch, resumeRequester: false } as ChatParticipantRequestBatch;
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", task, interim), { requestMessageId: "task", state: "final" }, "answered inside its call: final");
});

test("a member resumed with the answers to one request of its turn still waits on another of that turn that is open", () => {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const own = conversation.messages.find((message) => message.id === "own")!;
  const first = { ...own.metadata!.participantRequest!, servesRequestId: "task", autoResumeMessageId: "resume-line", delegation: { start: "clean" as const, turnId: "remote-turn-1" } };
  own.metadata!.participantRequest = first;
  const at = new Date().toISOString();
  const second = { ...first, id: "own-2-batch", status: "running" as const, autoResumeMessageId: undefined,
    items: first.items.map((item) => ({ ...item, status: "running" as const, replyMessageId: undefined })) };
  conversation.messages.push(
    { id: "own-2", role: "participant", participantId: "remote-id", content: "@main And which shade?", createdAt: at, status: "done",
      metadata: { sourceMessageId: "task", participantRequest: second } } as ChatMessage,
    { id: "resume-line", role: "system", content: "Auto-resumed @remote after member request.", createdAt: at, status: "done", metadata: { sourceMessageId: "own" } } as ChatMessage
  );
  const line = conversation.messages.find((message) => message.id === "resume-line")!;
  const reply = { id: "after-first", role: "participant", participantId: "remote-id", content: "Blue; the shade is still to come.", createdAt: at, status: "done",
    metadata: { sourceMessageId: "resume-line" } } as ChatMessage;
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", line, reply), { requestMessageId: "task", state: "interim", waitingOn: ["own-2"] });

  // Ended with the first (they resumed it together): no longer waited on.
  const ended = conversation.messages.find((message) => message.id === "own-2")!;
  ended.metadata!.participantRequest = { ...second, status: "completed", items: second.items.map((item) => ({ ...item, status: "answered" as const, replyMessageId: "main-answer" })) };
  assert.deepEqual(requestAnswerFor(conversation, "remote-id", line, reply), { requestMessageId: "task", state: "final" });
});

test("Stop all stops every waiting task it can and names those it could not: a task given on another device with no server to reach it", async () => {
  const { service, storage } = scenario({ worker: asksMainThenAnswers });
  // The main session's task waits on the machine member's own request, whose
  // item (the main session's answer) waits on the main session's own request.
  const conversation = machineMemberChat({ items: "pending_approval", status: "running" });
  const at = new Date().toISOString();
  const interim = conversation.messages.find((message) => message.id === "interim")!;
  interim.metadata = { ...interim.metadata, requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] } };
  const own = conversation.messages.find((message) => message.id === "own")!;
  const ownBatch = own.metadata!.participantRequest!;
  own.metadata!.participantRequest = { ...ownBatch, servesRequestId: "task", items: ownBatch.items.map((item) => ({ ...item, status: "running" as const, replyMessageId: "main-interim" })) };
  conversation.messages.push({ id: "main-interim", role: "participant", participantId: "main-id", content: "I asked someone myself.", createdAt: at, status: "done",
    metadata: { sourceMessageId: "own", requestAnswer: { requestMessageId: "own", state: "interim", waitingOn: ["elsewhere"] } } } as ChatMessage);
  storage.current = conversation;
  await chatParts(service).store.requireChat(storage.current.id);

  await assert.rejects(service.requestSettling.stopWaitingTasks({ conversationId: storage.current.id }),
    /^Error: 1 of 2 waiting tasks could not be stopped: This task was given on another device, and the server cannot be reached to stop it\.$/);
  assert.equal(itemOf(storage.current, "main-id")!.status, "interrupted", "the one given here is stopped all the same");
  assert.equal(itemOf(storage.current, "remote-id")!.status, "running", "the other waits for its device");
});

test("a turn the User's quit cut while a member went on with its own question's answers ends its task as interrupted, not as stopped by her", async () => {
  let quitNow!: () => void;
  const quit = new Promise<void>((resolve) => { quitNow = resolve; });
  const { service, storage } = scenario({
    worker: async (turn, prompt, ask) => {
      if (turn === 1) return asksMainThenAnswers(turn, prompt, ask);
      await quit;
      return { ok: false, error: "Claude Code process exited with code 143" };
    }
  });
  await service.requestParticipantsFromTool(mainActor(undefined, { turnSegmentId: "turn-main", runId: "run-main" }), { requests: [{ target: "worker", prompt: "Pick a color: ask me first." }] });
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.participantId === "worker-id" && message.status === "pending" &&
    storage.current.messages.find((line: ChatMessage) => line.id === message.metadata?.sourceMessageId)?.content.startsWith("Auto-resumed")));
  service.beginQuit();
  quitNow();
  let cut: ChatMessage | undefined;
  await waitFor(() => Boolean(cut = storage.current.messages.find((message: ChatMessage) => message.participantId === "worker-id" && message.metadata?.requestAnswer?.state === "ended")));
  const task = requestBy(storage.current, "main-id")!.message.id;
  assert.deepEqual(cut!.metadata?.requestAnswer, { requestMessageId: task, state: "ended", reason: "interrupted" });
  const next = structuredClone(storage.current);
  settleWaitingItems(next, () => true);
  assert.equal(itemOf(next, "main-id")!.error, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION);
  endProcess(service);
});

test("archiving closes a member's own requests without rewriting how an ended one stands", () => {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const own = conversation.messages.find((message) => message.id === "own")!;
  // Still open (the main session still at it): archiving closes only those.
  const asked = own.metadata!.participantRequest!;
  own.metadata!.participantRequest = { ...asked, status: "failed", items: asked.items.map((entry) => ({ ...entry, status: "running" as const })) };
  conversation.metadata.archived = true;
  assert.ok(closeEndedQuestions(conversation, () => true).some((closed) => closed.requestMessageId === "own"));
  const closed = conversation.messages.find((message) => message.id === "own")!.metadata!.participantRequest!;
  assert.equal(closed.status, "failed", "its resume's failure stays");
  assert.equal(closed.requesterResumeEnded?.reason, "archived");
});

test("settling a long chat after a save reads its messages once, not once per answered request", () => {
  const conversation = machineMemberChat({ items: "answered", status: "completed", local: true });
  const at = new Date().toISOString();
  for (let index = 0; index < 2_000; index += 1) {
    conversation.messages.push(
      { id: `request-${index}`, role: "participant", participantId: "main-id", content: "@remote go", createdAt: at, status: "done",
        metadata: { participantRequest: { id: `batch-${index}`, requesterParticipantId: "main-id", requesterHandle: "main", source: "mcp", resumeRequester: true, status: "completed",
          autoResumeMessageId: `resumed-${index}`, depth: 1, requesterDepth: 0, createdAt: at, updatedAt: at,
          items: [{ targetParticipantId: "remote-id", targetHandle: "remote", prompt: "…", status: "answered", replyMessageId: `answer-${index}`, createdAt: at, updatedAt: at }] } } } as ChatMessage,
      { id: `answer-${index}`, role: "participant", participantId: "remote-id", content: "done", createdAt: at, status: "done",
        metadata: { sourceMessageId: `request-${index}`, requestAnswer: { requestMessageId: `request-${index}`, state: "final" } } } as ChatMessage
    );
    for (let filler = 0; filler < 3; filler += 1) conversation.messages.push({ id: `filler-${index}-${filler}`, role: "user", content: "…", createdAt: at, status: "done" } as ChatMessage);
  }
  let reads = 0;
  const messages = conversation.messages;
  const counting = new Proxy(messages, { get(target, key, receiver) {
    if (key === "findIndex" || key === "indexOf" || key === "find") reads += 1;
    return Reflect.get(target, key, receiver);
  } });
  assert.equal(settleWaitingItems({ ...conversation, messages: counting }, () => true).changed, false);
  assert.ok(reads < 50, `searched the messages ${reads} times`);
});

test("a compaction's last mark is let go once the chat holds it on every reply that asked, not while one still lacks it", () => {
  const { service } = scenario({ worker: asksMainThenAnswers });
  const resumes = chatParts(service).selfCompactionResumes;
  const conversation = compactingAfterResumeChat();
  const compacting = () => conversation.messages.find((message) => message.id === "compacting")!;
  const { selfCompaction: _waiting, ...bare } = compacting().metadata!;
  compacting().metadata = bare;
  (resumes as unknown as { noteSelfCompactionMark: (...args: unknown[]) => void }).noteSelfCompactionMark(conversation.id, "remote-id", COMPACTING_RUN, { state: "ended", reason: "failed" });
  resumes.withSelfCompactionMarks(conversation);
  assert.ok(resumes.selfCompactionMarks.has(conversation.id), "kept while its reply has no mark yet");
  compacting().metadata = { ...bare, selfCompaction: { state: "waiting" } };
  assert.equal(resumes.withSelfCompactionMarks(conversation), true);
  assert.equal(compacting().metadata?.selfCompaction?.state, "ended");
  assert.ok(resumes.selfCompactionMarks.has(conversation.id), "kept by the save that wrote it");
  assert.equal(resumes.withSelfCompactionMarks(conversation), false);
  assert.equal(resumes.selfCompactionMarks.has(conversation.id), false, "let go once the chat holds it");
});
