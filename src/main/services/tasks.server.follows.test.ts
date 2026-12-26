import assert from "node:assert/strict";
import test from "node:test";
import type { TaskRecord } from "../../shared/tasks";
import { APP_TASKS_COMMENT_TOOL, APP_TASKS_CREATE_TOOL, APP_TASKS_SUBSCRIBE_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { CHAT_A, CHAT_B, drew, main, notices, ok, refused, setup, taylor, until } from "./test/tasksServer";

/**
 * A follower is woken only by what it chose (the User, 2026-12-03: "the
 * agent subscribes to a specific change, for example when it moves to done";
 * "don't forget comments, and it must be able to unsubscribe"): its moves to
 * the columns it named, and none, the answers to its own, or all comments.
 * The same real server, computer and cloud machine as tasks.server.test.ts.
 */

test("a follower names the columns that wake it: nothing named is Done only; sent again it replaces them; on: false stops; a wrong column is refused", async (t) => {
  const { tool, oldTool, desktopLink, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Release 1.12", type: "Feature", column: "In progress", assignee: "drew" }));
  const mine = async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id);
  const move = async (column: string) => ok(await oldTool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column, ...(column === "Blocked" ? { reason: "Waits for @main" } : {}) }));
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));

  // Nothing named: Done only, no comments.
  const followed = ok<{ subscribers: string[] }>(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true }));
  assert.deepEqual(followed.subscribers, ["@main (this chat): Done"]);
  await move("In review");
  await move("Blocked");
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "Waiting for the key." }));
  await quiet();
  assert.deepEqual(await mine(), [], "neither In review, Blocked nor a comment");

  // Named again: In review and Done, in the board's order, whatever the case.
  const again = ok<{ subscribers: string[] }>(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, columns: ["done", "In review"] }));
  assert.deepEqual(again.subscribers, ["@main (this chat): In review, Done"]);
  await move("In review");
  const reviewed = await until(mine, (found) => found.length === 1);
  assert.deepEqual([reviewed[0].metadata?.taskNotice?.column, reviewed[0].metadata?.taskNotice?.by], ["In review", "@drew"]);
  assert.match(reviewed[0].content, /you follow it \(app_tasks_subscribe with on: false stops it, or names other columns and comments\)/);
  await move("In progress");
  await quiet();
  assert.equal((await mine()).length, 1, "In progress was not named");

  // Refused: a column the board has not (its columns named), nothing at all, a wrong comments word.
  const wrong = refused(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, columns: ["Shipped"] }), "invalid_request");
  assert.match(wrong.message, /The board has no column "Shipped"; its columns: Backlog, In progress/);
  refused(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, columns: [], comments: "none" }), "invalid_request");
  refused(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, comments: "some" }), "invalid_request");
  // A refusal changes nothing it chose.
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => [item.handle, item.columns, item.comments]),
    [["main", ["In review", "Done"], "none"]]);

  // Stopped: nothing wakes it any more.
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: false }));
  await move("Done");
  await quiet();
  assert.equal((await mine()).length, 1);
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers, []);
});

test("comments wake a follower as it chose: all, or only the answers to its own; a comment's author hears the answers to it, keeping the columns it named", async (t) => {
  const { tool, desktopLink, page } = await setup(t);
  // In review: woken members' turns here end in errors (no CLI), which would move a task in the work column.
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Ping", type: "Bug", column: "In review", assignee: "drew" }));
  type Sent = { comment: { id: string }; told: string };
  const say = async (text: string, replyTo?: string) =>
    ok<Sent>(await tool("machine", CHAT_A, drew, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text, ...(replyTo ? { replyTo } : {}) }));
  const comments = async (participantId: string) =>
    (await notices(page, CHAT_B, participantId)).filter((message) => message.metadata?.taskNotice?.kind === "comment").map((message) => message.metadata?.taskNotice?.body);

  // Main follows Done only; then it comments: the answers to its comment reach it, Done still does.
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true }));
  const asked = ok<Sent>(await tool("desktop", CHAT_B, main, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "Which API?" }));
  assert.match(asked.told, /The answers to your comment reach you/);
  // Taylor (another chat) follows every comment.
  ok(await tool("desktop", CHAT_B, taylor, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, columns: [], comments: "all" }));
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => [item.handle, item.columns, item.comments]),
    [["main", ["Done"], "replies"], ["taylor", [], "all"]]);

  await say("Unrelated note.");
  await say("The v2 one.", asked.comment.id);
  await until(() => comments(taylor.id), (found) => found.length === 2);
  assert.deepEqual(await comments(main.id), ["The v2 one."], "only the answer to its own comment");
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Done" }));
  const done = await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.kind === "moved"), (found) => found.length === 1);
  assert.equal(done[0].metadata?.taskNotice?.column, "Done");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual((await notices(page, CHAT_B, taylor.id)).filter((message) => message.metadata?.taskNotice?.kind === "moved"), [], "taylor named no column");
  // Sent again naming nothing, a subscribe takes nothing away; naming comments, they replace its own.
  const mains = async () => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.find((item) => item.handle === "main");
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true }));
  assert.deepEqual([(await mains())?.columns, (await mains())?.comments], [["Done"], "replies"]);
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, comments: "none" }));
  assert.deepEqual([(await mains())?.columns, (await mains())?.comments], [["Done"], "none"]);
});

