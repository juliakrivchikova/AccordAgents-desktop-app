import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import type { TaskChangesValue, TaskHeadValue, TaskListValue, TaskRecord } from "../../shared/tasks";
import { APP_TASKS_PLAN_TOOL, APP_TASKS_READ_TOOL } from "./appMcp";
import { CHAT_A, CHAT_B, PROJECT, chat, drew, main, ok, refused, save, setup, taylor, until } from "./test/tasksServer";

/**
 * A member's own plan of steps (the User, 2026-12-03): app_tasks_plan writes
 * it into its task, or its part of a split one, for a CLI without a list of
 * its own. The same real server, computer and cloud machine as
 * tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
/** A CLI's list made long before or long after a member's write (TaskSyncEntry planAt). */
const BEFORE = "2000-01-01T00:00:00.000Z";
const AFTER = "2100-01-01T00:00:00.000Z";

/** A chat led by its main session (tasks split among its members), and a split task in it: Taylor's part, Drew's. */
async function ledSplit(context: Awaited<ReturnType<typeof setup>>, title: string) {
  const { desktopChat, desktopLink, page } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(desktopChat, led);
  await until(async () => (await page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: `split-${title.replace(/\s/g, "-")}`, title, type: "Feature",
    column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: `split-${made.id}`, taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  return { asMain, made };
}
const steps = [
  { text: "Read the code", status: "completed" },
  { text: "Write the tool", status: "in_progress" },
  { text: "QA", status: "pending" }
] as const;

test("an assignee keeps its plan with app_tasks_plan, from the computer and a cloud machine alike, without a new version", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const make = async (title: string, assignee: string): Promise<TaskRecord> =>
    ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: `make-${title.replace(/\s/g, "-")}`, project: PROJECT, chat: CHAT_A, title, type: "Feature", assignee }));
  const mine = await make("Plan tool", taylor.id);
  const head = async () => ok<TaskHeadValue>(await desktopLink.tasks({ action: "head" })).head;
  const before = await head();

  const written = ok<Record<string, unknown>>(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps }));
  assert.deepEqual(written, { taskId: mine.id, plan: "1/3 · Write the tool" });
  let task = await read(mine.id);
  assert.deepEqual(task.plan, steps);
  assert.equal(task.planBy, "agent");
  // As a sync's plan: no new version, no history line, but the change feed moves (the board reads it again).
  assert.equal(task.version, mine.version);
  assert.deepEqual(task.history, mine.history);
  assert.ok(await head() > before);
  const changes = ok<TaskChangesValue>(await desktopLink.tasks({ action: "changes", after: before }));
  assert.deepEqual(changes.tasks.find((item) => item.id === mine.id)?.progress, { done: 1, total: 3, current: "Write the tool" });
  const listed = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT })).tasks.find((item) => item.id === mine.id);
  assert.deepEqual(listed?.progress, { done: 1, total: 3, current: "Write the tool" });
  // The member reads whose plan it is.
  const asRead = ok<{ plan: unknown; planFrom: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_READ_TOOL, { taskId: mine.id }));
  assert.equal(asRead.planFrom, "app_tasks_plan");

  // Rewritten as it goes; steps cut to their limit; [] clears it.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps: [{ text: `  Long ${"x".repeat(600)}  `, status: "completed" }] }));
  task = await read(mine.id);
  assert.equal(task.plan?.[0].text.length, 500);
  assert.deepEqual(ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps: [] })), { taskId: mine.id, plan: "cleared" });
  task = await read(mine.id);
  assert.equal(task.plan, undefined);
  assert.equal(task.planBy, undefined);

  // A cloud member on its machine writes its own the same way.
  const drews = await make("Machine plan", drew.id);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_PLAN_TOOL, { taskId: drews.id, steps: steps.slice(0, 2) }));
  assert.deepEqual((await read(drews.id)).plan, steps.slice(0, 2));

  // Refused: another member's task, from a device the member does not run on, the User's own device, a bad plan.
  refused(await tool("desktop", CHAT_A, main, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps }), "invalid_request");
  refused(await tool("desktop", CHAT_A, drew, APP_TASKS_PLAN_TOOL, { taskId: drews.id, steps }), "access_denied");
  refused(await desktopLink.tasks({ action: "plan", taskId: mine.id, steps: [...steps] }), "invalid_request");
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps: [{ text: "x", status: "done" }] }), "invalid_request").message, /status/);
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps: [{ text: " ", status: "pending" }] }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id, steps: Array.from({ length: 101 }, (_, i) => ({ text: `s${i}`, status: "pending" })) }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: mine.id }), "invalid_request");
  assert.equal((await read(mine.id)).plan, undefined);
});

