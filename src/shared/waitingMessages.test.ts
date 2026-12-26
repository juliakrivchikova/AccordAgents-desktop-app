import assert from "node:assert/strict";
import test from "node:test";
import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import { hasReplyBeingWritten, isTakenBackReply, isWaitingReply, PARTICIPANT_REQUEST_WITHDRAWN, requestsLeftQueue, runningReplyOf, waitingMessages, waitingMessagesOfAll, waitingRequests } from "./waitingMessages";
import type { ChatMessage } from "./types";

const message = (id: string, role: ChatMessage["role"], extra: Record<string, unknown> = {}): ChatMessage =>
  ({ id, role, content: "", createdAt: "2026-11-25T10:00:00.000Z", status: "done", ...extra }) as ChatMessage;
const reply = (id: string, participantId: string, source: string, metadata: Record<string, unknown> = {}, status = "pending"): ChatMessage =>
  message(id, "participant", { participantId, status, metadata: { runId: `run-${id}`, sourceMessageId: source, ...metadata } });

test("a message its member has not taken is known with the run it waits as and the one it waits behind", () => {
  const messages = [
    message("u1", "user"), reply("a1", "main", "u1"),
    message("u2", "user"), reply("a2", "main", "u2", { turnQueued: true }),
    message("u3", "user"), reply("a3", "main", "u3", { queuedBehind: { handle: "main" } })
  ];
  const waiting = waitingMessages(messages, "main");
  assert.deepEqual([...waiting.keys()], ["u2", "u3"]);
  assert.deepEqual(waiting.get("u2"), { participantId: "main", runId: "run-a2", behind: { runId: "run-a1", messageId: "u1" } });
  assert.deepEqual(waiting.get("u3")?.behind, { runId: "run-a1", messageId: "u1" }, "what was sent first still runs first");
  assert.equal(runningReplyOf(messages, "main")?.id, "a1");
});

test("another member's reply is not what a message waits behind, and one waiting for no reply names none", () => {
  const waiting = waitingMessages([message("u1", "user"), reply("a1", "drew", "u1"), message("u2", "user"), reply("a2", "main", "u2", { turnQueued: true })], "main");
  assert.deepEqual(waiting.get("u2"), { participantId: "main", runId: "run-a2" });
});

test("a reply that runs, has ended or has no run waits for nothing", () => {
  assert.equal(isWaitingReply(reply("a", "main", "u")), false);
  assert.equal(isWaitingReply(reply("a", "main", "u", { turnQueued: true }, "done")), false);
  assert.equal(waitingMessages([message("u", "user"), reply("a", "main", "u", { turnQueued: true, runId: undefined })], "main").size, 0);
});

test("a message to two members waits in each one's session on its own, a scheduled task's post waits too, what a member asked does not", () => {
  const messages = [
    message("u1", "user"), reply("a1", "main", "u1"), reply("b1", "drew", "u1"),
    message("u2", "user"), reply("a2", "main", "u2", { turnQueued: true }), reply("b2", "drew", "u2", { turnQueued: true }),
    message("s1", "script"), reply("a3", "main", "s1", { turnQueued: true }),
    reply("q1", "drew", "u1", {}, "done"), reply("a4", "main", "q1", { turnQueued: true })
  ];
  const behind = { runId: "run-a1", messageId: "u1" };
  assert.deepEqual([...waitingMessages(messages, "main")], [
    ["u2", { participantId: "main", runId: "run-a2", behind }], ["s1", { participantId: "main", runId: "run-a3", behind }]
  ]);
  assert.deepEqual([...waitingMessages(messages, "drew")], [["u2", { participantId: "drew", runId: "run-b2", behind: { runId: "run-b1", messageId: "u1" } }]]);
});

