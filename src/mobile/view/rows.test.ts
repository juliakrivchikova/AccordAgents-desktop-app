import assert from "node:assert/strict";
import test from "node:test";
import { withFrame } from "../data/live";
import type { ChatPage } from "../data/page";
import { createStore, derive } from "../data/store";
import type { TimelineEvent } from "../protocol/timeline";
import type { NewEntry, QueueEntry } from "../queue/entry";
import { uploadFiles } from "../queue/message";
import { closeAccord, sendMessage, startChat } from "../queue/operations";
import { rowsOf } from "./rows";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const event = (minute: number, more: Partial<TimelineEvent> = {}): TimelineEvent => ({ id: `m${minute}`, role: "participant", content: `m${minute}`, status: "done", createdAt: at(minute), ...more });
const page = (minutes: number[], more: Partial<ChatPage> = {}): ChatPage => ({ conversationId: "c", events: minutes.map((minute) => event(minute)), cards: [], askedAt: at(30), ...more });
const kept = (entry: NewEntry, status: QueueEntry["status"], minute: number): QueueEntry =>
  ({ ...entry, conversationId: "c", createdAt: at(minute), updatedAt: at(minute), order: minute, status, attempts: 0, hub: true, ops: 3 });
const written = (content: string, status: QueueEntry["status"], minute: number): QueueEntry[] => sendMessage({ id: "c", members: [] }, [], { content }).map((entry) => kept(entry, status, minute));
const started = (minute: number): QueueEntry[] => startChat({ title: "New", participants: [] }, { content: "first" }).map((entry) => kept(entry, "acked", minute));

const CASES: Array<{ name: string; page?: ChatPage; entries: QueueEntry[]; expected: string[] }> = [
  { name: "what waits stands last, without the line for a name that is no member", page: page([1, 5]), entries: written("@nobody look", "queued", 31), expected: ["m1", "m5", "@nobody look"] },
  { name: "one refused stands at its own time", page: page([1, 5]), entries: written("no", "refused", 3), expected: ["m1", "no", "m5"] },
  { name: "or not at all while its time is not on the phone", page: page([4, 5], { before: "m4" }), entries: written("no", "refused", 3), expected: ["m4", "m5"] },
  { name: "without a page, what the server took before the app was opened says nothing", entries: [...written("old", "acked", 2), ...written("new", "queued", 31)], expected: ["new"] },
  { name: "nor does a chat started in an earlier visit: its answers are missing", entries: started(2), expected: [] },
  { name: "what it took since stays until the page comes, in a chat started here too", entries: [...started(21), ...written("sent", "acked", 22)], expected: ["first", "sent"] }
];
for (const { name, page: held, entries, expected } of CASES) test(name, () => assert.deepEqual(rowsOf("c", held, undefined, entries, at(20)).map((row) => row.content), expected));

test("words being written change their own row alone, and the same words nothing", () => {
  const held = page([1, 5], { events: [event(1), event(5, { status: "pending", content: "Running...", liveStatus: true })] });
  const frame = (content: string) => ({ conversationId: "c", events: [event(5, { status: "pending", content })], askedAt: at(31) });
  const live = createStore<ReturnType<typeof frame> | ReturnType<typeof withFrame> | undefined>(undefined);
  const rows = derive([live], () => rowsOf("c", held, live.get(), [], at(20)));
  const before = rows.get();
  live.set(withFrame(undefined, frame("Half"), held));
  const half = rows.get();
  assert.deepEqual([half[0] === before[0], half[1]?.content, half[1]?.liveStatus], [true, "Half", undefined]);
  assert.equal(withFrame(live.get(), frame("Half"), held), live.get());
  const silent = { ...frame("Running..."), events: [event(5, { status: "pending", content: "Running...", liveStatus: true })] };
  assert.equal(rowsOf("c", held, withFrame(live.get(), silent, held), [], at(20))[1]?.content, "Half");
});

test("words being written stay in their thread, and out of every other chat", () => {
  const held = page([5], { events: [event(5, { status: "pending", content: "Running...", threadRootId: "root" })] });
  const words = (conversationId: string) => {
    const [row] = rowsOf("c", held, { conversationId, events: [event(5, { status: "pending", content: "Half" })], askedAt: at(31) }, [], at(20));
    return [row?.content, row?.threadRootId];
  };
  assert.deepEqual([words("c"), words("another")], [["Half", "root"], ["Running...", "root"]]);
});

test("a member done compacting is not shown compacting on", () => {
  const compacting = page([5], { events: [event(5, { status: "pending", compacting: true })] });
  const live = withFrame(undefined, { conversationId: "c", events: [event(5, { status: "pending", content: "Half" })], askedAt: at(31) }, compacting);
  assert.equal(rowsOf("c", compacting, live, [], at(20))[0]?.compacting, undefined);
});

test("an Accord she folded is a line of the chat at once, one line, and none when the server refuses it", () => {
  const [fold] = closeAccord("c", { launchId: "launch", title: "Plan" });
  const lines = (status: QueueEntry["status"], events: TimelineEvent[] = []) =>
    rowsOf("c", page([], { events }), undefined, [kept(fold ?? assert.fail(), status, 31)], at(20)).map((row) => row.accordClosed?.launchMessageId);
  const copy = event(31, { id: fold?.eventId, role: "system", accordClosed: { launchMessageId: "launch", title: "Plan" } });
  assert.deepEqual([lines("queued"), lines("queued", [copy]), lines("refused")], [["launch"], ["launch"], []]);
});

test("the first reply of a new chat shows at once, though the computer's clock is behind the phone's", () => {
  const live = withFrame(undefined, { conversationId: "c", events: [event(4, { status: "pending", content: "Half" })], askedAt: at(31) }, page([5]));
  const shown = (before?: string) => rowsOf("c", page([5], before ? { before } : {}), live, [], at(20)).map((row) => row.content);
  // With more above, the row may belong there.
  assert.deepEqual([shown(), shown("m5")], [["Half", "m5"], ["m5"]]);
});

test("a photo she sends is the same one on the server's copy", async () => {
  const entries = sendMessage({ id: "c", members: [] }, [], { content: "", attachments: [{ dataBase64: "AA==", mimeType: "image/png" }, { dataBase64: "AA==", mimeType: "image/heic", filename: "a.heic" }] });
  const [entry] = entries;
  if (entry?.kind !== "message.created") return assert.fail();
  const server = { health: async () => ({ fileAttachmentsSupported: true }), upload: async () => ({}) } as unknown as Parameters<typeof uploadFiles>[0];
  const { imageAttachments: [picture], fileAttachments: [file] } = (await uploadFiles(server, entry, () => true))!;
  const shown = rowsOf("c", undefined, undefined, [kept(entry, "queued", 31)], at(20))[0]?.attachments;
  assert.deepEqual(shown?.map(({ id, kind }) => [id, kind]), [[picture?.id, "image"], [file?.id, "file"]]);
});
