import assert from "node:assert/strict";
import test from "node:test";
import { hubTurnRunId } from "../../shared/hubOps";
import type { Member } from "../protocol/chats";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { sendMessage, sendNow, stopTurn } from "../queue/operations";
import type { Row } from "./rows";
import { messagesOf } from "./message";
import { chatRowsOf, inOrder, notesOf } from "./timeline";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const members = ["a", "b"].map((id): Member => ({ id, handle: id, mentionHandle: id, displayName: `@${id}`, roleLabel: "", kind: "claude-code" }));
const turn = (messageId: string, participantId = "a") => ({ runId: hubTurnRunId(messageId, participantId), messageId, participantId });
const row = (id: string, minute: number, more: Partial<Row> = {}): Row => ({ id, role: "participant", content: id, status: "done", createdAt: at(minute), ...more });
const hers = (id: string, minute: number, more: Partial<Row> = {}): Row => row(id, minute, { role: "you", addressees: ["a"], ...more });
const reply = (messageId: string, minute: number, more: Partial<Row> = {}, participantId = "a"): Row =>
  row(`to ${messageId}`, minute, { status: "pending", participantId, sourceMessageId: messageId, runId: hubTurnRunId(messageId, participantId), ...more });
const kept = ([entry]: NewEntry[], status: QueueEntry["status"] = "queued", lastError?: string): QueueEntry =>
  ({ ...entry!, updatedAt: at(9), order: 9, status, attempts: 0, hub: true, ops: 3, ...(lastError ? { lastError } : {}) });
const notes = (rows: Row[], entries: QueueEntry[] = [], more: Partial<Parameters<typeof notesOf>[0]> = {}) => notesOf({ chat: { members }, rows, apart: {}, entries, now: Date.parse(at(9)), ...more });

/** A message of hers as the phone keeps it. */
const sent = (id: string, minute: number, status: QueueEntry["status"], content = id): Row => {
  const entry = kept(sendMessage({ id: "c", members }, [], { content }), status);
  return hers(id, minute, { sending: { ...entry, eventId: id } as Row["sending"], addressees: entry.hubDelivery!.targets });
};

const BUSY = [hers("q1", 1, { placedAt: at(1) }), reply("q1", 2), hers("q2", 3), reply("q2", 3, { queued: true }), hers("q3", 4), reply("q3", 4, { queued: true })];

const ORDER: Array<{ name: string; rows: Row[]; expected: string[] }> = [
  { name: "an answer being written stands under later ones, and what nobody took under it", rows: [...BUSY, row("later", 5)], expected: ["q1", "later", "to q1", "q2", "q3"] },
  { name: "one message is one row", rows: [row("x", 1), row("x", 1)], expected: ["x"] },
  { name: "hidden messages and compactions have no row", rows: [row("x", 1, { hidden: true }), row("y", 2, { role: "system", compaction: {} as Row["compaction"] }), row("z", 3)], expected: ["z"] },
  { name: "a turn another member's request waits for keeps its row", rows: [row("ask", 1, { participantId: "b" }), reply("ask", 2, { queued: true })], expected: ["ask", "to ask"] },
  { name: "one her server refused waits for nobody: it stays at its moment", rows: [...BUSY.slice(0, 2), sent("no", 2, "refused"), row("later", 5)], expected: ["q1", "no", "later", "to q1"] }
];
for (const { name, rows, expected } of ORDER) test(name, () => assert.deepEqual(chatRowsOf(rows, {}).map(({ id }) => id), expected));

test("her queue: who waits for whom, and one button for all of it", () => {
  const found = notes(BUSY);
  assert.deepEqual([found.q1, found.q2?.queued?.turns, found.q2?.queued?.sendAll], [undefined, [turn("q2")], undefined]);
  assert.deepEqual(found.q3?.queued?.sendAll?.turns.map(({ running, waiting }) => [running.runId, waiting.runId]), [[turn("q1").runId, turn("q2").runId], [turn("q1").runId, turn("q3").runId]]);
  assert.equal(found.q3?.queued?.sendAll?.count, 2);
  assert.equal(notes(BUSY, [], { memberId: "b" }).q3, undefined);
  assert.equal(notes(BUSY, [], { inThread: true }).q3?.waits?.[0]?.at, "behind");
  assert.deepEqual(notes(BUSY.slice(2), [], { chat: { members, activity: [BUSY[1]!] } }).q3?.queued, found.q3?.queued, "the running turn began above the page");
  const left = [hers("q0", 0), { ...reply("q0", 0), id: "left running" }, row("ended", 1, { participantId: "a", runId: "run-later" })];
  assert.deepEqual(notes([...left, ...BUSY]).q3?.queued, found.q3?.queued, "not an answer that was left running before a later one ended");
});

test("with a main session the chat's queue is what waits for it, a member's what waits for that one", () => {
  const rows = [...BUSY, hers("b1", 5, { addressees: ["b"] }), reply("b1", 5, {}, "b"), hers("b2", 6, { addressees: ["b"] }), reply("b2", 6, { queued: true }, "b")];
  const chat = { members, mainSessionParticipantId: "a" };
  assert.deepEqual([notes(rows, [], { chat }).q3?.queued?.sendAll?.count, notes(rows, [], { chat }).b2?.queued], [2, undefined]);
  assert.deepEqual([notes(rows, [], { chat, memberId: "b" }).q3, notes(rows, [], { chat, memberId: "b" }).b2?.queued?.sendAll?.count], [undefined, 1]);
});

