import assert from "node:assert/strict";
import test from "node:test";
import { orderTimelineBottom, queuedBeforeReply, timelinePlacedAt, withoutRemovedMessages } from "./timelineBottom";
import { endedWaitMarks, remotePlaceholderMarks, withPlaceholderWaitMarks } from "./remotePlaceholders";
import { waitingMessages } from "./waitingMessages";
import type { ChatMessage } from "./types";

const at = (minute: number): string => `2026-12-13T10:${String(minute).padStart(2, "0")}:00.000Z`;
const message = (id: string, role: ChatMessage["role"], minute: number, extra: Record<string, unknown> = {}): ChatMessage =>
  ({ id, role, content: "", createdAt: at(minute), status: "done", ...extra }) as ChatMessage;
const reply = (id: string, participantId: string, source: string, minute: number, metadata: Record<string, unknown> = {}, status = "done"): ChatMessage =>
  message(id, "participant", minute, { participantId, status, metadata: { runId: `run-${id}`, sourceMessageId: source, ...metadata } });

const order = (messages: ChatMessage[], shown: readonly ChatMessage[] = messages): string[] =>
  orderTimelineBottom(shown, (row) => row, (row) => row.createdAt, messages).map((row) => row.id);

test("the reply being written is last, whatever came after it was made", () => {
  // Her message's reply was made at 1 and waited; a post and another
  // member's reply came later; now it runs.
  const messages = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { turnStartedAt: at(1) }, "pending"),
    message("s1", "script", 2), reply("d1", "drew", "s1", 2), message("note", "system", 3)
  ];
  assert.deepEqual(order(messages), ["u1", "s1", "d1", "note", "a1"]);
});

test("several replies being written stand in the order their turns started", () => {
  const messages = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { turnStartedAt: at(5) }, "pending"),
    message("u2", "user", 2), reply("d2", "drew", "u2", 2, {}, "pending"),
    message("u3", "user", 3), reply("t3", "taylor", "u3", 3, { turnStartedAt: at(4) }, "pending")
  ];
  // Each message where its member took it: u3 at 4, u1 at 5.
  assert.deepEqual(order(messages), ["u2", "u3", "u1", "d2", "t3", "a1"]);
});

test("her messages not taken yet stand under the replies being written, with their queued replies", () => {
  const messages = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, {}, "pending"),
    message("u2", "user", 2), reply("a2", "main", "u2", 2, { turnQueued: true }, "pending"),
    message("u3", "user", 3), reply("a3", "main", "u3", 3, { queuedBehind: { handle: "main" } }, "pending"),
    message("note", "system", 4)
  ];
  assert.deepEqual(order(messages), ["u1", "note", "a1", "u2", "a2", "u3", "a3"]);
  // The sessions view shows no row for a queued reply: her message still
  // waits at the bottom, read from the whole chat.
  const shown = messages.filter((row) => !["a2", "a3"].includes(row.id));
  assert.deepEqual(order(messages, shown), ["u1", "note", "a1", "u2", "u3"]);
});

test("her message to a busy member waits at the bottom from the moment it is sent, before its reply is made", () => {
  const running = [message("u1", "user", 1), reply("a1", "main", "u1", 1, { turnStartedAt: at(1) }, "pending")];
  const sent = message("u2", "user", 3, { metadata: { askedParticipantIds: ["main"] } });
  // Before, it stood above the live row until its reply came, then jumped under it (2026-12-19).
  assert.deepEqual(order([...running, sent]), ["u1", "a1", "u2"]);
  assert.deepEqual(order([...running, sent, reply("a2", "main", "u2", 3, { turnQueued: true }, "pending")]), ["u1", "a1", "u2", "a2"]);
  // The phone's copy names them as the server's: deliveryTargets.
  assert.deepEqual(order([...running, message("u2", "user", 3, { metadata: { deliveryTargets: ["main"] } })]), ["u1", "a1", "u2"]);
  // To a member not writing, it is taken at once: it stays where it was sent.
  assert.deepEqual(order([...running, message("u3", "user", 3, { metadata: { askedParticipantIds: ["drew"] } })]), ["u1", "u3", "a1"]);
});