test("a CLI's own list and a member's plan: the last written shows, a sync's clearing takes only the CLI's, and a plan is its writer's only", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const task = ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: "make-1", project: PROJECT, chat: CHAT_A, title: "Both plans", type: "Feature", assignee: taylor.id }));
  const cli = [{ text: "CLI step", status: "in_progress" as const }];

  // Its CLI's list first: the member's write takes its place and says so.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli }] }));
  const replaced = ok<{ note?: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }));
  assert.match(replaced.note ?? "", /TodoWrite/);
  assert.equal((await read(task.id)).planBy, "agent");
  // A sync's clearing (as after a task given to another member) leaves the member's own plan.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: null }] }));
  assert.deepEqual((await read(task.id)).plan, steps);
  // Its CLI's next list takes the place of the member's.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli }] }));
  let now = await read(task.id);
  assert.deepEqual([now.plan, now.planBy], [cli, undefined]);
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: null }] }));
  assert.equal((await read(task.id)).plan, undefined);

  // A plan is its writer's: given to another member, the task keeps none of it, not even once given back; the new assignee writes its own.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }));
  const listed = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT })).tasks.find((item) => item.id === task.id);
  assert.equal(listed?.planBy, "agent", "lists say whose plan it is (the computer's sync reads it)");
  ok(await desktopLink.tasks({ action: "update", requestId: "give-1", taskId: task.id, assignee: main.id }));
  now = await read(task.id);
  assert.deepEqual([now.plan, now.progress, now.planBy], [undefined, undefined, undefined]);
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }), "invalid_request");
  ok(await tool("desktop", CHAT_A, main, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps: cli }));
  assert.deepEqual((await read(task.id)).plan, cli);
  ok(await desktopLink.tasks({ action: "update", requestId: "give-2", taskId: task.id, assignee: taylor.id }));
  assert.equal((await read(task.id)).plan, undefined);
  // An edit that keeps the assignee keeps its plan.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }));
  ok(await desktopLink.tasks({ action: "update", requestId: "move-1", taskId: task.id, column: "In review" }));
  assert.deepEqual((await read(task.id)).plan, steps);
});

test("a plan is its assignee's on the server itself: given to another member or to nobody, the task keeps none, with no computer to clear it (review 2026-12-03)", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const task = ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: "make-1", project: PROJECT, chat: CHAT_A, title: "Given on", type: "Feature",
    column: "In progress", assignee: taylor.id }));
  // Its CLI's list, then given to another member: no sync of a clearing comes (the computer is off), the list goes all the same.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: [{ text: "CLI step", status: "in_progress" }] }] }));
  ok(await desktopLink.tasks({ action: "update", requestId: "give-1", taskId: task.id, assignee: drew.id }));
  let now = await read(task.id);
  assert.deepEqual([now.plan, now.progress], [undefined, undefined]);
  // The member's own plan, then its chat archived: back in the backlog, unassigned, with no plan; given back, none.
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }));
  assert.deepEqual((await read(task.id)).plan, steps);
  await desktopChat.setArchived({ conversationId: CHAT_A, archived: true });
  now = await until(() => read(task.id), (record) => record.column === "backlog");
  assert.deepEqual([now.assignee, now.plan, now.progress], [undefined, undefined, undefined]);
  await desktopChat.setArchived({ conversationId: CHAT_A, archived: false });
  ok(await desktopLink.tasks({ action: "update", requestId: "give-2", taskId: task.id, assignee: drew.id }));
  assert.equal((await read(task.id)).plan, undefined);
});

