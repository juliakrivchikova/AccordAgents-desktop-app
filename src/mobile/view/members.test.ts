import assert from "node:assert/strict";
import test from "node:test";
import { SESSIONS_WORK_STATUS_LABELS } from "../../shared/mainSessionView";
import type { Chat, Member } from "../protocol/chats";
import type { QueueEntry } from "../queue/entry";
import { sendMessage, stopRequest, stopTurn } from "../queue/operations";
import { memberRowsOf, placesOf, runningCount, sessionRowsOf, stopOf, type MemberRow, type SessionRow } from "./members";
import { rowsOf, type Row } from "./rows";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const NOW = Date.parse(at(40));
const member = (handle: string, more: Partial<Member> = {}): Member => ({ id: `p-${handle}`, handle, mentionHandle: handle, displayName: `@${handle}`, roleLabel: "Engineer", kind: "claude-code", ...more });
const chat = (members: Member[], more: Partial<Chat> = {}): Chat => ({ id: "c", title: "Chat", group: "", snippet: "", updatedAt: "", running: false, participants: [], members, ...more });
const by = (handle: string, minute: number, more: Partial<Row> = {}): Row => ({ id: `${handle}-${minute}`, role: "participant", participantId: `p-${handle}`, participantLabel: `@${handle}`, content: "Words", status: "done", createdAt: at(minute), ...more });
const asks = (from: string, to: string, minute: number, status: "running" | "answered", more: Partial<Row> = {}, replyMessageId?: string): Row => by(from, minute, {
  participantRequest: { id: `batch-${minute}`, requesterParticipantId: `p-${from}`, requesterHandle: from, resumeRequester: true, items: [
    { targetParticipantId: `p-${to}`, targetHandle: to, prompt: `Task for ${to}`, title: `Task for ${to}`, titled: false, status, createdAt: at(minute), updatedAt: at(minute), replyMessageId }
  ] }, ...more
});
const kept = (entries: ReturnType<typeof stopTurn>, status: QueueEntry["status"]): QueueEntry[] => entries.map((entry) => ({ ...entry, order: 1, status, attempts: 0, updatedAt: at(39), hub: true, ops: 3 }));
const read = (of: Chat, rows: Row[], entries: QueueEntry[] = []): MemberRow[] => memberRowsOf({ chat: of, rows, cards: [], entries }, NOW);
const rowOf = (members: MemberRow[], handle: string): MemberRow => members.find((row) => row.member.id === `p-${handle}`)!;

const TEAM = chat([member("lead"), member("worker"), member("helper")]);
// The worker was given a task, and waits for the helper before it can answer.
const WAITING = [
  asks("lead", "worker", 1, "running", { id: "task" }, "worker-2"),
  by("worker", 2, { requestAnswer: { requestMessageId: "task", state: "interim", waitingOn: ["own"] }, sourceMessageId: "task" }),
  asks("worker", "helper", 3, "running", { id: "own", sourceMessageId: "task" })
];

test("a member that waits for another says for whom, and Stop is offered until she has stopped it", () => {
  const { state, stop } = rowOf(read(TEAM, WAITING), "worker");
  assert.deepEqual([state, stop], ["Waiting for @helper", { turns: [], requests: ["task"], sent: false }]);
  const atWork = [...WAITING, by("helper", 4, { status: "pending", runId: "turn-own-p-helper", sourceMessageId: "own" })];
  const helper = rowOf(read(TEAM, atWork), "helper");
  assert.deepEqual([helper.status, helper.stop], ["running", undefined], "one at work has its Stop on its message");
  assert.equal(stopOf({ chat: TEAM, rows: atWork, cards: [], entries: [] }, "p-helper", NOW)?.turns.length, 1);
  const after = (status: QueueEntry["status"]) => rowOf(read(TEAM, WAITING, kept(stopRequest("c", "task", "p-worker"), status)), "worker");
  assert.deepEqual([after("queued").state, after("acked").state, after("refused").state], ["Stopping…", "Stopping…", "Waiting for @helper"]);
});

test("one that waits for another and for her says that it waits for her", () => {
  const card = { kind: "permission", id: "card", title: "", summary: "", status: "pending", requesterParticipantId: "p-worker", holdsTurn: true, createdAt: at(5) } as NonNullable<Chat["pendingCards"]>[number];
  assert.equal(rowOf(memberRowsOf({ chat: TEAM, rows: WAITING, cards: [card], entries: [] }, NOW), "worker").state, SESSIONS_WORK_STATUS_LABELS.waiting);
});