test("the bubble shown for a member on a machine says it is queued from its first frame, so her message never jumps", () => {
  const running = [message("u1", "user", 1), reply("a1", "main", "u1", 1, { turnStartedAt: at(1) }, "pending")];
  const sent = message("u2", "user", 3, { metadata: { askedParticipantIds: ["main"] } });
  const waiting = { machineName: "mini", at: at(3) };
  const marks = (id: string, extra = {}) => remotePlaceholderMarks([...running, sent], { id, homeMachineId: "m1", ...extra }, sent, () => waiting);
  assert.deepEqual(marks("main"), { turnQueued: true });
  assert.deepEqual(marks("drew"), { machinePending: waiting });
  assert.deepEqual(marks("drew", { homeMachineId: undefined, cloudRun: {} }), {});
  // Marked again once the running reply came after a placeholder that said it waited for its machine: queued now.
  const shownFirst = reply("p2", "main", "u2", 3, { serverPlaceholder: true, machinePending: waiting }, "pending");
  assert.deepEqual(remotePlaceholderMarks([sent, ...running, shownFirst], { id: "main", homeMachineId: "m1" }, sent, () => waiting), { turnQueued: true });
  // The running reply joined a turn that began before her message: its own time counts from later.
  const joined = reply("a1", "main", "u1", 1, { turnStartedAt: at(4), turnBeganAt: at(1) }, "pending");
  assert.deepEqual(remotePlaceholderMarks([sent, joined], { id: "main", homeMachineId: "m1" }, sent, () => waiting), { turnQueued: true });
  // Bare, it put her message above the running reply until the machine's
  // own queued bubble came (2026-12-21).
  const placeholder = reply("p2", "main", "u2", 3, { serverPlaceholder: true, ...marks("main") }, "pending");
  assert.deepEqual(order([...running, sent, placeholder]), ["u1", "a1", "u2", "p2"]);
  // Its × and Send now wait for the member's own bubble: the placeholder's run is not the member's.
  assert.equal(waitingMessages([...running, sent, placeholder], "main").size, 0);
  // Yet her message stays in the queue meanwhile: it looked sent for a moment, then queued again (2026-12-22).
  assert.ok(queuedBeforeReply([...running, sent, placeholder]).has("u2"));
  const heldHere = reply("p2", "main", "u2", 3, { serverPlaceholder: true, turnQueued: true, queuedBehind: { handle: "main" } }, "pending");
  assert.equal(waitingMessages([...running, sent, heldHere], "main").size, 1);
  // The machine's bubble under another id goes on saying what it waits for, until it ends.
  const shown = reply("p3", "drew", "u3", 3, { serverPlaceholder: true, machinePending: waiting }, "pending");
  assert.deepEqual(withPlaceholderWaitMarks(reply("r3", "drew", "u3", 3, {}, "pending"), shown).metadata?.machinePending, waiting);
  assert.equal(withPlaceholderWaitMarks(reply("r3", "drew", "u3", 3), shown).metadata?.machinePending, undefined);
  // Once it shows words or steps of its own, it no longer waits for its machine, here or in a reopened chat.
  const writing = reply("r3", "drew", "u3", 3, { activityEvents: [{ id: "s1" }] }, "pending");
  assert.equal(withPlaceholderWaitMarks(writing, shown).metadata?.machinePending, undefined);
  assert.deepEqual(endedWaitMarks(writing), ["machinePending"]);
});

test("once taken, her message and its reply stand where it was taken; a finished reply stays there", () => {
  // Taken at 4 by a Claude Code member mid-turn: its turn began at 0.
  const running = [
    message("u0", "user", 0), reply("a0", "main", "u0", 0, {}, "done"),
    message("u1", "user", 1), message("s2", "script", 2), reply("d2", "drew", "s2", 2), message("note", "system", 5),
    reply("a1", "main", "u1", 1, { turnStartedAt: at(0), takenAt: at(4) }, "pending")
  ];
  assert.deepEqual(order(running), ["u0", "a0", "s2", "d2", "u1", "note", "a1"]);
  const finished = running.map((row) => (row.id === "a1" ? { ...row, status: "done" as const } : row));
  assert.deepEqual(order(finished), ["u0", "a0", "s2", "d2", "u1", "a1", "note"]);
});

