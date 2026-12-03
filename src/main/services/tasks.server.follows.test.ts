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
  const { tool, desktopLink, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Release 1.12", type: "Feature", column: "In progress", assignee: "drew" }));
  const mine = async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id);
  const move = async (column: string) => ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column, ...(column === "Blocked" ? { reason: "Waits for @main" } : {}) }));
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
});

test("a follower from before the choice is woken as following meant then: blocked and done columns, every comment", async (t) => {
  const { tool, desktopLink, page, tasks } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Old follower", type: "Feature", column: "In review", assignee: "drew" }));
  await (tasks as unknown as { run(sql: string): Promise<void> }).run(`insert into hub_task_subscriptions(task_id, conversation_id, participant_id, handle, at, by)
    values ('${task.id}', '${CHAT_B}', '${main.id}', 'main', '2026-12-01T09:00:00.000Z', 'User');`);
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => [item.handle, item.columns, item.comments]),
    [["main", ["Blocked", "Done"], "all"]]);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "Heads up." }));
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked", reason: "Waits for @main" }));
  const told = await until(async () => (await notices(page, CHAT_B, main.id)).map((message) => message.metadata?.taskNotice?.kind), (kinds) => kinds.length === 2);
  assert.deepEqual(told.sort(), ["comment", "moved"]);
  // The User subscribing a member from the task: Done and every comment.
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: taylor.id } }));
  const added = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.find((item) => item.handle === "taylor");
  assert.deepEqual([added?.columns, added?.comments], [["Done"], "all"]);
});