test("a member stands as its last answer ended, whether the page or only the list knows that answer", () => {
  const failed = by("lead", 5, { status: "error" });
  const cases: Array<[Row[], NonNullable<Chat["activity"]>, MemberRow["status"]]> = [
    [[by("lead", 1), failed], [], "failed"],
    [[by("lead", 1), { ...failed, stopped: true }], [], "stopped"],
    [[failed, by("lead", 6)], [], "idle"],
    [[by("lead", 1), { ...failed, stopped: true, hidden: true }], [], "idle"],
    [[by("lead", 1)], [failed], "failed"]
  ];
  assert.deepEqual(cases.map(([rows, activity]) => rowOf(read({ ...TEAM, activity }, rows), "lead").status), cases.map(([, , status]) => status));
});

const LEADS: Array<{ name: string; rows: Row[]; opens: MemberRow["opens"] }> = [
  { name: "its answer in progress, not a later post", rows: [by("lead", 1, { status: "pending", threadRootId: "root" }), by("lead", 2)], opens: { messageId: "lead-1", threadRootId: "root" } },
  { name: "else the last thing it wrote", rows: [by("lead", 1), by("lead", 2), by("lead", 3, { content: "" }), by("lead", 4, { hidden: true })], opens: { messageId: "lead-2", threadRootId: undefined } },
  { name: "nowhere while it has written nothing", rows: [by("worker", 1)], opens: undefined }
];
for (const { name, rows, opens } of LEADS) test(`a tap on a member leads to ${name}`, () => assert.deepEqual(rowOf(read(TEAM, rows), "lead").opens, opens));

test("a member her message waits for has not started, does not run, and is not waited for for ever", () => {
  const asked = (minute: number): Row => ({ id: "u", role: "you", content: "Go", status: "done", createdAt: at(minute), turns: [{ runId: "turn-u-p-lead", participantId: "p-lead", state: "requested" }] });
  assert.deepEqual([rowOf(read(TEAM, [asked(39)]), "lead").status, rowOf(read(TEAM, [asked(5)]), "lead").status], ["asked", "idle"]);
  const taken = (status: Row["status"]) => rowOf(read(TEAM, [asked(39), by("lead", 39, { status, runId: "turn-u-p-lead", sourceMessageId: "u" })]), "lead").status;
  assert.deepEqual([taken("pending"), taken("done")], ["running", "idle"]);
});

test("a message on its way can be stopped before the server has heard of it", () => {
  const [sent] = kept(sendMessage(TEAM, [], { content: "@lead go" }).map((entry) => ({ ...entry, createdAt: at(39) })), "queued");
  const rows = rowsOf("c", undefined, undefined, [sent!], at(0));
  assert.equal(rowOf(read(TEAM, rows, [sent!]), "lead").status, "asked");
  assert.deepEqual(stopOf({ chat: TEAM, rows, cards: [], entries: [sent!] }, "p-lead", NOW)?.turns, [{ runId: `turn-${sent!.eventId}-p-lead`, messageId: sent!.eventId, participantId: "p-lead" }]);
});

test("after a Stop only what came since is left to stop", () => {
  const hers = (minute: number): Row => ({ id: `u${minute}`, role: "you", content: "Go", status: "done", createdAt: at(minute), turns: [{ runId: `turn-u${minute}-p-lead`, participantId: "p-lead", state: "requested" }] });
  const running = [hers(30), by("lead", 31, { status: "pending", runId: "turn-u30-p-lead", sourceMessageId: "u30" })];
  const stops = kept(stopTurn("c", { runId: "turn-u30-p-lead", messageId: "u30", participantId: "p-lead", memberStop: true }), "queued");
  const left = (rows: Row[]) => stopOf({ chat: TEAM, rows, cards: [], entries: stops }, "p-lead", NOW);
  assert.deepEqual(left(running), { turns: [], requests: [], sent: true });
  assert.deepEqual(left([...running, hers(35)])?.turns.map(({ messageId }) => messageId), ["u35"]);
});

test("a member an older server names by its handle alone is known by its messages, and nothing is made up of it", () => {
  const old = chat([], { participants: ["@Lead ", "worker"] });
  const rows = read(old, [by("lead", 1, { status: "pending", runId: "run" })]);
  assert.deepEqual(rows.map(({ member: { id, displayName, kind }, status, opens }) => [id, displayName, kind, status, opens?.messageId]), [["p-lead", "@Lead", undefined, "running", "lead-1"], ["worker", "@worker", undefined, "idle", undefined]]);
});

const LED = chat([member("main"), member("drew"), member("taylor")], { mainSessionParticipantId: "p-main" });
const sessions = (rows: Row[], entries: QueueEntry[] = [], cards: NonNullable<Chat["pendingCards"]> = [], of = LED): SessionRow[] => sessionRowsOf({ chat: of, rows, cards, entries }, "p-main", NOW);
const WORK = [asks("main", "drew", 1, "running", { id: "one" }), asks("main", "taylor", 2, "answered", { id: "two" }), asks("main", "gone", 3, "answered", { id: "three" }), by("drew", 4, { status: "pending", runId: "run", sourceMessageId: "one" })];

