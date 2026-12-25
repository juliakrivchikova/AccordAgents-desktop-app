import assert from "node:assert/strict";
import test from "node:test";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { memoryDatabase, memoryLocal } from "../storage/memory.test-helpers";
import { createUnread, movedSince } from "./unread";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const turn = (more: Partial<TimelineEvent> = {}): TimelineEvent => ({ id: "turn", role: "participant", content: "", status: "pending", createdAt: at(0), ...more });
const chat = (more: Partial<Chat> = {}): Chat => ({ id: "c", title: "", group: "", snippet: "", updatedAt: at(5), lastMessageAt: at(5), running: false, participants: [], ...more });
const later = { updatedAt: at(9) };

const CASES: Array<{ name: string; before: Chat; now: Chat; news: boolean }> = [
  { name: "a newer message", before: chat(), now: chat({ ...later, lastMessageAt: at(9) }), news: true },
  { name: "a long turn ended above newer messages", before: chat({ activity: [turn()] }), now: chat({ ...later, activity: [turn({ status: "done" })] }), news: true },
  { name: "and is not even in the list's few any more", before: chat({ activity: [turn()] }), now: chat(later), news: true },
  { name: "a turn that goes on", before: chat({ activity: [turn()] }), now: chat({ ...later, activity: [turn()] }), news: false },
  { name: "a queued message she took back", before: chat({ activity: [turn({ queued: true })] }), now: chat(later), news: false },
  { name: "a card alone", before: chat(), now: chat({ ...later, waitingChoice: true }), news: false }
];
for (const { name, before, now, news } of CASES) test(name, () => assert.deepEqual(movedSince([before], [now], () => false), news ? ["c"] : []));

test("a chat opened behind a locked screen keeps its mark until she looks", () => {
  let reading: string | undefined;
  const unread = createUnread({ database: memoryDatabase(), local: memoryLocal({ unread: ["c"] }), reading: () => reading, startedHere: () => false, badge: () => undefined });
  unread.markRead("c");
  const locked = unread.ids.get();
  reading = "c";
  unread.markRead("c");
  assert.deepEqual([locked, unread.ids.get()], [["c"], []]);
});

test("a chat no list names any more has no mark", () => {
  const counts: number[] = [];
  const unread = createUnread({ database: memoryDatabase(), local: memoryLocal({ unread: ["c", "gone"] }), reading: () => undefined, startedHere: () => false, badge: (count) => counts.push(count) });
  unread.noteList([chat(), chat({ id: "gone" })], [chat()]);
  assert.deepEqual([unread.ids.get(), counts], [["c"], [1]]);
});
