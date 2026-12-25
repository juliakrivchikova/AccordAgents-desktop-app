import assert from "node:assert/strict";
import test from "node:test";
import { hubTurnRunId } from "../../shared/hubOps";
import type { Member } from "../protocol/chats";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { editQueued, sendMessage, sendNow, stopTurn } from "../queue/operations";
import type { Row } from "./rows";
import { chatRowsOf, editState, notesOf, type QueueEdit } from "./timeline";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const members = ["a", "b"].map((id): Member => ({ id, handle: id, mentionHandle: id, displayName: `@${id}`, roleLabel: "", kind: "claude-code" }));
const turn = (messageId: string, participantId = "a") => ({ runId: hubTurnRunId(messageId, participantId), messageId, participantId });
const row = (id: string, minute: number, more: Partial<Row> = {}): Row => ({ id, role: "participant", content: id, status: "done", createdAt: at(minute), ...more });
const hers = (id: string, minute: number, more: Partial<Row> = {}): Row => row(id, minute, { role: "you", addressees: ["a"], ...more });
const reply = (messageId: string, minute: number, more: Partial<Row> = {}, participantId = "a"): Row =>
  row(`to ${messageId}`, minute, { status: "pending", participantId, sourceMessageId: messageId, runId: hubTurnRunId(messageId, participantId), ...more });
const kept = ([entry]: NewEntry[], status: QueueEntry["status"] = "queued", lastError?: string): QueueEntry =>
  ({ ...entry!, updatedAt: at(9), order: 9, status, attempts: 0, hub: true, ops: 3, ...(lastError ? { lastError } : {}) });
const notes = (rows: Row[], entries: QueueEntry[] = [], more: Partial<Parameters<typeof notesOf>[0]> = {}) => notesOf({ chat: { members }, rows, entries, now: Date.parse(at(9)), ...more });

const BUSY = [hers("q1", 1, { placedAt: at(1) }), reply("q1", 2), hers("q2", 3), reply("q2", 3, { queued: true }), hers("q3", 4), reply("q3", 4, { queued: true })];

const ORDER: Array<{ name: string; rows: Row[]; expected: string[] }> = [
  { name: "an answer being written stands under later ones, and what nobody took under it", rows: [...BUSY, row("later", 5)], expected: ["q1", "later", "to q1", "q2", "q3"] },
  { name: "one message is one row", rows: [row("x", 1), row("x", 1)], expected: ["x"] },
  { name: "hidden messages and compactions have no row", rows: [row("x", 1, { hidden: true }), row("y", 2, { role: "system", compaction: {} as Row["compaction"] }), row("z", 3)], expected: ["z"] },
  { name: "a turn another member's request waits for keeps its row", rows: [row("ask", 1, { participantId: "b" }), reply("ask", 2, { queued: true })], expected: ["ask", "to ask"] }
];
for (const { name, rows, expected } of ORDER) test(name, () => assert.deepEqual(chatRowsOf(rows).map(({ id }) => id), expected));

test("her queue: who waits for whom, and one button for all of it", () => {
  const found = notes(BUSY);
  assert.deepEqual([found.q1, found.q2?.queued?.turns, found.q2?.queued?.sendAll], [undefined, [turn("q2")], undefined]);
  assert.deepEqual(found.q3?.queued?.sendAll?.turns.map(({ running, waiting }) => [running.runId, waiting.runId]), [[turn("q1").runId, turn("q2").runId], [turn("q1").runId, turn("q3").runId]]);
  assert.equal(found.q3?.queued?.sendAll?.count, 2);
  assert.equal(notes(BUSY, [], { memberId: "b" }).q3, undefined);
  assert.equal(notes(BUSY, [], { inThread: true }).q3?.waits?.[0]?.at, "behind");
});

test("with a main session the chat's queue is what waits for it, a member's what waits for that one", () => {
  const rows = [...BUSY, hers("b1", 5, { addressees: ["b"] }), reply("b1", 5, {}, "b"), hers("b2", 6, { addressees: ["b"] }), reply("b2", 6, { queued: true }, "b")];
  const chat = { members, mainSessionParticipantId: "a" };
  assert.deepEqual([notes(rows, [], { chat }).q3?.queued?.sendAll?.count, notes(rows, [], { chat }).b2?.queued], [2, undefined]);
  assert.deepEqual([notes(rows, [], { chat, memberId: "b" }).q3, notes(rows, [], { chat, memberId: "b" }).b2?.queued?.sendAll?.count], [undefined, 1]);
});