test("a split task: each member writes its own part's plan, the lead has none of its own, and the old assignee's plan goes with its part", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink, desktopChat, page } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(desktopChat, led);
  await until(async () => (await page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split plans", type: "Feature",
    notes: "Two parts.", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  // Taylor plans the task as its assignee; then the task is split.
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  let task = await read(made.id);
  assert.equal(task.plan, undefined);
  const taylorPart = task.members?.find((member) => member.handle === "taylor");
  assert.deepEqual([taylorPart?.plan, taylorPart?.planBy], [steps, "agent"]);

  // Drew, on its machine, writes its part's plan; the lead is refused one of its own.
  const part = ok<Record<string, unknown>>(await tool("machine", CHAT_E, drew, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps: steps.slice(0, 1) }));
  assert.deepEqual(part, { taskId: made.id, plan: "1/1", of: "your part of the task" });
  assert.match(refused(await tool("desktop", CHAT_E, main, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps }), "invalid_request").message, /split/);
  task = await read(made.id);
  assert.deepEqual(task.members?.map((member) => [member.handle, member.progress?.done, member.progress?.total, member.planBy]),
    [["taylor", 1, 3, "agent"], ["drew", 1, 1, "agent"]]);
  const listed = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT })).tasks.find((item) => item.id === made.id);
  assert.deepEqual(listed?.members?.map((member) => member.progress), [{ done: 1, total: 3, current: "Write the tool" }, { done: 1, total: 1 }]);

  // A sync of its part's CLI list replaces the member's; its clearing leaves the member's own.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: taylor.id, plan: null }] }] }));
  assert.deepEqual((await read(made.id)).members?.find((member) => member.handle === "taylor")?.plan, steps);
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: taylor.id, plan: [{ text: "CLI", status: "pending" }] }] }] }));
  const synced = (await read(made.id)).members?.find((member) => member.handle === "taylor");
  assert.deepEqual([synced?.plan, synced?.planBy], [[{ text: "CLI", status: "pending" }], undefined]);
  // Drew clears its part's plan.
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps: [] }));
  assert.equal((await read(made.id)).members?.find((member) => member.handle === "drew")?.plan, undefined);

  // The main session's own task, planned, then split: the task keeps no plan of its own (the lead cannot write one now).
  const own = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-3", title: "Lead's own", type: "Feature", assignee: "self" }));
  ok(await tool("desktop", CHAT_E, main, APP_TASKS_PLAN_TOOL, { taskId: own.id, steps }));
  assert.deepEqual((await read(own.id)).plan, steps);
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-4", taskId: own.id, addMember: { participantId: taylor.id, handle: taylor.handle } }));
  const ownSplit = await read(own.id);
  assert.deepEqual([ownSplit.assignee?.handle, ownSplit.members?.map((member) => member.handle), ownSplit.plan, ownSplit.progress], ["main", ["taylor"], undefined, undefined]);
});

const cli = [{ text: "CLI step", status: "in_progress" as const }];

/** A task of Taylor's in progress in CHAT_A, and how to read it. */
async function taylorsTask(context: Awaited<ReturnType<typeof setup>>, title: string) {
  const { desktopLink } = context;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: `make-${title.replace(/\s/g, "-")}`, project: PROJECT, chat: CHAT_A, title,
    type: "Feature", column: "In progress", assignee: taylor.id }));
  return { made, read };
}

