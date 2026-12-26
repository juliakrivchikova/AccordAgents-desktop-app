import assert from "node:assert/strict";
import test from "node:test";
import type { TaskLive, TaskRecord } from "../../shared/tasks";
import type { ChatMessage } from "../../shared/types";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { chatParts } from "./chat/test/chatParts";
import { CHAT_A, CHAT_B, PROJECT, chat, drew, main, notices, ok, save, setup, taylor, until } from "./test/tasksServer";

/**
 * A member waiting for an answer is blocked (the User, 2026-12-03): its task,
 * or its part of a split task, goes to Blocked while it waits and back to
 * the working column once it works again, whoever answered. The same real
 * server, computer and cloud machine as tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("a task whose assignee waits for an answer goes to Blocked and back once it works again, waking nobody; a Stop meanwhile puts it in Paused", async (t) => {
  const { tool, oldTool, desktopLink, desktopChat, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Fix the stop path", type: "Bug", column: "In progress", assignee: "self" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id }, columns: ["Blocked", "In progress"] }));
  const read = async (): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id }));
  const sync = async (live: TaskLive) => ok<{ updated: number }>(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, live }] }));
  const since = "2026-12-03T09:00:00.000Z";

  await sync({ state: "waiting", since });
  const blocked = await read();
  assert.deepEqual([blocked.labels.columnKind, blocked.columnNote, blocked.live?.state], ["blocked", "Waits for answer", "waiting"]);
  assert.deepEqual([blocked.history.at(-1)?.by, blocked.history.at(-1)?.text], ["AccordAgents", "Waits for answer: moved to Blocked"]);
  // The same wait synced again moves nothing.
  assert.equal((await sync({ state: "waiting", since })).updated, 0);
  assert.equal((await read()).version, blocked.version);
  // Nobody is woken for a wait, not even a follower of Blocked (the card wakes the main session itself).
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await notices(page, CHAT_B, main.id), []);
  // Still a task that waits, in the sidebar's count.
  assert.equal(ok<{ waiting: number }>(await desktopLink.tasks({ action: "head" })).waiting, 1);

  // Answered (by the User or the main session): it works again, back in progress.
  await sync({ state: "running", step: "Writing the fix", since });
  const back = await read();
  assert.deepEqual([back.labels.columnKind, back.columnNote, back.version], ["working", undefined, blocked.version + 1]);
  assert.equal(back.history.at(-1)?.text, "Answered: moved to In progress");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await notices(page, CHAT_B, main.id), [], "nor for its end");

  // Its turn ends after the answer before any sync saw it running: back in progress all the same.
  await sync({ state: "waiting", since });
  assert.equal((await read()).labels.columnKind, "blocked");
  await sync({ state: "idle", since });
  const ended = await read();
  assert.deepEqual([ended.labels.columnKind, ended.columnNote, ended.history.at(-1)?.text], ["working", undefined, "No longer waits: moved to In progress"]);

  // A task its member moved to Blocked itself stays there when it works again.
  ok(await oldTool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked", reason: "Needs the API key" }));
  await sync({ state: "idle", since });
  await sync({ state: "running", since });
  assert.equal((await read()).labels.columnKind, "blocked");
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "In progress" }));

  // It waits again and its turn is stopped meanwhile: Paused, as a Stop in progress does.
  await sync({ state: "waiting", since });
  assert.equal((await read()).labels.columnKind, "blocked");
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_A);
  const reply = { id: "reply-taylor", role: "participant", participantId: taylor.id, participantLabel: "@taylor", content: "", createdAt: since,
    status: "pending", metadata: { runId: "run-taylor" } } as unknown as ChatMessage;
  conversation.messages.push(reply);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  reply.status = "error";
  reply.content = "@taylor stopped by user.";
  reply.metadata = { ...reply.metadata, terminalReason: "user-stopped" };
  await save(desktopChat, conversation);
  const paused = await until(read, (found) => found.labels.columnKind === "paused");
  assert.deepEqual([paused.columnNote, paused.history.at(-1)?.text], ["Stopped by you", "Stopped by you: moved to Paused"]);
});

test("a member of a split task waiting for an answer moves only its part to Blocked, and back once it works again", async (t) => {
  const context = await setup(t);
  const { desktopLink } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split work", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  ok(await context.machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-1", taskId: made.id, column: "In progress" }));
  const part = (task: TaskRecord, handle: string) => task.members?.find((member) => member.handle === handle);
  const sync = async (state: TaskLive["state"]) => ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [
    { participantId: drew.id, live: { state, since: "2026-12-03T09:00:00.000Z" } }] }] }));

  await sync("waiting");
  let task = await read(made.id);
  assert.deepEqual([task.labels.column, part(task, "drew")?.columnName, part(task, "taylor")?.columnName], ["In progress", "Blocked", "In progress"]);
  assert.equal(task.history.at(-1)?.text, "Waits for answer: @drew's part moved to Blocked");
  await sync("running");
  task = await read(made.id);
  assert.equal(part(task, "drew")?.columnName, "In progress");
  assert.equal(task.history.at(-1)?.text, "Answered: @drew's part moved to In progress");

  // Its member moves its part on while it waits: the app leaves it there.
  await sync("waiting");
  ok(await context.machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-2", taskId: made.id, column: "In review" }));
  await sync("running");
  task = await read(made.id);
  assert.equal(part(task, "drew")?.columnName, "In review");
});

test("a task the app holds in Blocked for an answer is paused when its member takes up other work, and stays paused once answered; given to another, its wait is over", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const sync = async (taskId: string, live: TaskLive) => ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId, live }] }));
  const since = "2026-12-03T09:00:00.000Z";
  const held = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Held for an answer", type: "Bug", column: "In progress", assignee: "self" }));
  await sync(held.id, { state: "waiting", since });
  assert.equal((await read(held.id)).columnNote, "Waits for answer");
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Other work", type: "Bug", column: "In progress", assignee: "self" }));
  const paused = await read(held.id);
  assert.deepEqual([paused.labels.column, paused.columnNote], ["Paused", undefined]);
  await sync(held.id, { state: "running", since });
  assert.equal((await read(held.id)).labels.column, "Paused", "answered: it stays where the switch put it");

  // Held for Taylor's answer, then given to Drew: Taylor's wait is over, the task back at work, Drew's now.
  const given = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Given away", type: "Bug", column: "In progress", assignee: "self" }));
  await sync(given.id, { state: "waiting", since });
  ok(await desktopLink.tasks({ action: "update", taskId: given.id, requestId: "u-give", assignee: "drew" }));
  const reassigned = await read(given.id);
  assert.deepEqual([reassigned.labels.column, reassigned.columnNote, reassigned.assignee?.handle], ["In progress", undefined, "drew"]);
  assert.deepEqual(reassigned.history.slice(-2).map((entry) => entry.text).sort(), ["Assigned to @drew", "Moved to In progress"]);
  await sync(given.id, { state: "idle", since });
  assert.equal((await read(given.id)).labels.column, "In progress");

  // Held for Taylor's answer, then moved by the User to another chat: nobody there waits, it is back at work.
  const carried = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Carried away", type: "Bug", column: "In progress", assignee: "self" }));
  await sync(carried.id, { state: "waiting", since });
  ok(await desktopLink.tasks({ action: "update", taskId: carried.id, requestId: "u-carry", chat: CHAT_B }));
  const moved = await read(carried.id);
  assert.deepEqual([moved.conversationId, moved.labels.column, moved.columnNote, moved.assignee], [CHAT_B, "In progress", undefined, undefined]);
  assert.equal(moved.history.at(-1)?.text, "Moved to another chat; moved to In progress");
});

test("a task the app holds in Blocked for its assignee's answer, split by the main session, is back at work with that assignee's part, which its wait holds from then on", async (t) => {
  const context = await setup(t);
  const { desktopLink } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const since = "2026-12-03T09:00:00.000Z";
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Held, then split", type: "Feature",
    notes: "Work.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, live: { state: "waiting", since } }] }));
  assert.equal((await read(made.id)).columnNote, "Waits for answer");
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  const split = await read(made.id);
  const part = (task: TaskRecord, handle: string) => task.members?.find((member) => member.handle === handle);
  assert.deepEqual([split.labels.column, split.columnNote, split.assignee?.handle, part(split, "taylor")?.columnName], ["In progress", undefined, "main", "In progress"]);
  // Taylor still waits: its part is held; answered, back at work.
  const partSync = async (state: TaskLive["state"]) => ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [
    { participantId: taylor.id, live: { state, since: "2026-12-03T09:05:00.000Z" } }] }] }));
  await partSync("waiting");
  assert.deepEqual([part(await read(made.id), "taylor")?.columnName, part(await read(made.id), "taylor")?.heldForAnswer], ["Blocked", true]);
  await partSync("running");
  assert.equal(part(await read(made.id), "taylor")?.columnName, "In progress");
});