test("an earlier Send now does not hold back a later message, and one that failed holds nothing", () => {
  const pressed = sendNow("c", turn("q1"), turn("q2"));
  assert.deepEqual(notes(BUSY, [kept(pressed, "acked")]).q3?.queued?.sendAll?.turns.map(({ waiting }) => waiting.messageId), ["q3"]);
  assert.equal(notes(BUSY, [kept(pressed, "refused")]).q3?.queued?.sendAll?.turns.length, 2);
  assert.equal(notes(BUSY, [kept(pressed, "acked")])["to q1"], undefined);
});

test("Stop holds until the turn ends, and is let go when it was refused", () => {
  const stop = stopTurn("c", turn("q1"));
  assert.equal(notes(BUSY, [kept(stop, "acked")])["to q1"]?.isStopping, true);
  assert.equal(notes(BUSY, [kept(stop, "refused")])["to q1"], undefined);
});

const asked = (state: "requested" | "claimed", ids = ["a"]): Partial<Row> => ({ turns: ids.map((id) => ({ participantId: id, runId: hubTurnRunId("m", id), state })) as Row["turns"] });
const WAITS: Array<{ name: string; rows: Row[]; minute?: number; expected?: string[] }> = [
  { name: "a turn no device has taken waits for it", rows: [hers("m", 1, asked("requested"))], expected: ["a device"] },
  { name: "for half an hour", rows: [hers("m", 1, asked("requested"))], minute: 32 },
  { name: "or until it is taken", rows: [hers("m", 1, asked("claimed"))] },
  { name: "or its answer is here", rows: [hers("m", 1, asked("requested")), reply("m", 2)] },
  { name: "not for a member that left", rows: [hers("m", 1, asked("requested", ["gone", "b"]))], expected: ["b device"] },
  { name: "one member took it, the other is busy", rows: [hers("q", 0, { addressees: ["b"] }), reply("q", 1, {}, "b"), hers("m", 1, { addressees: ["a", "b"] }), reply("m", 2), { ...reply("m", 2, { queued: true }, "b"), id: "b waits" }], expected: ["b behind"] },
  { name: "before the server has it, for the phone", rows: [hers("m", 1, { sending: kept(sendMessage({ id: "c", members }, [], { content: "m" })) as Row["sending"] })], expected: ["a unsent"] }
];
for (const { name, rows, minute = 9, expected } of WAITS) test(name, () => assert.deepEqual(notes(rows, [], { now: Date.parse(at(minute)) }).m?.waits?.map((wait) => `${wait.member.id} ${wait.at}`), expected));

test("a note that a member finished is no reply in a thread", () => {
  const inThread = { threadRootId: "root" };
  assert.equal(notes([row("root", 1), row("r1", 2, inThread), row("n", 3, { ...inThread, role: "system", finishedNote: {} as Row["finishedNote"] })]).root?.replies, 1);
});

const edit: QueueEdit = { editId: "e", messageId: "q2", turns: [turn("q2")], content: "q2" };
const answered = (states: Record<string, string>, reason?: string): Row[] => BUSY.map((each) => each.id === "q2" ? { ...each, queueEdit: { editId: "e", states, ...(reason ? { reason } : {}) } as Row["queueEdit"] } : each);
const refusal = (reason: string): QueueEntry[] => [kept(editQueued("c", edit.turns, { editId: "e", action: "hold" }), "refused", reason)];
const TOO_LATE = { refused: "It was already taken as it was: copy your edit to send it again." };
const EDITS: Array<{ name: string; edit?: QueueEdit; rows: Row[]; entries?: QueueEntry[]; expected: ReturnType<typeof editState> }> = [
  { name: "an edit is open while the message waits", rows: BUSY, expected: "open" },
  { name: "too late once a member has taken it", rows: BUSY.map((each) => each.id === "to q2" ? { ...each, queued: undefined } : each), expected: TOO_LATE },
  { name: "or says so itself", rows: answered({ a: "refused" }, "This message was already taken."), expected: TOO_LATE },
  { name: "another reason is the server's own", rows: answered({ a: "refused" }, "Not now."), expected: { refused: "Not now." } },
  { name: "an older server names what to do", rows: BUSY, entries: refusal("Unknown operation kind."), expected: { refused: "Your server's program is older than this phone's: update it to edit queued messages here." } },
  { name: "saving goes on until the message says it", edit: { ...edit, saved: "new" }, rows: BUSY, expected: "open" },
  { name: "a saved one is done", edit: { ...edit, saved: "new" }, rows: answered({ a: "saved" }), expected: "done" },
  { name: "also when it is told by its words", edit: { ...edit, saved: "new" }, rows: BUSY.map((each) => each.id === "q2" ? { ...each, content: "new" } : each), expected: "done" }
];
for (const { name, edit: hersNow = edit, rows, entries = [], expected } of EDITS) test(name, () => assert.deepEqual(editState(hersNow, rows, entries), expected));