test("a reply that waited and then began its own turn stands where that turn began", () => {
  const messages = [
    message("u1", "user", 1), message("s2", "script", 2), reply("d2", "drew", "s2", 2),
    reply("a1", "main", "u1", 1, { turnStartedAt: at(3) }), message("note", "system", 4)
  ];
  assert.deepEqual(order(messages), ["s2", "d2", "u1", "a1", "note"]);
});

test("a reply taken at once stays under its message; a joined step's earlier start does not lift it", () => {
  const joined = reply("a1", "main", "u1", 2, { turnStartedAt: at(0) });
  assert.equal(timelinePlacedAt(joined), at(2));
  const messages = [message("x", "system", 1), message("u1", "user", 2), joined, message("note", "system", 3)];
  assert.deepEqual(order(messages), ["x", "u1", "a1", "note"]);
});

test("a message to two members stands where the first took it; the other's waiting reply stays under it, never below its answer", () => {
  const waiting = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { takenAt: at(3) }, "pending"), reply("d1", "drew", "u1", 1, { turnQueued: true }, "pending"),
    message("note", "system", 2)
  ];
  assert.deepEqual(order(waiting), ["note", "u1", "d1", "a1"]);
  const answered = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { takenAt: at(3) }), reply("d1", "drew", "u1", 1, { turnQueued: true }, "pending"),
    message("note", "system", 2), message("later", "system", 4)
  ];
  assert.deepEqual(order(answered), ["note", "u1", "d1", "a1", "later"]);
  const taken = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { takenAt: at(3) }), reply("d1", "drew", "u1", 1, { takenAt: at(4) }),
    message("note", "system", 2)
  ];
  assert.deepEqual(order(taken), ["note", "u1", "a1", "d1"]);
  // Not taken by either yet: at the bottom with both waiting replies.
  const neither = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { turnQueued: true }, "pending"), reply("d1", "drew", "u1", 1, { turnQueued: true }, "pending"),
    message("note", "system", 2)
  ];
  assert.deepEqual(order(neither), ["note", "u1", "a1", "d1"]);
});

test("a waiting reply to a member's request stays with the request; one whose message is not loaded keeps its time", () => {
  const request = message("r1", "participant", 1, { participantId: "main", metadata: { participantRequest: { id: "b" } } });
  const messages = [request, reply("y1", "yan", "r1", 1, { turnQueued: true }, "pending"), message("note", "system", 2),
    reply("m1", "main", "u9", 3, {}, "pending")];
  assert.deepEqual(order(messages), ["r1", "y1", "note", "m1"]);
  const orphan = [reply("y2", "yan", "gone", 1, { turnQueued: true }, "pending"), message("note", "system", 2), reply("m1", "main", "u9", 3, {}, "pending")];
  assert.deepEqual(order(orphan), ["y2", "note", "m1"]);
});

test("a member's request is not her message: it stays where it was made", () => {
  const request = message("r1", "participant", 1, { participantId: "main", metadata: { participantRequest: { id: "b" } } });
  const messages = [request, message("note", "system", 2), reply("d1", "drew", "r1", 1, { turnStartedAt: at(3) })];
  assert.deepEqual(order(messages), ["r1", "note", "d1"]);
});

