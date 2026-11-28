import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import type { ChatMessage, Conversation } from "../../shared/types";
import { PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION } from "./chat/constants";
import { resumesOf, waitFor } from "./chat/test/mainSessionFixtures";
import { markAnswersNotContinued } from "./chat/compaction/selfCompactionResumes";
import { selfCompactionResumeRunId } from "./chat/compaction/selfCompactionMarks";
import { followUpsNotWoken, settleWaitingItems } from "./chat/requests/requestAnswers";
import { mergeStoredChatMessages } from "./chat/store/mergeStoredChat";
import { asksMainThenAnswers, itemOf, machineMemberChat, scenario, settle } from "./chat/test/ownRequestFixtures";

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
      metadata: { sourceMessageId: "task", followUpWake: { requestMessageId: "task", replyMessageId: "follow-up", ...(line.notRun ? { notRun: true as const } : {}) } } } as ChatMessage);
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

test("a follow-up found in an archived chat wakes nobody, and its line says so: taken back out of the archive, it still wakes nobody", async () => {
  const { service, storage, runs } = scenario({ worker: asksMainThenAnswers });
  storage.current = followedUpChat();
  storage.current.metadata.archived = true;
  const parts = chatParts(service);
  await parts.store.requireChat(storage.current.id);
  await waitFor(() => storage.current.messages.some((message: ChatMessage) => message.metadata?.followUpWake?.notRun === true));
  assert.equal(followUpWakes(runs).length, 0);
  assert.deepEqual(followUpsNotWoken({ ...storage.current, metadata: { ...storage.current.metadata, archived: false } }, () => true), [], "nothing left to wake after an unarchive");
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
