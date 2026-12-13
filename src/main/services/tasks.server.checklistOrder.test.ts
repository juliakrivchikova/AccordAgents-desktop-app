import assert from "node:assert/strict";
import test from "node:test";
import type { TaskRecord } from "../../shared/tasks";
import { APP_TASKS_READ_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { callTaskTool } from "./taskTools";
import { CHAT_A, drew, ok, refused, setup, taylor } from "./test/tasksServer";

/**
 * Places of a task's checklist items (the User, 2026-12-13): she drags an
 * item, agents move or insert one by its id or text instead of taking the
 * items off and adding them again. The server owns the order. The same
 * real server as tasks.server.checklist.test.ts.
 */

type Context = Awaited<ReturnType<typeof setup>>;

const texts = async (context: Context, taskId: string): Promise<string[]> =>
  ok<TaskRecord>(await context.desktopLink.tasks({ action: "read", taskId })).checklist!.map((item) => item.text);

const history = async (context: Context, taskId: string, count: number): Promise<string[]> =>
  ok<TaskRecord>(await context.desktopLink.tasks({ action: "read", taskId })).history.slice(-count).map((entry) => `${entry.by} ${entry.text}`);

test("insert, move and order keep the ids and ticks, count the list as it stands, and say in the history what moved", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", chat: CHAT_A, requestId: "o-c", title: "Order", type: "Feature",
    checklist: { add: ["A", "B", "C", "D"] } }));
  const [a, b, c, d] = made.checklist!;
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "o-t", checklist: { check: [b.id] } }));
  const change = (requestId: string, checklist: Record<string, unknown>) => desktopLink.tasks({ action: "update", taskId: made.id, requestId, checklist } as never);

  // The User's drag: an item before or after another, by id.
  ok(await change("o-1", { move: [{ item: d.id, before: a.id }] }));
  assert.deepEqual(await texts(context, made.id), ["D", "A", "B", "C"]);
  ok(await change("o-2", { move: [{ item: d.id, after: c.id }] }));
  assert.deepEqual(await texts(context, made.id), ["A", "B", "C", "D"]);
  assert.deepEqual(await history(context, made.id, 2), ["User Checklist: moved “D” to the top", "User Checklist: moved “D” to the end"]);
  // Already in place: nothing changes, nothing is said.
  const version = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).version;
  ok(await change("o-3", { move: [{ item: "A", at: 1 }, { item: "D", after: "C" }] }));
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).version, version, "a move that changes nothing leaves the task as it was");
  // An agent: by text, to a place counted from 1; ids and ticks stay.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { move: [{ item: "c", at: 2 }] } }));
  assert.deepEqual(await texts(context, made.id), ["A", "C", "B", "D"]);
  const kept = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).checklist!;
  assert.deepEqual(kept.map((item) => [item.id, item.done]), [[a.id, false], [c.id, false], [b.id, true], [d.id, false]]);
  assert.equal((await history(context, made.id, 1))[0], "@taylor Checklist: moved “C” after “A”");

  // Insert at a place, between others; an item already there is not added again (and not moved).
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id,
    checklist: { insert: [{ text: "New first", at: 1 }, { text: "Between", before: "D" }, { text: "Tail" }, { text: "a", at: 3 }] } }));
  assert.deepEqual(await texts(context, made.id), ["New first", "A", "C", "B", "Between", "D", "Tail"]);
  assert.deepEqual(await history(context, made.id, 3), ["@taylor Checklist: added “New first” to the top", "@taylor Checklist: added “Between” after “B”", "@taylor Checklist: added “Tail” to the end"]);
  // The whole order, by ids and texts; the ticks stay.
  const ids = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).checklist!.map((item) => item.id);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { order: [...ids].reverse() } }));
  assert.deepEqual(await texts(context, made.id), ["Tail", "D", "Between", "B", "C", "A", "New first"]);
  assert.match((await history(context, made.id, 1))[0], /^@drew Checklist: new order, moved “Tail”, “D”, “Between” and 3 more$/);
  const read = ok<{ checklist: Array<{ text: string; done: boolean }> }>(await tool("machine", CHAT_A, drew, APP_TASKS_READ_TOOL, { taskId: made.id }));
  assert.equal(read.checklist.find((item) => item.text === "B")?.done, true);
  // In the same call: add, remove, then places on the list as it is left.
  ok(await change("o-4", { add: ["Last"], remove: ["Tail"], move: [{ item: "Last", at: 1 }] }));
  assert.deepEqual((await texts(context, made.id)).slice(0, 2), ["Last", "D"]);
});