test("beside a main session stand the agents by their tasks: at work, before, and removed", () => {
  const rows = sessions(WORK);
  assert.deepEqual(rows.map(({ title, status, group }) => [title, status, group]), [["Task for drew", "running", "current"], ["Task for taylor", "done", "previous"], ["Task for gone", "done", "removed"]]);
  assert.equal(runningCount(rows), 1);
  const turn = { runId: "turn-run", rowRunId: "run", messageId: "one", participantId: "p-drew" };
  assert.deepEqual(rows[0]!.stop, { turns: [turn], requests: [], sent: false });
  const stopped = sessions(WORK, kept(stopTurn("c", turn), "queued"));
  assert.equal(stopped[0]!.state, "Stopping…");
});

test("one that waits for her does not count as running, until she has answered on this phone", () => {
  const card = { kind: "permission", id: "card", title: "", summary: "", status: "pending", requesterParticipantId: "p-drew", holdsTurn: true, createdAt: at(5) } as NonNullable<Chat["pendingCards"]>[number];
  const answer = { kind: "card.answer", eventId: "e", conversationId: "c", createdAt: at(39), payload: { cardId: "card", cardKind: "permission", answer: {}, label: "Allow" } } as const;
  assert.deepEqual([sessions(WORK, [], [card])[0]!.status, sessions(WORK, kept([answer], "queued"), [card])[0]!.status], ["waiting", "running"]);
});

test("an answer the list has seen end does not run on a page kept from before, nor can it be stopped", () => {
  const [drew] = sessions(WORK, [], [], { ...LED, activity: [{ ...by("drew", 4, { runId: "run" }), content: "Cut" }] });
  assert.deepEqual([drew!.status, drew!.stop], ["done", undefined]);
});

test("a reply left running from before its member's later turn is not stopped, one that waits for its turn is", () => {
  const left = by("lead", 1, { status: "pending", runId: "old", sourceMessageId: "u1" });
  const queued = by("lead", 6, { status: "pending", queued: true, runId: "next", sourceMessageId: "u6" });
  const stops = (...more: Row[]) => stopOf({ chat: TEAM, rows: [left, by("lead", 5, { runId: "later" }), ...more], cards: [], entries: [] }, "p-lead", NOW)?.turns.map(({ messageId }) => messageId);
  assert.deepEqual([stops(), stops(queued)], [undefined, ["u6"]]);
});

test("a Stop takes the requests that wait for the member too, as the computer's does", () => {
  const later = asks("main", "drew", 6, "running", { id: "later" });
  const request = later.participantRequest!;
  const waits: Row = { ...later, participantRequest: { ...request, items: request.items.map((item) => ({ ...item, waitsAsRunId: "run-later" })) } };
  const drew = (...entries: QueueEntry[]) => sessions([...WORK, waits], entries).find(({ id }) => id === "p-drew")!.stop!;
  assert.deepEqual(drew().turns.map(({ runId, messageId }) => [runId, messageId]), [["turn-run", "one"], ["turn-run-later", "later"]]);
  assert.equal(drew(...kept(drew().turns.flatMap((turn) => stopTurn("c", { ...turn, memberStop: true })), "queued")).sent, true);
});

test("one her message waits for stands among those at work, has a Stop and is not counted", () => {
  const asked: Row = { id: "u", role: "you", content: "Go", status: "done", createdAt: at(39), turns: [{ runId: "run-2", participantId: "p-taylor", state: "requested" }] };
  const rows = sessions([...WORK, asked]);
  const taylor = rows.find(({ id }) => id === "p-taylor")!;
  assert.deepEqual([taylor.status, taylor.group, taylor.time, taylor.stop?.turns.map(({ runId }) => runId), runningCount(rows)], ["asked", "current", undefined, ["run-2"], 1]);
});

test("a row keeps its place and its fold until the sheet is closed; what works comes out of a fold and stays out", () => {
  const row = (id: string, status: SessionRow["status"], group: SessionRow["group"]): SessionRow => ({ id, title: id, status, state: "", group });
  const steps = [
    [row("a", "running", "current"), row("b", "running", "current"), row("c", "done", "previous")],
    [row("new", "running", "current"), row("c", "running", "current"), row("b", "running", "current"), row("a", "done", "removed")],
    [row("b", "running", "current"), row("c", "done", "previous"), row("new", "done", "previous"), row("a", "done", "removed")]
  ].reduce<Array<ReturnType<typeof placesOf>>>((held, rows) => [...held, placesOf(held.at(-1) ?? [], rows)], []);
  assert.deepEqual(steps[1]!.map(({ id, group }) => `${id} ${group}`), ["a current", "b current", "c current", "new current"]);
  assert.equal(steps[2], steps[1]);
});
