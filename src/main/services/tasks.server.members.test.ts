import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import type { TaskListValue, TaskPlanStep, TaskRecord } from "../../shared/tasks";
import type { ChatMessage, ChatParticipant } from "../../shared/types";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_LIST_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { chatParts } from "./chat/test/chatParts";
import { CHAT_A, PROJECT, chat, drew, main, ok, refused, save, setup, taylor, until } from "./test/tasksServer";

/**
 * A task several members work on (the User, 2026-12-03): the chat's main
 * session leads it as its assignee, each member keeps its own part. The same
 * real server, computer and cloud machine as tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

async function ledChat(context: Awaited<ReturnType<typeof setup>>): Promise<void> {
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
}

test("a task given to a second member splits: the main session leads it, each member moves only its part, and its members are told of comments", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  // The main session gives it to Taylor, as a delegation does.
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Tasks with members", type: "Feature",
    notes: "What and why.", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In progress" }));
  // Only the main session gives a part.
  refused(await desktopLink.tasks({ action: "update", conversationId: CHAT_E, participantId: taylor.id, requestId: "t-1", taskId: made.id,
    addMember: { participantId: drew.id, handle: drew.handle } }), "invalid_request");
  // The same task to Drew: split.
  const split = ok<TaskRecord>(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id,
    addMember: { participantId: drew.id, handle: drew.handle }, historyNote: "Given to @drew: the server part" }));
  assert.equal(split.assignee?.handle, "main");
  assert.deepEqual(split.members?.map((member) => [member.handle, member.columnName]), [["taylor", "In progress"], ["drew", "Backlog"]]);
  assert.deepEqual(split.history.slice(-4).map((entry) => entry.text),
    ["@taylor works on a part", "Assigned to @main", "@drew works on a part", "Given to @drew: the server part"]);
  // Given again to a member it has: nothing changes.
  const again = ok<TaskRecord>(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-3", taskId: made.id, addMember: { participantId: taylor.id, handle: taylor.handle } }));
  assert.equal(again.version, split.version);

  // Taylor hands its part back: its part moves, the task stays.
  const handedBack = ok<Record<string, unknown>>(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In review" }));
  let task = await read(made.id);
  assert.deepEqual(handedBack, { id: made.id, version: task.version, column: "In progress", columnKind: "working", yourPart: "In review" });
  assert.equal(task.members?.find((member) => member.handle === "taylor")?.columnName, "In review");
  // The main session moves the task to Paused; Drew starting its part puts it back to work.
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-4", taskId: made.id, column: "Paused" }));
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In progress" }));
  task = await read(made.id);
  assert.deepEqual([task.labels.column, task.members?.find((member) => member.handle === "drew")?.columnName], ["In progress", "In progress"]);
  assert.deepEqual(task.history.slice(-2).map((entry) => `${entry.by} ${entry.text}`), ["@drew @drew's part: In progress", "@drew Moved to In progress"]);

  // A member finds the task as its own.
  const listed = ok<{ tasks: Array<{ id: string }> }>(await tool("machine", CHAT_E, drew, APP_TASKS_LIST_TOOL, { assignee: "drew" }));
  assert.deepEqual(listed.tasks.map((item) => item.id), [made.id]);

  // Each member's plan and live state come with a sync; a non-member's are not taken.
  const since = "2026-12-03T10:00:00.000Z";
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [
    { participantId: drew.id, plan: [{ text: "Store members", status: "in_progress" }], live: { state: "running", step: "Writing hubTasks", since } },
    { participantId: "99999999-9999-4999-8999-999999999999", live: { state: "running", since } }
  ] }] }));
  task = await read(made.id);
  const drewPart = task.members?.find((member) => member.handle === "drew");
  assert.deepEqual(drewPart?.plan, [{ text: "Store members", status: "in_progress" }]);
  assert.equal(drewPart?.live?.state, "running");
  assert.equal(task.members?.length, 2);
  const listedForUser = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT })).tasks.find((item) => item.id === made.id);
  assert.deepEqual(listedForUser?.members?.find((member) => member.handle === "drew")?.progress, { done: 0, total: 1, current: "Store members" });

  // The User's comment reaches both members and the main session leading it (its assignee).
  const told = ok<{ deliveries: Array<{ handle: string; outcome: string }> }>(await desktopLink.tasks({ action: "comment", taskId: made.id, body: "How is it going?", requestId: "c-1" }));
  assert.deepEqual(told.deliveries.map((item) => item.handle).sort(), ["drew", "main", "taylor"]);

  // Its main session leads it (the User, 2026-12-03): nobody gives it to another or leaves it unassigned; naming its lead again changes nothing.
  refused(await desktopLink.tasks({ action: "update", requestId: "u-1", taskId: made.id, assignee: drew.id }), "invalid_request");
  refused(await desktopLink.tasks({ action: "update", requestId: "u-2", taskId: made.id, assignee: null }), "invalid_request");
  refused(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-5", taskId: made.id, assignee: taylor.handle }), "invalid_request");
  const before = await read(made.id);
  ok(await desktopLink.tasks({ action: "update", requestId: "u-3", taskId: made.id, assignee: main.id, baseVersion: before.version, title: "Tasks with members, led" }));
  task = await read(made.id);
  assert.deepEqual([task.assignee?.handle, task.members?.map((member) => member.handle), task.title], ["main", ["taylor", "drew"], "Tasks with members, led"]);
  assert.equal(task.history.length, before.history.length + 1);
  // One left unassigned by an earlier version goes back to its main session, and to nobody else.
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", context.hubDb, `update hub_tasks set assignee_id = null, assignee_handle = null where id = '${made.id}';`]);
  refused(await desktopLink.tasks({ action: "update", requestId: "u-4", taskId: made.id, assignee: drew.id }), "invalid_request");
  ok(await desktopLink.tasks({ action: "update", requestId: "u-5", taskId: made.id, assignee: main.id }));
  task = await read(made.id);
  assert.deepEqual([task.assignee?.handle, task.members?.map((member) => member.handle)], ["main", ["taylor", "drew"]]);
});

test("a member's turn on its part, stopped, moves its part; the main session's own turn ending leaves a task its members work on", async (t) => {
  const context = await setup(t);
  const { desktopLink, machineLink, desktopChat } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split work", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  ok(await machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-1", taskId: made.id, column: "In progress" }));
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_E);
  // The main session's own reply, stopped: Drew still works on its part.
  const reply = { id: "reply-main", role: "participant", participantId: main.id, participantLabel: "@main", content: "", createdAt: "2026-12-03T09:05:00.000Z",
    status: "pending", metadata: { runId: "run-main" } } as unknown as ChatMessage;
  // Taylor's request on the task, running.
  const request = (target: ChatParticipant): ChatMessage => ({
    id: `request-${target.handle}`, role: "participant", participantId: main.id, participantLabel: "@main", content: "Do your part.", createdAt: "2026-12-03T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${target.handle}`, requesterParticipantId: main.id, requesterHandle: "main", status: "running", createdAt: "2026-12-03T09:00:00.000Z",
      updatedAt: "2026-12-03T09:00:00.000Z", items: [{ targetParticipantId: target.id, targetHandle: target.handle, prompt: "Do your part.", status: "running", taskId: made.id, taskPart: true,
        createdAt: "2026-12-03T09:00:00.000Z", updatedAt: "2026-12-03T09:00:00.000Z" }] } }
  } as unknown as ChatMessage);
  const asked = request(drew);
  conversation.messages.push(reply, asked);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  reply.status = "error";
  reply.content = "@main stopped by user.";
  reply.metadata = { ...reply.metadata, terminalReason: "user-stopped" };
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await read(made.id)).labels.column, "In progress", "its member still works on it");

  // Drew's turn on its part, stopped: its part goes to Paused, the task stays.
  const batch = asked.metadata!.participantRequest!;
  asked.metadata = { ...asked.metadata, participantRequest: { ...batch, status: "interrupted", items: batch.items.map((item) => ({ ...item, status: "interrupted", error: "Stopped by User." })) } };
  await save(desktopChat, conversation);
  const moved = await until(() => read(made.id), (task) => task.members?.find((member) => member.handle === "drew")?.columnName === "Paused");
  assert.equal(moved.labels.column, "In progress");
  assert.deepEqual([moved.history.at(-1)?.by, moved.history.at(-1)?.text], ["AccordAgents", "Stopped by you: @drew's part moved to Paused"]);

  // Taylor's turn on its part, failed: its part goes to Blocked, its row saying why.
  const taylors = request(taylor);
  conversation.messages.push(taylors);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const running = taylors.metadata!.participantRequest!;
  taylors.metadata = { ...taylors.metadata, participantRequest: { ...running, status: "failed", items: running.items.map((item) => ({ ...item, status: "failed", error: "@taylor: Codex exited with code 1." })) } };
  await save(desktopChat, conversation);
  const failed = await until(() => read(made.id), (task) => task.members?.find((member) => member.handle === "taylor")?.columnName === "Blocked");
  assert.equal(failed.members?.find((member) => member.handle === "taylor")?.columnNote, "CLI error");
});

test("a member removed from the chat no longer works on a part: its part cannot hold the task at work, nor do comments go to it", async (t) => {
  const context = await setup(t);
  const { desktopLink, machineLink, desktopChat } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split work", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  ok(await machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-1", taskId: made.id, column: "In progress" }));

  await desktopChat.removeParticipant({ conversationId: CHAT_E, participantId: drew.id });
  const after = await until(() => read(made.id), (task) => !task.members?.some((member) => member.handle === "drew"));
  assert.deepEqual([after.assignee?.handle, after.members?.map((member) => member.handle), after.column], ["main", ["taylor"], "in-progress"]);
  assert.deepEqual([after.history.at(-1)?.by, after.history.at(-1)?.text], ["AccordAgents", "@drew removed from the chat: no longer works on a part"]);
  const told = ok<{ deliveries: Array<{ handle: string }> }>(await desktopLink.tasks({ action: "comment", taskId: made.id, body: "Status?", requestId: "c-1" }));
  assert.deepEqual(told.deliveries.map((item) => item.handle).sort(), ["main", "taylor"]);
});

test("one task of a member at work at a time: taking up another puts its task or its part in Paused, saying why; the main session leading a split task does not hold it (the User, 2026-12-03)", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const give = async (requestId: string, title: string, to: ChatParticipant, extra: Record<string, unknown> = {}): Promise<TaskRecord> =>
    ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId, title, type: "Feature", notes: "What and why.", assignee: { participantId: to.id, handle: to.handle }, ...extra }));
  // A task Taylor works on, split with Drew, whose part is at work too.
  const split = await give("f-1", "Split work", taylor);
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: split.id, column: "In progress" }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "f-2", taskId: split.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_UPDATE_TOOL, { taskId: split.id, column: "In progress" }));
  const parts = async () => Object.fromEntries((await read(split.id)).members?.map((member) => [member.handle, member.columnName]) ?? []);
  assert.deepEqual(await parts(), { taylor: "In progress", drew: "In progress" });

  // Drew takes up a task of its own: its part goes to Paused, the task stays at work.
  const own = await give("f-3", "Drew's own work", drew);
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_UPDATE_TOOL, { taskId: own.id, column: "In progress" }));
  let task = await read(split.id);
  assert.deepEqual(await parts(), { taylor: "In progress", drew: "Paused" });
  assert.equal(task.labels.column, "In progress");
  assert.deepEqual([task.history.at(-1)?.by, task.history.at(-1)?.text], ["AccordAgents", "Switched to “Drew's own work”: @drew's part moved to Paused"]);

  // The User starts a task of Taylor's on the board: the same for Taylor's part.
  const next = await give("f-4", "Taylor's next work", taylor);
  ok(await desktopLink.tasks({ action: "update", requestId: "u-1", taskId: next.id, column: "In progress" }));
  assert.deepEqual(await parts(), { taylor: "Paused", drew: "Paused" });

  // The main session takes up work of its own: the split task it leads is its members', not its.
  const before = (await read(split.id)).version;
  await give("f-5", "Main's own work", main, { column: "In progress" });
  task = await read(split.id);
  assert.equal(task.version, before, "the task it leads is left as it is");
  // Taking up the same task again moves nothing else.
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_UPDATE_TOOL, { taskId: own.id, column: "In progress", historyNote: "Still at it" }));
  assert.equal((await read(own.id)).column, "in-progress");
  assert.equal((await read(next.id)).column, "in-progress", "Taylor's task is not Drew's");
});

test("a split task whose chat is archived goes back to the backlog, unassigned, its history naming the parts that end", async (t) => {
  const context = await setup(t);
  const { desktopLink, desktopChat } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split, then archived", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle }, addMember: { participantId: drew.id, handle: drew.handle } }));
  assert.deepEqual(made.members?.map((member) => member.handle).sort(), ["drew", "taylor"]);
  await desktopChat.setArchived({ conversationId: CHAT_E, archived: true });
  const back = await until(async () => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })), (task) => task.labels.column === "Backlog");
  assert.deepEqual([back.assignee, back.members ?? []], [undefined, []]);
  assert.match(back.history.at(-1)?.text ?? "", /^Chat archived: back in Backlog, unassigned; the parts of @(taylor|drew), @(taylor|drew) end$/);
});

test("the main session's turn that ends, stopped or failed, never moves a split task it leads: its members hold it", async (t) => {
  const context = await setup(t);
  const { desktopLink, desktopChat } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Led work", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle }, addMember: { participantId: drew.id, handle: drew.handle } }));
  assert.equal(made.labels.column, "In progress");
  // No part at work: Taylor's in review, Drew's not started.
  ok(await desktopLink.tasks({ action: "update", conversationId: CHAT_E, participantId: taylor.id, requestId: "t-1", taskId: made.id, column: "In review" }));
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).members?.map((member) => member.columnName).sort(), ["Backlog", "In review"]);
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_E);
  const reply = { id: "reply-main", role: "participant", participantId: main.id, participantLabel: "@main", content: "", createdAt: new Date().toISOString(),
    status: "pending", metadata: { runId: "run-main" } } as unknown as ChatMessage;
  conversation.messages.push(reply);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  reply.status = "error";
  reply.content = "@main stopped by user.";
  reply.metadata = { ...reply.metadata, terminalReason: "user-stopped" };
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).labels.column, "In progress");
});

test("split: its earlier assignee's plan goes with its part; given by the User, the task is split under the chat's main session, refused in a chat without one", async (t) => {
  const context = await setup(t);
  const { tool, desktopLink } = context;
  await ledChat(context);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Planned", type: "Feature",
    notes: "Work.", column: "In review", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  const plan: TaskPlanStep[] = [{ text: "Read the code", status: "completed" }, { text: "Fix it", status: "in_progress" }];
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, plan }] }));
  assert.deepEqual((await read(made.id)).plan, plan);
  // The User gives a part of it to Drew (no UI does yet; the server takes it): the main session leads it.
  const split = ok<TaskRecord>(await desktopLink.tasks({ action: "update", requestId: "u-1", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  assert.deepEqual([split.assignee?.handle, split.plan, split.members?.map((member) => [member.handle, member.plan])],
    ["main", undefined, [["taylor", plan], ["drew", undefined]]]);
  // A chat without a main session has nobody to lead it.
  const plain = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "No lead", type: "Bug", column: "In review", assignee: "self" }));
  refused(await desktopLink.tasks({ action: "update", requestId: "u-2", taskId: plain.id, addMember: { participantId: drew.id, handle: drew.handle } }), "invalid_request");
});