test("a follower from before the choice is woken as following meant then: blocked and done columns, every comment", async (t) => {
  const { tool, oldTool, desktopLink, page, tasks } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Old follower", type: "Feature", column: "In review", assignee: "drew" }));
  await (tasks as unknown as { run(sql: string): Promise<void> }).run(`insert into hub_task_subscriptions(task_id, conversation_id, participant_id, handle, at, by)
    values ('${task.id}', '${CHAT_B}', '${main.id}', 'main', '2026-12-01T09:00:00.000Z', 'User');`);
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => [item.handle, item.columns, item.comments]),
    [["main", ["Blocked", "Done"], "all"]]);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "Heads up." }));
  ok(await oldTool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked", reason: "Waits for @main" }));
  const told = await until(async () => (await notices(page, CHAT_B, main.id)).map((message) => message.metadata?.taskNotice?.kind), (kinds) => kinds.length === 2);
  assert.deepEqual(told.sort(), ["comment", "moved"]);
  // The User subscribing a member from the task: Done and every comment.
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: taylor.id } }));
  const added = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.find((item) => item.handle === "taylor");
  assert.deepEqual([added?.columns, added?.comments], [["Done"], "all"]);
  // Following again naming nothing keeps what following meant then.
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true }));
  const again = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.find((item) => item.handle === "main");
  assert.deepEqual([again?.columns, again?.comments], [["Blocked", "Done"], "all"]);
});

test("a task the app pauses, its assignee taking up other work, tells its followers of Paused, not that assignee; old column names still answer", async (t) => {
  const { tool, desktopLink, page } = await setup(t);
  const first = ok<{ id: string }>(await tool("machine", CHAT_A, drew, APP_TASKS_CREATE_TOOL, { title: "First job", type: "Feature", column: "In progress", assignee: "self" }));
  // Named by its name before the rename: the same column.
  const followed = ok<{ subscribers: string[] }>(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: first.id, on: true, columns: ["On hold"] }));
  assert.deepEqual(followed.subscribers, ["@main (this chat): Paused"]);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_SUBSCRIBE_TOOL, { taskId: first.id, on: true, columns: ["Paused"] }));
  // Drew takes up another task: the first goes to Paused by the app.
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_CREATE_TOOL, { title: "Second job", type: "Bug", column: "In progress", assignee: "self" }));
  const paused = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: first.id }));
  assert.deepEqual([paused.labels.column, paused.movedBy], ["Paused", "AccordAgents"]);
  const told = await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === first.id), (found) => found.length === 1);
  assert.deepEqual([told[0].metadata?.taskNotice?.column, told[0].metadata?.taskNotice?.by], ["Paused", "AccordAgents"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await notices(page, CHAT_A, drew.id), [], "not the member whose own move paused it");
  // A move by an old column name, too.
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: first.id, column: "Waiting to deploy" }));
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: first.id })).labels.column, "Waiting for delivery");

  // A member in two chats, following its task of one from the other: the pause its own move from either makes wakes it in neither.
  const there = ok<{ id: string }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_CREATE_TOOL, { title: "Taylor's task there", type: "Feature", column: "In progress", assignee: "self" }));
  const thereNext = ok<{ id: string }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_CREATE_TOOL, { title: "Taylor's next there", type: "Bug", column: "Backlog", assignee: "self" }));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_SUBSCRIBE_TOOL, { taskId: there.id, on: true, columns: ["Paused"] }));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: thereNext.id, column: "In progress" }));
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: there.id })).labels.column, "Paused");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual((await notices(page, CHAT_A, taylor.id)).filter((message) => message.metadata?.taskNotice?.taskId === there.id), [], "moved from its own chat");
  const elsewhere = ok<{ id: string }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_CREATE_TOOL, { title: "Taylor's other job", type: "Feature", column: "In progress", assignee: "self" }));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_SUBSCRIBE_TOOL, { taskId: elsewhere.id, on: true, columns: ["Paused"] }));
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: elsewhere.id, on: true, columns: ["Paused"] }));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Taylor's job here", type: "Bug", column: "In progress", assignee: "self" }));
  await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === elsewhere.id), (found) => found.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual((await notices(page, CHAT_A, taylor.id)).filter((message) => message.metadata?.taskNotice?.taskId === elsewhere.id), []);

  // The User starting another of its tasks pauses one it follows: that wakes it (the move was not its own).
  const mine = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Taylor's next", type: "Bug", column: "Backlog", assignee: "self" }));
  const followedHere = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: elsewhere.id }));
  ok(await desktopLink.tasks({ action: "update", taskId: elsewhere.id, requestId: "u-back", column: "In progress" }));
  assert.equal(followedHere.labels.column, "Paused");
  ok(await desktopLink.tasks({ action: "update", taskId: mine.id, requestId: "u-start", column: "In progress" }));
  const woken = await until(async () => (await notices(page, CHAT_A, taylor.id)).filter((message) => message.metadata?.taskNotice?.taskId === elsewhere.id),
    (found) => found.length === 1);
  assert.deepEqual([woken[0].metadata?.taskNotice?.column, woken[0].metadata?.taskNotice?.by], ["Paused", "AccordAgents"]);
});

