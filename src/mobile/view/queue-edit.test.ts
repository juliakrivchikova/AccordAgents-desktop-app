import assert from "node:assert/strict";
import test from "node:test";
import { HUB_UNKNOWN_OP_KIND, hubTurnRunId, QUEUE_EDIT_TOO_LATE } from "../../shared/hubOps";
import type { QueueEntry } from "../queue/entry";
import { editQueued } from "../queue/operations";
import { editState, releaseOf, type QueueEdit } from "./queue-edit";
import type { Row } from "./rows";

const NOW = "2026-12-25T10:00:00.000Z";
const turn = (messageId: string, participantId = "a") => ({ runId: hubTurnRunId(messageId, participantId), messageId, participantId });
const hers = (id: string): Row => ({ id, role: "you", content: id, status: "done", createdAt: NOW, addressees: ["a"] });
const reply = (messageId: string, more: Partial<Row> = {}): Row =>
  ({ id: `to ${messageId}`, role: "participant", content: "", status: "pending", createdAt: NOW, participantId: "a", sourceMessageId: messageId, runId: hubTurnRunId(messageId, "a"), ...more });
const BUSY = [hers("q1"), reply("q1"), hers("q2"), reply("q2", { queued: true })];

const edit: QueueEdit = { editId: "e", chatId: "c", messageId: "q2", turns: [turn("q2")], asked: [turn("q2")], content: "q2" };
const answered = (states: Record<string, string>, reason?: string): Row[] => BUSY.map((each) => each.id === "q2" ? { ...each, queueEdit: { editId: "e", states, ...(reason ? { reason } : {}) } as Row["queueEdit"] } : each);
const refusal = (reason: string): QueueEntry[] => editQueued("c", edit.turns, { editId: "e", action: "hold" })
  .map((entry) => ({ ...entry, updatedAt: NOW, order: 1, status: "refused", attempts: 1, hub: true, ops: 3, lastError: reason }));
const TOO_LATE = { refused: "It was already taken as it was: copy your edit to send it again." };
const EDITS: Array<{ name: string; edit?: QueueEdit; rows: Row[]; entries?: QueueEntry[]; expected: ReturnType<typeof editState> }> = [
  { name: "an edit is open while the message waits", rows: BUSY, expected: "open" },
  { name: "too late once a member has taken it", rows: BUSY.map((each) => each.id === "to q2" ? { ...each, queued: undefined } : each), expected: TOO_LATE },
  { name: "or says so itself", rows: answered({ a: "refused" }, QUEUE_EDIT_TOO_LATE), expected: TOO_LATE },
  { name: "another reason is the server's own", rows: answered({ a: "refused" }, "Not now."), expected: { refused: "Not now." } },
  { name: "an older server names what to do", rows: BUSY, entries: refusal(HUB_UNKNOWN_OP_KIND), expected: { refused: "Your server's program is older than this phone's: update it to edit queued messages here." } },
  { name: "saving goes on until the message says it", edit: { ...edit, saved: "new" }, rows: BUSY, expected: "open" },
  { name: "a saved one is done", edit: { ...edit, saved: "new" }, rows: answered({ a: "saved" }), expected: "done" },
  { name: "not when another of its members had taken it", edit: { ...edit, saved: "new" }, rows: answered({ a: "saved", b: "refused" }), expected: TOO_LATE },
  { name: "also when it is told by its words", edit: { ...edit, saved: "new" }, rows: BUSY.map((each) => each.id === "q2" ? { ...each, content: "new" } : each), expected: "done" },
  { name: "never by its words when files go with them", edit: { ...edit, saved: "q2", withFiles: true }, rows: BUSY, expected: "open" }
];
for (const { name, edit: hersNow = edit, rows, entries = [], expected } of EDITS) test(name, () => assert.deepEqual(editState(hersNow, rows, entries), expected));

test("an edit she has not saved lets its members go, once", () => {
  assert.deepEqual(releaseOf(edit).map(({ payload }) => payload), [{ ...turn("q2"), editId: "e", action: "cancel" }]);
  assert.deepEqual([releaseOf({ ...edit, saved: "new" }), releaseOf({ ...edit, isReleased: true }), releaseOf(undefined)], [[], [], []]);
});
