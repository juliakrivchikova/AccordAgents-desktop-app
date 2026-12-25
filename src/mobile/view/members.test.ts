import assert from "node:assert/strict";
import test from "node:test";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { sendMessage, stopTurn } from "../queue/operations";
import { stopOf } from "./members";
import { rowsOf } from "./rows";

const NOW = Date.UTC(2026, 11, 25, 10, 30);
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const chat = { id: "c", mainSessionParticipantId: "main", members: [{ id: "main", handle: "main", kind: "claude-code" }, { id: "x", handle: "x", kind: "codex-cli" }] } as Chat;
const hers = (minute: number, state: "requested" | "finished"): TimelineEvent =>
  ({ id: `m${minute}`, role: "you", content: "go", status: "done", createdAt: at(minute), turns: [{ participantId: "main", runId: `turn-m${minute}-main`, state }] });
const answer = (minute: number, to: string, status: "pending" | "done", participantId = "main"): TimelineEvent =>
  ({ id: `r${minute}`, role: "participant", participantId, content: "", status, createdAt: at(minute), runId: `turn-${to}-${participantId}`, sourceMessageId: to });
const kept = (entry: NewEntry): QueueEntry => ({ ...entry, updatedAt: entry.createdAt, order: 1, status: "queued", attempts: 0, hub: true, ops: 3 });
const stopFor = (events: TimelineEvent[], entries: QueueEntry[] = []) =>
  stopOf({ chat, rows: rowsOf("c", { conversationId: "c", events, cards: [], askedAt: at(30) }, undefined, entries), entries }, "main", NOW);

test("a Stop is for what runs and what is asked and not begun, of that member alone", () => {
  assert.equal(stopFor([hers(20, "finished"), answer(21, "m20", "done"), answer(22, "m20", "pending", "x")]), undefined);
  assert.deepEqual(stopFor([hers(20, "requested"), answer(21, "m20", "pending"), hers(25, "requested")])?.turns.map(({ messageId }) => messageId), ["m20", "m25"]);
  assert.equal(stopFor([{ ...hers(20, "requested"), createdAt: new Date(NOW - 31 * 60_000).toISOString() }]), undefined);
});

test("a message still on its way can be stopped", () => {
  const [entry] = sendMessage(chat, [], { content: "go", targetParticipantIds: ["main"] }).map((sent) => kept({ ...sent, createdAt: at(29) }));
  assert.deepEqual(stopFor([], [entry!])?.turns, [{ runId: `turn-${entry!.eventId}-main`, messageId: entry!.eventId, participantId: "main" }]);
});

test("after a Stop only what came since is left to stop", () => {
  const running = [hers(20, "requested"), answer(21, "m20", "pending")];
  const stops = stopTurn("c", { runId: "turn-m20-main", messageId: "m20", participantId: "main", memberStop: true }).map(kept);
  assert.deepEqual(stopFor(running, stops), { turns: [], requests: [], sent: true });
  assert.deepEqual(stopFor([...running, hers(25, "requested")], stops)?.turns.map(({ messageId }) => messageId), ["m25"]);
});