test("a request waits in the asked member's session, and leaves it taken back there or withdrawn by its requester", () => {
  const request = (id: string, error?: string, waitsAsRunId?: string, status = "running") => message(id, "participant", { participantId: "main", metadata: { participantRequest: { requesterParticipantId: "main", items: [
    { targetParticipantId: "drew", error, waitsAsRunId, status }, { targetParticipantId: "gera", status }
  ] } } });
  const messages = [message("u1", "user"), reply("a1", "drew", "u1"), request("r1"), reply("a2", "drew", "r1", { turnQueued: true }), reply("b2", "gera", "r1"), reply("c1", "main", "r1", { turnQueued: true })];
  assert.deepEqual([...waitingRequests(messages, "drew")], [["r1", { participantId: "drew", runId: "run-a2", behind: { runId: "run-a1", messageId: "u1" } }]]);
  assert.deepEqual([waitingRequests(messages, "gera").size, waitingRequests(messages, "main").size, waitingMessages(messages, "drew").size], [0, 0, 0], "one taken; its own request; not hers");
  const asked = [message("u1", "user"), reply("a1", "drew", "u1"), request("r3", undefined, "local-3"), request("r4", undefined, "local-4", "interrupted"), request("r5", undefined, "local-5"), reply("a5", "drew", "r5")];
  assert.deepEqual([...waitingRequests(asked, "drew")], [["r3", { participantId: "drew", runId: "local-3", behind: { runId: "run-a1", messageId: "u1" } }]], "on the device that asked, until it ends or has a reply");
  const mark = (hiddenFromTimeline?: boolean) => message("t", "system", { metadata: { takenBack: { participantId: "drew", messageId: "r1" }, hiddenFromTimeline } });
  assert.deepEqual([...requestsLeftQueue([request("r1"), mark(true), request("r2", PARTICIPANT_REQUEST_WITHDRAWN), request("r3", "Failed.")], "drew")], ["r1", "r2"]);
  assert.equal(requestsLeftQueue([request("r1"), mark(true), request("r2", PARTICIPANT_REQUEST_WITHDRAWN)], "gera").size, 0);
  assert.equal(requestsLeftQueue([request("r1"), mark()], "drew").size, 0, "stopped, not taken back");
});

test("a reply that only waits is not being written: the status line of the compaction it waits behind stays", () => {
  const waitingBehindCompaction = [message("u1", "user"), reply("a1", "main", "u1", { queuedBehind: { handle: "main" } })];
  assert.equal(hasReplyBeingWritten(waitingBehindCompaction), false);
  assert.equal(hasReplyBeingWritten([...waitingBehindCompaction, message("u2", "user"), reply("a2", "main", "u2")]), true);
});

test("a reply whose message was taken back is on no timeline; one that was stopped, before it began or while it ran, is", () => {
  const takenBack = reply("a1", "main", "u1", { takenBack: { participantId: "main", messageId: "u1" }, hiddenFromTimeline: true, terminalReason: "user-stopped" }, "error");
  assert.equal(isTakenBackReply(takenBack), true);
  assert.equal(isChatMessageHiddenFromTimeline({ ...takenBack, content: "@main stopped by user." }), true);
  // Stopped before it began, its message kept from later turns (and every
  // such reply stored before 2026-12-07): its "stopped" still shows.
  const stoppedQueued = reply("a2", "main", "u2", { takenBack: { participantId: "main", messageId: "u2" }, terminalReason: "user-stopped" }, "error");
  assert.equal(isTakenBackReply(stoppedQueued), false);
  assert.equal(isChatMessageHiddenFromTimeline({ ...stoppedQueued, content: "@main stopped by user." }), false);
  assert.equal(isChatMessageHiddenFromTimeline({ ...reply("a3", "main", "u3", { terminalReason: "user-stopped" }, "error"), content: "@main stopped by user." }), false);
});

test("the main timeline knows every member that has not taken a message yet, and nobody once all took it", () => {
  const messages = [
    message("u0", "user"), reply("a0", "main", "u0"),
    message("u1", "user", { metadata: { deliveryTargets: ["main", "drew", "kim"] } }),
    reply("d1", "drew", "u1"), reply("a1", "main", "u1", { turnQueued: true }), reply("k1", "kim", "u1", { queuedBehind: { handle: "kim" } }),
    message("u2", "user"), reply("a2", "main", "u2", { turnQueued: true })
  ];
  const all = waitingMessagesOfAll(messages);
  assert.deepEqual(all.get("u1")?.map((waiting) => waiting.participantId), ["main", "kim"], "drew took it: only those who have not");
  assert.deepEqual(all.get("u1")?.[0], { participantId: "main", runId: "run-a1", behind: { runId: "run-a0", messageId: "u0" } });
  assert.deepEqual(all.get("u1")?.[1], { participantId: "kim", runId: "run-k1" });
  assert.deepEqual(all.get("u2")?.map((waiting) => waiting.participantId), ["main"]);
  const taken = messages.map((one) => one.id === "a1" || one.id === "k1" ? { ...one, metadata: { ...one.metadata, turnQueued: undefined, queuedBehind: undefined } } : one);
  assert.equal(waitingMessagesOfAll(taken).has("u1"), false);
});
