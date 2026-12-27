import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { requestHash } from "../../hub/hubTasks";
import { TASK_CHECKLIST_ITEM_MAX_CHARS, TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS, TASK_CHECKLIST_MAX } from "../../shared/taskChecklist";
import type { TaskBoard, TaskListValue, TaskRecord } from "../../shared/tasks";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_LIST_TOOL, APP_TASKS_READ_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { callTaskTool } from "./taskTools";
import { CHAT_A, PROJECT, chat, drew, main, ok, refused, save, setup, taylor, until } from "./test/tasksServer";

/**
 * A task's checklist (the User, 2026-12-03): agents pass its items when they
 * make a task and tick them as they go, the User changes them in the task
 * too, and nobody moves a task with an item open to a done column. The same
 * real server, computer and cloud machine as tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ITEMS = ["Move the Jira ticket to Done", "Remove the worktree", "Stop the local services"];

type Context = Awaited<ReturnType<typeof setup>>;

const reader = (context: Context) => async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await context.desktopLink.tasks({ action: "read", taskId }));

test("an agent passes the checklist with a new task and ticks it as it goes; Done is refused, naming the open items, until every one is ticked", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const read = reader(context);
  // Made straight in Done with items open: refused, nothing made.
  const early = refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Done at once", type: "Bug", column: "Done", checklist: ["Check it"] }), "invalid_request");
  assert.match(early.message, /1 checklist item is open: “Check it”/);
  const made = ok<{ id: string; checklist: Array<{ id: string; text: string; done: boolean }> }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, {
    title: "Board filters", type: "Feature", column: "In progress", assignee: "self", checklist: [...ITEMS, "  Remove the   worktree "]
  }));
  assert.deepEqual(made.checklist.map((item) => [item.text, item.done]), ITEMS.map((text) => [text, false]), "kept in order, one line each, not twice");
  assert.ok(made.checklist.every((item) => /^[0-9a-f]{8}$/.test(item.id)));
  const record = await read(made.id);
  assert.deepEqual(record.checklistProgress, { done: 0, total: 3 });
  assert.equal(record.history.some((entry) => entry.text.startsWith("Checklist")), false, "a new task's history says it was made, not each item");

  const toDone = () => tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "Done" });
  const refusal = refused(await toDone(), "invalid_request");
  assert.equal(refusal.message, "3 checklist items are open: “Move the Jira ticket to Done”, “Remove the worktree”, “Stop the local services”. Do them and tick them (checklist.check of app_tasks_update), then move the task to Done.");
  assert.equal((await read(made.id)).labels.column, "In progress", "refused: not moved");
  // Ticked by text (any case) and by id, by a member here and one on a machine alike.
  const tick = ok<{ checklist: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { check: ["move the jira ticket to done"] } }));
  assert.equal(tick.checklist, "1/3 done", "a tick answers with the count, new items with the list and its ids");
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { check: [made.checklist[1].id] } }));
  const ticked = await read(made.id);
  assert.deepEqual([ticked.checklistProgress, ticked.history.slice(-2).map((entry) => `${entry.by} ${entry.text}`)],
    [{ done: 2, total: 3 }, ["@taylor Checklist: “Move the Jira ticket to Done” done", "@drew Checklist: “Remove the worktree” done"]]);
  assert.match(refused(await toDone(), "invalid_request").message, /^1 checklist item is open: “Stop the local services”\./);
  // Lists give the count only, members read it as progress.
  const listed = ok<{ tasks: Array<{ id: string; checklist?: string }> }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_LIST_TOOL, {}));
  assert.equal(listed.tasks.find((task) => task.id === made.id)?.checklist, "2/3 done");
  const read2 = ok<{ checklist: Array<{ text: string; done: boolean }> }>(await tool("machine", CHAT_A, drew, APP_TASKS_READ_TOOL, { taskId: made.id }));
  assert.deepEqual(read2.checklist.map((item) => item.done), [true, true, false]);
  // The last item ticked and the move in one call: the tick counts first.
  const closed = ok<{ column: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, {
    taskId: made.id, column: "Done", checklist: { check: ["Stop the local services"] }
  }));
  assert.equal(closed.column, "Done");
  // Done already: an item added (or unticked) there keeps it there; a move between done columns is no move to Done.
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-late", checklist: { add: ["Write the release note"] } }));
  assert.deepEqual([(await read(made.id)).labels.column, (await read(made.id)).checklistProgress], ["Done", { done: 3, total: 4 }]);
  const board = ok<TaskBoard>(await desktopLink.tasks({ action: "board", project: PROJECT }));
  ok(await desktopLink.tasks({ action: "board-update", requestId: "b-1", project: PROJECT, baseVersion: board.version,
    columns: [...board.columns, { name: "Won't do", kind: "done" }] }));
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-wont", column: "Won't do" }));
  // Out of Done and back: refused again.
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-reopen", column: "In progress" }));
  assert.match(refused(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-done", column: "Done" }), "invalid_request").message,
    /^1 checklist item is open: “Write the release note”\. Tick them once they are done, then move the task to Done\.$/);
});

test("the User edits the checklist in the task: adds, rewords, ticks, unticks and removes, each in its history; her move to Done is refused while one is open", async (t) => {
  const context = await setup(t);
  const { desktopLink } = context;
  const read = reader(context);
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", chat: CHAT_A, requestId: "c-1", title: "Release", type: "Feature" }));
  assert.deepEqual([made.checklist, made.checklistProgress], [[], undefined], "a task with no items: an empty list, no progress");
  const change = (requestId: string, checklist: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    desktopLink.tasks({ action: "update", taskId: made.id, requestId, checklist, ...more } as never);
  ok(await change("u-1", { add: ["Tag the release", "Deploy the phone app"] }));
  let task = await read(made.id);
  const [tag, deploy] = task.checklist!;
  ok(await change("u-2", { rename: [{ item: deploy.id, text: "Deploy the PWA" }], check: [tag.id] }));
  ok(await change("u-3", { uncheck: ["tag the release"] }));
  ok(await change("u-4", { remove: [deploy.id] }));
  task = await read(made.id);
  assert.deepEqual(task.checklist, [{ id: tag.id, text: "Tag the release", done: false }]);
  assert.deepEqual(task.history.slice(-5).map((entry) => `${entry.by} ${entry.text}`), [
    "User Checklist: added “Tag the release”, “Deploy the phone app”",
    "User Checklist: renamed “Deploy the phone app” to “Deploy the PWA”",
    "User Checklist: “Tag the release” done",
    "User Checklist: “Tag the release” open again",
    "User Checklist: removed “Deploy the PWA”"
  ]);
  // Her column list's Done: refused on the server too, whatever the window shows.
  const refusal = refused(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-5", column: "done" }), "invalid_request");
  assert.equal(refusal.message, "1 checklist item is open: “Tag the release”. Tick them once they are done, then move the task to Done.");
  // Refusals: an item it has not, a text another item has, no text, too long, too many.
  assert.match(refused(await change("u-6", { check: ["Ship it"] }), "invalid_request").message, new RegExp(`no item “Ship it”\\. Its items: “Tag the release” \\(${tag.id}\\)`));
  ok(await change("u-7", { add: ["Write the notes"] }));
  assert.match(refused(await change("u-8", { rename: [{ item: "Write the notes", text: "tag the RELEASE" }] }), "invalid_request").message, /has “Tag the release” already/);
  refused(await change("u-9", { add: ["   "] }), "invalid_request");
  refused(await change("u-10", { add: ["x".repeat(TASK_CHECKLIST_ITEM_MAX_CHARS + 1)] }), "invalid_request");
  refused(await change("u-11", { add: Array.from({ length: TASK_CHECKLIST_MAX - 1 }, (_, index) => `Item ${index}`) }), "invalid_request");
  refused(await change("u-12", { check: "Tag the release" }), "invalid_request");
  assert.equal((await read(made.id)).checklist?.length, 2, "nothing of a refused change is kept");
  // Removing what is gone already (two hands at once) is no refusal.
  ok(await change("u-13", { remove: ["Deploy the PWA"] }));
});

test("an item's link counts by its text: an item with links longer than it shows is kept, its history names it as it shows; one that shows too much, or is too long with its addresses, is refused", async (t) => {
  const context = await setup(t);
  const { tool } = context;
  const read = reader(context);
  const link = "[Cobra #1963](https://github.com/example/cobra/pull/1963)";
  // Shows exactly the most it may (the link by its 11 characters), longer than that as written.
  const item = `${link} ${"x".repeat(TASK_CHECKLIST_ITEM_MAX_CHARS - 12)}`;
  assert.ok(item.length > TASK_CHECKLIST_ITEM_MAX_CHARS);
  const made = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Linked", type: "Bug", checklist: [item] }));
  assert.deepEqual((await read(made.id)).checklist!.map((entry) => entry.text), [item]);
  const change = (checklist: Record<string, unknown>) => tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist });
  ok(await change({ add: [`Merge ${link}`] }));
  assert.equal((await read(made.id)).history.at(-1)?.text, "Checklist: added “Merge Cobra #1963”");
  const refusals = [
    `${link} ${"x".repeat(TASK_CHECKLIST_ITEM_MAX_CHARS - 11)}`,
    `[a](https://example.com/${"x".repeat(TASK_CHECKLIST_ITEM_MAX_SOURCE_CHARS)})`
  ];
  for (const text of refusals) {
    assert.match(refused(await change({ add: [text] }), "invalid_request").message, /shows at most 200 characters/);
    refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Too long", type: "Bug", checklist: [text] }), "invalid_request");
  }
  refused(await change({ add: ["[ ](https://example.com)"] }), "invalid_request");
  assert.equal((await read(made.id)).checklist!.length, 2, "nothing refused is kept");
  // An item is named as it shows too; one that shows the same is the same item.
  ok(await change({ check: ["merge cobra #1963"] }));
  ok(await change({ add: ["Merge [Cobra #1963](https://github.com/example/cobra/pull/1)"] }));
  assert.deepEqual((await read(made.id)).checklist!.map((entry) => entry.done), [false, true]);
  // A new address alone: the history says so, not "renamed “x” to “x”".
  ok(await change({ rename: [{ item: "Merge Cobra #1963", text: "Merge [Cobra #1963](https://github.com/example/cobra/pull/1964)" }] }));
  assert.equal((await read(made.id)).history.at(-1)?.text, "Checklist: new link in “Merge Cobra #1963”");
  // Done names the open item as it shows, without its address.
  const done = refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "Done" }), "invalid_request");
  assert.ok(done.message.startsWith(`1 checklist item is open: “Cobra #1963 ${"x".repeat(TASK_CHECKLIST_ITEM_MAX_CHARS - 12)}”.`), done.message);
});

test("a retried checklist change is made once, a reused requestId is refused, and item changes need no version while a stale one is still refused", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const read = reader(context);
  const made = ok<{ id: string; version: number }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Retries", type: "Bug", requestId: "c-1", checklist: ["One"] }));
  // The create sent again (its answer lost): the same task, its items not made again.
  const again = ok<{ id: string; checklist: unknown[] }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Retries", type: "Bug", requestId: "c-1", checklist: ["One"] }));
  assert.deepEqual([again.id, again.checklist.length], [made.id, 1]);
  const add = { taskId: made.id, requestId: "r-1", checklist: { add: ["Two"] } };
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, add));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, add));
  assert.deepEqual((await read(made.id)).checklist?.map((item) => item.text), ["One", "Two"]);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { ...add, checklist: { add: ["Three"] } }), "invalid_request").message, /already used for another change/);
  // Another hand changed the task meanwhile: a tick names no version and goes on top of it.
  const before = (await read(made.id)).version;
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-1", priority: "Minor" }));
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { check: ["Two"] } }));
  assert.deepEqual((await read(made.id)).checklist?.map((item) => item.done), [false, true]);
  // With the version it read, a stale one is refused as any change is.
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, baseVersion: before, checklist: { check: ["One"] } }), "conflict");
  assert.equal((await read(made.id)).checklist?.[0].done, false);
});

test("a task split among members keeps one checklist: members tick it, a member's part goes to Done freely, the task itself only with every item ticked", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink, machineLink } = context;
  const read = reader(context);
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split work", type: "Feature", column: "In progress",
    assignee: { participantId: taylor.id, handle: taylor.handle }, checklist: { add: ["Merge both parts"] } }));
  // Given to Drew as a delegation gives a part (app_chat_delegate_task with a checklist): only the items it lacks are added.
  const split = ok<TaskRecord>(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle },
    checklist: { add: ["merge  both parts", "Ship the server part"] } }));
  assert.deepEqual([split.checklist?.map((item) => item.text), split.history.at(-1)?.text], [["Merge both parts", "Ship the server part"], "Checklist: added “Ship the server part”"]);
  // Drew's part to Done: its part only, the task is not moved, so nothing holds it.
  ok(await machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-1", taskId: made.id, column: "Done" }));
  let task = await read(made.id);
  assert.deepEqual([task.labels.column, task.members?.find((member) => member.handle === "drew")?.columnName], ["In progress", "Done"]);
  // The main session, which leads it, moving the task: refused while the item is open.
  assert.match(refused(await tool("desktop", CHAT_E, main, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "Done" }), "invalid_request").message, /“Merge both parts”/);
  // A member ticks it (one checklist on the task, not per part); then the lead closes it.
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, checklist: { check: ["Merge both parts", "Ship the server part"] } }));
  ok(await tool("desktop", CHAT_E, main, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "Done" }));
  task = await read(made.id);
  assert.deepEqual([task.labels.column, task.checklistProgress], ["Done", { done: 2, total: 2 }]);
});

test("the app's own moves out of the working column are never held by the checklist, and never go to a done column", async (t) => {
  const context = await setup(t);
  const { tool, tasks } = context;
  const read = reader(context);
  const made = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Stopped work", type: "Bug", column: "In progress", assignee: "self", checklist: ITEMS }));
  assert.equal(await tasks.turnsEnded(CHAT_A, [{ taskId: made.id, participantId: taylor.id, to: "paused", note: "Stopped by you" }]), 1);
  assert.deepEqual([(await read(made.id)).labels.column, (await read(made.id)).checklistProgress], ["Paused", { done: 0, total: 3 }]);
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In progress" }));
  assert.equal(await tasks.turnsEnded(CHAT_A, [{ taskId: made.id, participantId: taylor.id, to: "blocked", note: "CLI error" }]), 1);
  assert.equal((await read(made.id)).labels.column, "Blocked");
  // Its chat archived while it is worked on: back in the backlog, its checklist kept.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In progress" }));
  assert.equal(await tasks.chatChanged(CHAT_A, { archived: true, removed: [] }), 1);
  assert.deepEqual([(await read(made.id)).labels.column, (await read(made.id)).checklistProgress], ["Backlog", { done: 0, total: 3 }]);
});

test("lists carry a checklist's count, never its items: a task with the most items, each as long as it may be, stays small in a list", async (t) => {
  const context = await setup(t);
  const { desktopLink } = context;
  const items = Array.from({ length: TASK_CHECKLIST_MAX }, (_, index) => `${index} ${"long item text ".repeat(20)}`.slice(0, TASK_CHECKLIST_ITEM_MAX_CHARS));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", chat: CHAT_A, requestId: "c-big", title: "Big checklist", type: "Feature", checklist: { add: items } }));
  assert.equal(made.checklist?.length, TASK_CHECKLIST_MAX);
  // One more is refused.
  refused(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-1", checklist: { add: ["One too many"] } }), "invalid_request");
  const list = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT }));
  const summary = list.tasks.find((task) => task.id === made.id)!;
  assert.deepEqual(summary.checklistProgress, { done: 0, total: TASK_CHECKLIST_MAX });
  assert.equal("checklist" in summary, false);
  assert.ok(JSON.stringify(summary).length < 1_500, `a list's task: ${JSON.stringify(summary).length} bytes`);
  // Read whole: the items, about 12 kB at most.
  const full = JSON.stringify((await desktopLink.tasks({ action: "read", taskId: made.id }) as { value: TaskRecord }).value.checklist);
  assert.ok(full.length < 13_000, `a task's checklist read whole: ${full.length} bytes`);
  // The changes feed (the computer's poll) carries the count too.
  const changes = ok<{ tasks: Array<{ id: string; checklistProgress?: unknown; checklist?: unknown }> }>(await desktopLink.tasks({ action: "changes", after: 0 }));
  const changed = changes.tasks.find((task) => task.id === made.id);
  assert.deepEqual([changed?.checklistProgress, changed?.checklist], [{ done: 0, total: TASK_CHECKLIST_MAX }, undefined]);
});

test("a server from before checklists: the tool says the checklist was not kept; a change sent before checklists hashes as it did", async () => {
  // A server from before checklists answers with the task, without a checklist.
  const old = { tasks: async () => ({ ok: true as const, value: { id: "task-old-1", title: "Old", column: "backlog", labels: {}, fields: {}, links: [], version: 2, notes: "", history: [] } as never }) };
  const answer = await callTaskTool(old, { conversationId: CHAT_A, participantId: taylor.id }, APP_TASKS_UPDATE_TOOL, { taskId: "task-old-1", checklist: { check: ["One"] } }) as { ok: boolean; note?: string };
  assert.equal(answer.ok, true);
  assert.match(answer.note ?? "", /older than task checklists: the checklist was not kept/);
  const plain = await callTaskTool(old, { conversationId: CHAT_A, participantId: taylor.id }, APP_TASKS_UPDATE_TOOL, { taskId: "task-old-1", column: "Done" }) as { note?: string };
  assert.equal(plain.note, undefined, "nothing said when no checklist was sent");
  // The fields a request hashed before checklists (2026-12-03).
  const before = (request: Record<string, unknown>) => createHash("sha256").update(JSON.stringify([...["action", "taskId", "baseVersion", "title", "notes", "type",
    "priority", "column", "fields", "links", "addLinks", "assignee", "project", "chat", "historyNote", "columns", "types", "priorities", "typeReplacements",
    "startOpen", "id"].map((field) => [field, request[field] ?? null]), ["boardFields", null], ...(request.reason !== undefined ? [["reason", request.reason]] : [])])).digest("hex").slice(0, 32);
  const move = { action: "update", requestId: "r-1", taskId: "task-1", column: "Blocked", reason: "Needs a key" };
  assert.equal(requestHash(move), before(move));
  assert.notEqual(requestHash({ ...move, checklist: { check: ["One"] } }), requestHash({ ...move, checklist: { check: ["Two"] } }));
});

test("an item's text is told from another's id, and lists count the items a read gives (stored entries it cannot read are not counted)", async (t) => {
  const context = await setup(t);
  const { desktopLink, hubStorage } = context;
  const read = reader(context);
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", chat: CHAT_A, requestId: "c-id", title: "Ids", type: "Feature", checklist: { add: ["First"] } }));
  const id = made.checklist![0].id;
  // A text that is another item's id is a new item, not that one again.
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-id", checklist: { add: [id] } }));
  assert.deepEqual((await read(made.id)).checklist!.map((item) => item.text), ["First", id]);
  // Entries without an id or a text (written by hand, a later format) count nowhere.
  // A bare text among them never stops the list (sqlite cannot read it as JSON; review 2026-12-03).
  const stored = JSON.stringify([...(await read(made.id)).checklist!, { text: "no id", done: false }, { id: "x", done: false }, 5, "just text"]);
  await hubStorage.sqlExecutor().runSql(`update hub_tasks set checklist_json = '${stored.replace(/'/g, "''")}' where id = '${made.id}';`);
  const listed = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT }));
  assert.deepEqual(listed.tasks.find((task) => task.id === made.id)?.checklistProgress, { done: 0, total: 2 });
  assert.equal((await read(made.id)).checklist!.length, 2);
  // A rename's history line is as short as the others: each text cut at 80 characters.
  const long = "x".repeat(TASK_CHECKLIST_ITEM_MAX_CHARS);
  ok(await desktopLink.tasks({ action: "update", taskId: made.id, requestId: "u-long", checklist: { rename: [{ item: "First", text: long }] } }));
  assert.equal((await read(made.id)).history.at(-1)?.text, `Checklist: renamed “First” to “${"x".repeat(79)}…”`);
});