test("a place the list does not have, two places, an anchor that is not there or is the item itself, and an order that misses an item are refused, nothing kept", async (t) => {
  const context = await setup(t);
  const { desktopLink } = context;
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", chat: CHAT_A, requestId: "r-c", title: "Refusals", type: "Feature", checklist: { add: ["A", "B", "C"] } }));
  const change = (requestId: string, checklist: Record<string, unknown>) => desktopLink.tasks({ action: "update", taskId: made.id, requestId, checklist } as never);
  assert.match(refused(await change("r-1", { move: [{ item: "A", at: 4 }] }), "invalid_request").message, /place 4 is not on the list; places go from 1 to 3/);
  assert.match(refused(await change("r-2", { insert: [{ text: "N", at: 5 }] }), "invalid_request").message, /places go from 1 to 4/);
  assert.match(refused(await change("r-3", { move: [{ item: "A", at: 1, before: "B" }] }), "invalid_request").message, /name one place/);
  assert.match(refused(await change("r-4", { move: [{ item: "A", before: "Z" }] }), "invalid_request").message, /no item “Z”/);
  assert.match(refused(await change("r-5", { move: [{ item: "A", after: "A" }] }), "invalid_request").message, /cannot go after itself/);
  assert.match(refused(await change("r-6", { order: ["A", "B"] }), "invalid_request").message, /leaves out “C”/);
  assert.match(refused(await change("r-7", { order: ["A", "B", "B"] }), "invalid_request").message, /names “B” twice/);
  refused(await change("r-8", { move: "A" }), "invalid_request");
  refused(await change("r-9", { insert: [{ text: "N", at: 1.5 }] }), "invalid_request");
  // A refused call keeps none of its steps: the item added before the bad move is not there.
  refused(await change("r-10", { add: ["Extra"], move: [{ item: "A", at: 9 }] }), "invalid_request");
  assert.deepEqual(await texts(context, made.id), ["A", "B", "C"]);
});

test("a server from before places for items: the tool says they were not kept, and says nothing when the list is as asked", async () => {
  const item = (id: string, text: string) => ({ id, text, done: false });
  const server = (items: Array<{ id: string; text: string; done: boolean }>) => ({ tasks: async () => ({ ok: true as const,
    value: { id: "t-1", title: "Old", column: "backlog", labels: {}, fields: {}, links: [], version: 2, notes: "", history: [], checklist: items } as never }) });
  const call = (items: Array<{ id: string; text: string; done: boolean }>, checklist: unknown) =>
    callTaskTool(server(items), { conversationId: CHAT_A, participantId: taylor.id }, APP_TASKS_UPDATE_TOOL, { taskId: "t-1", checklist }) as Promise<{ note?: string }>;
  const list = [item("a", "A"), item("b", "B"), item("c", "C")];
  const older = /older than moving checklist items/;
  assert.match((await call(list, { move: [{ item: "c", at: 1 }] })).note ?? "", older);
  assert.match((await call(list, { move: [{ item: "a", after: "c" }] })).note ?? "", older);
  assert.match((await call(list, { insert: [{ text: "New", at: 1 }] })).note ?? "", older);
  assert.match((await call(list, { order: ["c", "b", "a"] })).note ?? "", older);
  assert.equal((await call(list, { move: [{ item: "a", at: 1 }] })).note, undefined, "already where asked");
  assert.equal((await call(list, { move: [{ item: "c", after: "b" }] })).note, undefined);
  assert.equal((await call(list, { insert: [{ text: "b", at: 1 }] })).note, undefined, "an item on the list is not added again");
  assert.equal((await call(list, { order: ["a", "b", "c"] })).note, undefined);
  assert.equal((await call(list, { check: ["a"] })).note, undefined, "no place asked, nothing said");
});
