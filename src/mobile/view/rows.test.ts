import assert from "node:assert/strict";
import test from "node:test";
import { withFrame } from "../data/live";
import type { ChatPage } from "../data/page";
import { createStore, derive } from "../data/store";
import type { TimelineEvent } from "../protocol/timeline";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { closeAccord, sendMessage, startChat } from "../queue/operations";
import { rowsOf } from "./rows";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const event = (minute: number, more: Partial<TimelineEvent> = {}): TimelineEvent => ({ id: `m${minute}`, role: "participant", content: `m${minute}`, status: "done", createdAt: at(minute), ...more });
const page = (minutes: number[], more: Partial<ChatPage> = {}): ChatPage => ({ conversationId: "c", events: minutes.map((minute) => event(minute)), cards: [], askedAt: at(30), ...more });
const kept = (entry: NewEntry, status: QueueEntry["status"], minute: number): QueueEntry =>
  ({ ...entry, conversationId: "c", createdAt: at(minute), updatedAt: at(minute), order: minute, status, attempts: 0, hub: true, ops: 3 });
const written = (content: string, status: QueueEntry["status"], minute: number): QueueEntry[] => sendMessage({ id: "c", members: [] }, [], { content }).map((entry) => kept(entry, status, minute));
const closing = (status: QueueEntry["status"]): QueueEntry[] => closeAccord("c", { launchId: "l", title: "Plan" }).map((entry) => kept(entry, status, 31));
const started = startChat({ title: "New", participants: [] }, { content: "first" }).map((entry) => kept(entry, "acked", 2));

const CASES: Array<{ name: string; page?: ChatPage; entries: QueueEntry[]; expected: string[] }> = [
  { name: "what waits stands last, without the line for a name that is no member", page: page([1, 5]), entries: written("@nobody look", "queued", 31), expected: ["m1", "m5", "@nobody look"] },
  { name: "one refused stands at its own time", page: page([1, 5]), entries: written("no", "refused", 3), expected: ["m1", "no", "m5"] },
  { name: "or not at all while its time is not on the phone", page: page([4, 5], { before: "m4" }), entries: written("no", "refused", 3), expected: ["m4", "m5"] },
  { name: "without a page, what the server took before says nothing", entries: [...written("old", "acked", 2), ...written("new", "queued", 31)], expected: ["new"] },
  { name: "but a chat started here is whole", entries: started, expected: ["first"] },
  { name: "an Accord she closes leaves its line at once", page: page([1, 5]), entries: closing("queued"), expected: ["m1", "m5", "Accord folded: Plan"] },
  { name: "and none once her server refused it", page: page([1, 5]), entries: closing("refused"), expected: ["m1", "m5"] }
];
for (const { name, page: held, entries, expected } of CASES) test(name, () => assert.deepEqual(rowsOf("c", held, undefined, entries).map((row) => row.content), expected));

test("words being written change their own row alone, and the same words nothing", () => {
  const held = page([1, 5], { events: [event(1), event(5, { status: "pending", content: "Running...", liveStatus: true })] });
  const frame = (content: string) => ({ conversationId: "c", events: [event(5, { status: "pending", content })], askedAt: at(31) });
  const live = createStore<ReturnType<typeof frame> | ReturnType<typeof withFrame> | undefined>(undefined);
  const rows = derive([live], () => rowsOf("c", held, live.get(), []));
  const before = rows.get();
  live.set(withFrame(undefined, frame("Half"), held));
  const half = rows.get();
  assert.deepEqual([half[0] === before[0], half[1]?.content, half[1]?.liveStatus], [true, "Half", undefined]);
  assert.equal(withFrame(live.get(), frame("Half"), held), live.get());
  const silent = { ...frame("Running..."), events: [event(5, { status: "pending", content: "Running...", liveStatus: true })] };
  assert.equal(rowsOf("c", held, withFrame(live.get(), silent, held), [])[1]?.content, "Half");
});