test("what another member asked waits in the asked one's session, with her Send now and ×, and nowhere else", () => {
  const asked = row("ask", 5, { participantId: "b", participantRequest: { id: "ask", requesterParticipantId: "b", requesterHandle: "b", resumeRequester: true,
    items: [{ targetParticipantId: "a", targetHandle: "a", prompt: "Which shade?", status: "running", waitsAsRunId: "chat-local", createdAt: at(5) }] } as Row["participantRequest"] });
  const rows = [...BUSY.slice(0, 2), asked];
  const chat = { members, mainSessionParticipantId: "b" };
  const now = { running: { ...turn("q1"), rowRunId: turn("q1").runId }, waiting: { runId: "turn-chat-local", messageId: "ask", participantId: "a" } };
  assert.deepEqual(notes(rows, [], { chat, memberId: "a" }).ask?.waits?.map((wait) => [wait.turn, wait.now]), [[now.waiting, now]]);
  assert.deepEqual([notes(rows, [], { chat }).ask, notes(rows, [], { chat, memberId: "b" }).ask], [undefined, undefined]);
});

test("requests one turn took together stand above its answer in the order they were asked", () => {
  const ask = (id: string, minute: number) => row(id, minute, { participantId: "b", participantRequest: { id, requesterParticipantId: "b", requesterHandle: "b", resumeRequester: true,
    items: [{ targetParticipantId: "a", targetHandle: "a", prompt: id, status: "answered", createdAt: at(minute) }] } as Row["participantRequest"] });
  const rows = [ask("one", 1), ask("two", 2), row("before", 3, { participantId: "a" }), row("answer", 4, { participantId: "a", sourceMessageId: "one", combinedRequestMessageIds: ["two"] })];
  assert.deepEqual(inOrder(rows, messagesOf(rows, []), "a").map(({ id }) => id), ["before", "one", "two", "answer"]);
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

const asked = (state: "requested" | "claimed" | "stopped", ids = ["a"]): Partial<Row> => ({ turns: ids.map((id) => ({ participantId: id, runId: hubTurnRunId("m", id), state })) as Row["turns"] });
const WAITS: Array<{ name: string; rows: Row[]; minute?: number; expected?: string[] }> = [
  { name: "a turn no device has taken waits for it", rows: [hers("m", 1, asked("requested"))], expected: ["a device"] },
  { name: "for half an hour", rows: [hers("m", 1, asked("requested"))], minute: 32 },
  { name: "or until it is taken", rows: [hers("m", 1, asked("claimed"))] },
  { name: "or she has stopped it", rows: [hers("m", 1, asked("stopped"))] },
  { name: "or its answer is here", rows: [hers("m", 1, asked("requested")), reply("m", 2)] },
  { name: "not for a member that left", rows: [hers("m", 1, asked("requested", ["gone", "b"]))], expected: ["b device"] },
  { name: "one member took it, the other is busy", rows: [hers("q", 0, { addressees: ["b"] }), reply("q", 1, {}, "b"), hers("m", 1, { addressees: ["a", "b"] }), reply("m", 2), { ...reply("m", 2, { queued: true }, "b"), id: "b waits" }], expected: ["b behind"] },
  { name: "nor before the server has it", rows: [sent("m", 1, "queued", "@a m")] }
];
for (const { name, rows, minute = 9, expected } of WAITS) test(name, () => assert.deepEqual(notes(rows, [], { now: Date.parse(at(minute)) }).m?.waits?.map((wait) => `${wait.member.id} ${wait.at}`), expected));

test("one still on the phone is taken back from everyone it is for, however old it is, and names whom it did not find", () => {
  const rows = [sent("m", 1, "queued", "@a and @b and @nobody")];
  const { unsent, unknown } = notes(rows, [rows[0]!.sending!], { now: Date.parse(at(59)) }).m!;
  assert.deepEqual([unsent, unknown], [[turn("m"), turn("m", "b")], ["nobody"]]);
});

test("Remove asks every member that has not begun, an edit those it waits for", () => {
  const rows = [hers("q1", 1, { placedAt: at(1) }), reply("q1", 2), hers("m", 3, { ...asked("requested", ["b"]), addressees: ["a", "b"] }), reply("m", 3, { queued: true })];
  const { turns, asked: all } = notes(rows).m!.queued!;
  assert.deepEqual([turns, all], [[turn("m")], [turn("m"), turn("m", "b")]]);
  assert.equal(notes(rows, [kept(stopTurn("c", turn("m")))]).m?.queued?.isRemoving, false);
});

test("a note that a member finished is no reply in a thread", () => {
  const inThread = { threadRootId: "root" };
  assert.equal(notes([row("root", 1), row("r1", 2, inThread), row("n", 3, { ...inThread, role: "system", finishedNote: {} as Row["finishedNote"] })]).root?.replies, 1);
});
