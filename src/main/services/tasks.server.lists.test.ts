import assert from "node:assert/strict";
import test from "node:test";
import { TASK_NOT_ASSIGNED, type TaskBoard, type TaskListValue, type TaskRecord } from "../../shared/tasks";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { CHAT_A, CHAT_B, PROJECT, chat, drew, main, ok, save, setup, taylor, until } from "./test/tasksServer";

/**
 * The board's filters, several values each (the User, 2026-12-03), applied
 * by the server: a closed column gives and counts the tasks they let
 * through, however many chats, types or assignees are chosen. The same real
 * server, computer and cloud machine as tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("a list gives, and counts in its closed columns, only what the filters let through: several chats, types, priorities, assignees, columns and list values", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  // A third chat, led by its main session (it splits a task below).
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Third chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const board = ok<TaskBoard>(await desktopLink.tasks({ action: "board", project: PROJECT }));
  ok(await desktopLink.tasks({ action: "board-update", project: PROJECT, requestId: "b-1", baseVersion: board.version, fields: [{ name: "Size", kind: "list", values: ["S", "M", "L"] }] }));
  const size = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT })).board.fields.find((field) => field.name === "Size")!;
  const make = async (chatId: string, title: string, change: Record<string, unknown>) => {
    const made = ok<{ id: string }>(await tool("desktop", chatId, taylor, APP_TASKS_CREATE_TOOL, { title, type: "Bug", ...change }));
    return made.id;
  };
  const doneBugA = await make(CHAT_A, "Done bug A", { column: "Done", assignee: "self", fields: { Size: "S" } });
  const doneFeatureB = await make(CHAT_B, "Done feature B", { type: "Feature", column: "Done", assignee: "self" });
  const doneBugE = await make(CHAT_E, "Done bug E", { column: "Done", priority: "Minor", fields: { Size: "M" } });
  const openA = await make(CHAT_A, "Open A", { column: "Backlog", assignee: "drew" });
  const list = async (query: Record<string, unknown>) => ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT, filterChoices: true, ...query }));
  const ids = (value: TaskListValue) => value.tasks.map((task) => task.id).sort();

  // Two chats of three.
  const two = await list({ chats: [CHAT_A, CHAT_B] });
  assert.deepEqual(ids(two), [doneBugA, doneFeatureB, openA].sort());
  assert.equal(two.doneTotals.done, 2);
  // Types, priorities, list values, columns: by id, as the board keeps them; a value the board no longer has filters nothing.
  assert.deepEqual(ids(await list({ types: ["bug"] })), [doneBugA, doneBugE, openA].sort());
  assert.equal((await list({ types: ["bug"], chats: [CHAT_A, CHAT_E] })).doneTotals.done, 2);
  assert.equal(ids(await list({ types: ["Feature"] })).length, 4, "a name is not an id");
  // Only the board asks whom and which chats its filters offer.
  const plain = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT }));
  assert.deepEqual([plain.assignees, plain.chats], [undefined, undefined]);
  assert.deepEqual(ids(await list({ priorities: ["minor"] })), [doneBugE]);
  assert.deepEqual(ids(await list({ fieldValues: { [size.id]: ["S", "M"] } })), [doneBugA, doneBugE].sort());
  assert.deepEqual(ids(await list({ fieldValues: { [size.id]: ["XL"] } })).length, 4, "a value no longer on the board");
  assert.deepEqual(ids(await list({ columns: ["backlog", "gone"] })), [openA]);
  // Assignees: a handle, nobody assigned.
  const drews = await list({ assignees: ["drew"] });
  assert.deepEqual([ids(drews), drews.doneTotals.done], [[openA], 0]);
  assert.deepEqual(ids(await list({ assignees: [TASK_NOT_ASSIGNED, "@Drew"] })), [doneBugE, openA].sort());
  // The assignee filter is offered everyone of the chats asked for, whatever else is chosen.
  assert.deepEqual(drews.assignees, ["drew", "taylor"]);
  assert.deepEqual((await list({ chats: [CHAT_B] })).assignees, ["taylor"]);
  // And the chat filter every chat of the project's tasks, with its title.
  assert.deepEqual((await list({ types: ["feature"], chats: [CHAT_B] })).chats?.map((item) => [item.id, item.title]).sort(),
    [[CHAT_A, "Tasks and board"], [CHAT_B, "Other chat, same project"], [CHAT_E, "Third chat"]]);
  // A member of a split task counts as one of its assignees.
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  // Made with its second member at once: it keeps both (its members are written with it).
  const split = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split from the start", type: "Feature",
    notes: "Two parts.", assignee: { participantId: taylor.id, handle: taylor.handle }, addMember: { participantId: drew.id, handle: drew.handle } }));
  assert.deepEqual([split.assignee?.handle, split.members?.map((member) => member.handle).sort()], ["main", ["drew", "taylor"]]);
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: split.id })).members?.map((member) => member.handle).sort(), ["drew", "taylor"]);
  assert.deepEqual(ids(await list({ assignees: ["drew"] })), [openA, split.id].sort());
  assert.deepEqual((await list({ chats: [CHAT_E] })).assignees, ["drew", "main", "taylor"]);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: openA, column: "In progress" }));
  assert.deepEqual(ids(await list({ chats: [CHAT_A], columns: ["in-progress"] })), [openA]);
});