test("a change and the pause it makes are written together, and a telling a server stop cut short is finished by the same change sent again, once", async (t) => {
  const { tool, desktopLink, machineLink, page, tasks } = await setup(t);
  const asDrew = { conversationId: CHAT_A, participantId: drew.id };
  const held = ok<{ id: string }>(await tool("machine", CHAT_A, drew, APP_TASKS_CREATE_TOOL, { title: "Held job", type: "Feature", column: "In progress", assignee: "self" }));
  const next = ok<{ id: string }>(await tool("machine", CHAT_A, drew, APP_TASKS_CREATE_TOOL, { title: "Next job", type: "Bug", column: "Backlog", assignee: "self" }));
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: held.id, on: true, columns: ["Paused"] }));
  const told = async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === held.id);
  const column = async (taskId: string) => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId })).labels.column;
  const store = tasks as unknown as { run(sql: string): Promise<void> };
  const run = store.run;
  t.after(() => { store.run = run; });
  const take = () => context(machineLink.tasks({ action: "update", ...asDrew, requestId: "m-take", taskId: next.id, column: "In progress" }));

  // Writing the change with its pause fails half way (the server stops): neither is kept.
  store.run = (sql: string) => run.call(tasks, sql.includes("Switched to") ? sql.replace(/commit;\s*$/, "select * from no_such_table; commit;") : sql);
  await take();
  assert.deepEqual([await column(next.id), await column(held.id)], ["Backlog", "In progress"]);
  // Sent again: the move and its pause, and the telling.
  store.run = run;
  ok(await take());
  assert.deepEqual([await column(next.id), await column(held.id)], ["In progress", "Paused"]);
  await until(told, (found) => found.length === 1);

  // The server stops after the pause, before the telling: sent again, told then, and once.
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: next.id, on: true, columns: ["Paused"] }));
  const toldNext = async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === next.id);
  const comments = (tasks as unknown as { comments: { moved: (...args: unknown[]) => Promise<void> } }).comments;
  const moved = comments.moved;
  t.after(() => { comments.moved = moved; });
  comments.moved = async () => { throw new Error("server stopped"); };
  const back = () => machineLink.tasks({ action: "update", ...asDrew, requestId: "m-back", taskId: held.id, column: "In progress" });
  ok(await back());
  assert.deepEqual([await column(held.id), await column(next.id)], ["In progress", "Paused"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await toldNext(), [], "the telling was cut short");
  comments.moved = moved;
  ok(await back());
  await until(toldNext, (found) => found.length === 1);
  ok(await back());
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual([(await toldNext()).length, (await told()).length], [1, 1], "told once");
});

/** A request whose answer is lost (it may fail): what it did stays. */
async function context(result: Promise<unknown>): Promise<unknown> {
  return result.catch((error: unknown) => error);
}