test("a task the User moves to another chat with no new assignee keeps none of its plan (review 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { made, read } = await taylorsTask(context, "Moved on");
  ok(await context.desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, plan: cli }] }));
  ok(await context.desktopLink.tasks({ action: "update", requestId: "move-1", taskId: made.id, chat: CHAT_B }));
  const now = await read(made.id);
  assert.deepEqual([now.conversationId, now.assignee, now.plan, now.progress], [CHAT_B, undefined, undefined, undefined]);
});

test("a sync's clearing takes a plan an earlier assignee wrote, left by an earlier version: only the assignee's own stays (review 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { made } = await taylorsTask(context, "Left behind");
  const stored = () => execFileSync("sqlite3", [context.hubDb, `select coalesce(plan_json, 'null') from hub_tasks where id = '${made.id}';`]).toString().trim();
  execFileSync("sqlite3", [context.hubDb, `update hub_tasks set plan_json = '${JSON.stringify({ by: "agent", participantId: drew.id, steps })}' where id = '${made.id}';`]);
  ok(await context.desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, plan: null }] }));
  assert.equal(stored(), "null");
});

test("on the server, a CLI's list made before its member's own plan never covers it, nor a plan it cleared; one made after does: a task's and a part's (review 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const { made: task, read } = await taylorsTask(context, "Timed plans");
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }));
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli, planAt: BEFORE }] }));
  let now = await read(task.id);
  assert.deepEqual([now.plan, now.planBy, typeof now.planAt], [steps, "agent", "string"], "a list made before the write, synced late, leaves it");
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps: [] }));
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli, planAt: BEFORE }] }));
  now = await read(task.id);
  assert.deepEqual([now.plan, now.progress, now.planBy, typeof now.planAt], [undefined, undefined, undefined, "string"], "a cleared plan keeps an older list out");
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli, planAt: AFTER }] }));
  now = await read(task.id);
  assert.deepEqual([now.plan, now.planBy, now.planAt], [cli, undefined, undefined], "a list made after it takes its place");

  // A part of a split task, the same.
  const { made } = await ledSplit(context, "Timed parts");
  const part = async (handle: string) => (await read(made.id)).members?.find((member) => member.handle === handle);
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps }));
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: taylor.id, plan: cli, planAt: BEFORE }] }] }));
  assert.deepEqual((await part("taylor"))?.plan, steps);
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: taylor.id, plan: cli, planAt: AFTER }] }] }));
  assert.deepEqual([(await part("taylor"))?.plan, (await part("taylor"))?.planBy], [cli, undefined]);
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps: [] }));
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: drew.id, plan: cli, planAt: BEFORE }] }] }));
  assert.equal((await part("drew"))?.plan, undefined);
});

test("a task or a part in a done column takes no plan; its card's progress stays as it was (review 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const { made: task, read } = await taylorsTask(context, "Done work");
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, plan: cli }] }));
  ok(await desktopLink.tasks({ action: "update", requestId: "done-1", taskId: task.id, column: "Done" }));
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_PLAN_TOOL, { taskId: task.id, steps }), "invalid_request").message, /done column/);
  assert.deepEqual((await read(task.id)).plan, cli);
  const { made } = await ledSplit(context, "Done part");
  ok(await tool("desktop", CHAT_E, taylor, "app_tasks_update", { taskId: made.id, column: "Done" }));
  assert.match(refused(await tool("desktop", CHAT_E, taylor, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps }), "invalid_request").message, /done column/);
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps })); // a part still open takes one
});

test("a split task left unassigned by an earlier version, given to one of its members: its part's plan comes along (review 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  const { asMain, made } = await ledSplit(context, "Given to a part");
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_PLAN_TOOL, { taskId: made.id, steps: steps.slice(0, 2) }));
  execFileSync("sqlite3", [context.hubDb, `update hub_tasks set assignee_id = null, assignee_handle = null where id = '${made.id}';`]);
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-5", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  const task = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id }));
  assert.deepEqual([task.assignee?.handle, task.members?.map((member) => member.handle), task.plan, task.planBy], ["drew", ["taylor"], steps.slice(0, 2), "agent"]);
});