test("in the asked member's session its request waits at the bottom and stands where it was taken, as her message does", () => {
  const request = message("r1", "participant", 2, { participantId: "main", metadata: { participantRequest: { requesterParticipantId: "main", items: [{ targetParticipantId: "drew" }] } } });
  const inSession = (running: string, ...rest: ChatMessage[]) => {
    const messages = [message("u1", "user", 1), reply("d1", "drew", "u1", 1, {}, running), request, ...rest];
    return orderTimelineBottom(messages, (row) => row, (row) => row.createdAt, messages, "drew").map((row) => row.id);
  };
  assert.deepEqual(inSession("pending", reply("d2", "drew", "r1", 2, { turnQueued: true }, "pending"), message("note", "system", 3)), ["u1", "note", "d1", "r1", "d2"]);
  assert.deepEqual(inSession("done", reply("d2", "drew", "r1", 2, { takenAt: at(4) }, "pending"), message("note", "system", 3)), ["u1", "d1", "note", "r1", "d2"]);
  request.metadata!.participantRequest!.items[0] = { ...request.metadata!.participantRequest!.items[0]!, status: "running", waitsAsRunId: "run-1" };
  assert.deepEqual(inSession("pending", message("note", "system", 3)), ["u1", "note", "d1", "r1"], "on the device that asked it has no reply yet");
  assert.deepEqual(inSession("done", message("note", "system", 3), reply("d2", "drew", "r1", 4, {}, "pending")), ["u1", "d1", "note", "r1", "d2"]);
});

test("her message a member takes mid-turn never jumps over its running reply, while that reply is marked done", () => {
  const queued = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, {}, "pending"),
    message("u2", "user", 3), reply("a2", "main", "u2", 3, { turnQueued: true, continuesRunIds: ["run-a1"] }, "pending")
  ];
  // Taken at 5: its reply runs a moment before the first one is marked done.
  const taken = queued.map((row) => (row.id === "a2" ? { ...row, metadata: { ...row.metadata, turnQueued: undefined, takenAt: at(5) } } : row));
  const done = taken.map((row) => (row.id === "a1" ? { ...row, status: "done" as const, metadata: { ...row.metadata, turnContinues: true as const } } : row));
  for (const state of [queued, taken, done]) assert.deepEqual(order(state), ["u1", "a1", "u2", "a2"]);
});

test("a reply a crash left running stays where it was; one her message overtook still runs", () => {
  const dead = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, {}, "pending"),
    message("u2", "user", 2), reply("a2", "main", "u2", 2), message("note", "system", 3)
  ];
  assert.deepEqual(order(dead), ["u1", "a1", "u2", "a2", "note"]);
  // Her message went past the queued post and finished; the post's turn runs now.
  const overtaken = [
    message("s1", "script", 1), reply("p1", "main", "s1", 1, { turnStartedAt: at(4) }, "pending"),
    message("u2", "user", 2), reply("a2", "main", "u2", 2), message("note", "system", 5)
  ];
  assert.deepEqual(order(overtaken), ["u2", "a2", "s1", "note", "p1"]);
  // A reply made while the stale one waited, taken after it was taken and
  // finished, ends it all the same.
  const later = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, { takenAt: at(5) }, "pending"),
    message("u2", "user", 3), reply("a2", "main", "u2", 3, { takenAt: at(6) }), message("note", "system", 7)
  ];
  assert.deepEqual(order(later), ["u1", "a1", "u2", "a2", "note"]);
});

test("her messages she removed from her queue are gone; those still queued, a post and one a member took stay", () => {
  const hidden = { takenBack: { participantId: "main", messageId: "u3" }, hiddenFromTimeline: true };
  const messages = [
    message("u1", "user", 1), reply("a1", "main", "u1", 1, {}, "pending"), message("s2", "script", 2), reply("a2", "main", "s2", 2, { turnQueued: true }, "pending"),
    message("u3", "user", 3), message("line", "system", 3, { metadata: hidden }), message("u4", "user", 4), reply("a4", "main", "u4", 4, { turnQueued: true }, "pending"),
    reply("d4", "drew", "u4", 4, { turnQueued: true }, "pending"), message("u5", "user", 5), reply("a5", "main", "u5", 5, { turnQueued: true }, "pending"), reply("d5", "drew", "u5", 5, {}, "pending")
  ];
  assert.deepEqual(withoutRemovedMessages(messages, (row) => row, messages).map((row) => row.id), ["u1", "a1", "s2", "a2", "line", "u4", "a4", "d4", "u5", "a5", "d5"]);
});
