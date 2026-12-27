import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { requestHash } from "../../hub/hubTasks";
import type { TaskRecord } from "../../shared/tasks";
import type { ChatParticipant } from "../../shared/types";
import { APP_TASKS_CREATE_TOOL, APP_TASKS_READ_TOOL, APP_TASKS_SUBSCRIBE_TOOL, APP_TASKS_UPDATE_TOOL } from "./appMcp";
import { CHAT_A, CHAT_B, PROJECT, chat, drew, main, notices, ok, refused, save, setup, taylor, until } from "./test/tasksServer";

/**
 * A task in Blocked says why (the User, 2026-12-03, on a card in Blocked
 * "with no hint why": "of course there must be a reason"). A member moving a
 * task, or its own part, to a blocked column gives a reason, which its card
 * shows until the next move; the User moving a card needs none. So a program
 * from before cards still does it (a machine not updated yet); one since
 * then blocks with cards (tasks.server.cards.test.ts). The same real server,
 * computer and cloud machine as tasks.server.test.ts.
 */

const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("a member moving its task to Blocked says why: refused without, shown until the next move, kept while it works, said again replaces it", async (t) => {
  const { tool, oldTool, desktopLink } = await setup(t);
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Deploy the hub", type: "Feature", column: "In progress", assignee: "self" }));
  const update = (member: ChatParticipant, change: Record<string, unknown>) => oldTool(member === drew ? "machine" : "desktop", CHAT_A, member, APP_TASKS_UPDATE_TOOL, { taskId: task.id, ...change });

  const missing = refused(await update(taylor, { column: "Blocked" }), "invalid_request");
  assert.match(missing.message, /Say why it is blocked: give reason/);
  assert.equal((await read(task.id)).labels.column, "In progress", "refused: not moved");
  ok(await update(taylor, { column: "Blocked", reason: "Needs the AWS key\nfrom the User" }));
  let blocked = await read(task.id);
  assert.deepEqual([blocked.labels.column, blocked.columnNote, blocked.history.at(-1)?.text], ["Blocked", "Needs the AWS key from the User", "Moved to Blocked: Needs the AWS key from the User"]);
  // Members read it on the task.
  assert.equal(ok<{ movedBecause?: string }>(await tool("machine", CHAT_A, drew, APP_TASKS_READ_TOOL, { taskId: task.id })).movedBecause, "Needs the AWS key from the User");
  // Its member working meanwhile (a running sync) keeps it: only its next move clears it.
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, live: { state: "running", since: new Date(Date.now() + 60_000).toISOString() } }] }));
  assert.equal((await read(task.id)).columnNote, "Needs the AWS key from the User");
  // Its column named again with no reason (a change of something else): not refused, the reason stays.
  ok(await update(taylor, { column: "Blocked", priority: "Minor", historyNote: "Lowered the priority" }));
  assert.deepEqual([(await read(task.id)).columnNote, (await read(task.id)).labels.column], ["Needs the AWS key from the User", "Blocked"], "nor does a history note replace it");
  // Said again in Blocked: it replaces the reason.
  ok(await update(taylor, { column: "Blocked", reason: "Waits for @main: which region" }));
  blocked = await read(task.id);
  assert.deepEqual([blocked.columnNote, blocked.history.at(-1)?.text], ["Waits for @main: which region", "Blocked: Waits for @main: which region"]);
  // A requestId used for one reason is not taken for another.
  ok(await desktopLink.tasks({ action: "update", conversationId: CHAT_A, participantId: taylor.id, requestId: "r-1", taskId: task.id, column: "Blocked", reason: "First" }));
  const reused = refused(await desktopLink.tasks({ action: "update", conversationId: CHAT_A, participantId: taylor.id, requestId: "r-1", taskId: task.id,
    column: "Blocked", reason: "Second" }), "invalid_request");
  assert.match(reused.message, /already used for another change/);
  assert.equal((await read(task.id)).columnNote, "First");
  // A program from before reasons gives its history note: taken as the reason.
  ok(await update(taylor, { column: "In progress" }));
  assert.equal((await read(task.id)).columnNote, undefined, "the next move clears it");
  ok(await update(taylor, { column: "Blocked", historyNote: "Waits for the review" }));
  assert.equal((await read(task.id)).columnNote, "Waits for the review");
  // The User moves a card herself: no reason needed, and none is kept.
  ok(await desktopLink.tasks({ action: "update", taskId: task.id, requestId: "u-1", column: "In progress" }));
  ok(await desktopLink.tasks({ action: "update", taskId: task.id, requestId: "u-2", column: "Blocked" }));
  assert.deepEqual([(await read(task.id)).labels.column, (await read(task.id)).columnNote], ["Blocked", undefined]);
  // Made in Blocked by a member: the same.
  refused(await oldTool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Blocked from the start", type: "Bug", column: "Blocked" }), "invalid_request");
  const made = ok<{ id: string }>(await oldTool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Blocked from the start", type: "Bug", column: "Blocked", reason: "Needs a repro" }));
  const madeRecord = await read(made.id);
  assert.deepEqual([madeRecord.columnNote, madeRecord.history[0]?.text], ["Needs a repro", "Created in Blocked: Needs a repro"]);
});

test("a member of a split task moving its part to Blocked says why; its part shows it until it moves on", async (t) => {
  const context = await setup(t);
  const { desktopLink, machineLink } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split work", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  const asDrew = (requestId: string, change: Record<string, unknown>) =>
    machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId, taskId: made.id, ...change });
  const drewPart = async () => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).members?.find((member) => member.handle === "drew");

  refused(await asDrew("m-1", { column: "Blocked" }), "invalid_request");
  ok(await asDrew("m-2", { column: "Blocked", reason: "Waits for @taylor's schema" }));
  assert.deepEqual([(await drewPart())?.columnName, (await drewPart())?.columnNote], ["Blocked", "Waits for @taylor's schema"]);
  // Its part's column named again with no reason: not refused, the reason stays.
  ok(await asDrew("m-2b", { column: "Blocked" }));
  assert.equal((await drewPart())?.columnNote, "Waits for @taylor's schema");
  const history = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: made.id })).history;
  assert.equal(history.at(-1)?.text, "@drew's part: Blocked (Waits for @taylor's schema)");
  ok(await asDrew("m-3", { column: "In progress" }));
  assert.deepEqual([(await drewPart())?.columnName, (await drewPart())?.columnNote], ["In progress", undefined]);
});

test("a change sent before reasons and members hashes as it did then, so its retry after the server updates is matched, not refused", () => {
  // The fields a request hashed before reasons and members (2026-12-02).
  const before = (request: Record<string, unknown>) => createHash("sha256").update(JSON.stringify([...["action", "taskId", "baseVersion", "title", "notes", "type",
    "priority", "column", "fields", "links", "addLinks", "assignee", "project", "chat", "historyNote", "columns", "types", "priorities", "typeReplacements",
    "startOpen", "id"].map((field) => [field, request[field] ?? null]), ["boardFields", null]])).digest("hex").slice(0, 32);
  const move = { action: "update", requestId: "r-1", taskId: "task-1", column: "Done", historyNote: "Shipped" };
  assert.equal(requestHash(move), before(move));
  assert.notEqual(requestHash({ ...move, column: "Blocked", reason: "Needs a key" }), requestHash({ ...move, column: "Blocked", reason: "Needs a review" }));
});

test("a reason given on a task, or a part, the app holds in Blocked for an answer makes it the member's: it stays when its member works again", async (t) => {
  const context = await setup(t);
  const { tool, oldTool, desktopLink, machineLink } = context;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Waits, then blocked", type: "Bug", column: "In progress", assignee: "self" }));
  const since = "2026-12-03T09:00:00.000Z";
  ok(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true, columns: ["Blocked"] }));
  const told = async () => (await notices(context.page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id);
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, live: { state: "waiting", since } }] }));
  assert.equal((await read(task.id)).columnNote, "Waits for answer");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await told(), [], "the app's wait wakes nobody");
  ok(await oldTool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked", reason: "Needs the AWS key" }));
  // Blocked for its own reason now: told as a move there.
  const blockedNotice = await until(told, (found) => found.length === 1);
  assert.deepEqual([blockedNotice[0].metadata?.taskNotice?.column, blockedNotice[0].metadata?.taskNotice?.by], ["Blocked", "@taylor"]);
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: task.id, live: { state: "running", since } }] }));
  const held = await read(task.id);
  assert.deepEqual([held.labels.column, held.columnNote], ["Blocked", "Needs the AWS key"]);

  // The same for a part of a split task.
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Split", type: "Feature",
    notes: "Two parts.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle }, addMember: { participantId: drew.id, handle: drew.handle } }));
  ok(await machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-1", taskId: made.id, column: "In progress" }));
  const partSync = (state: "waiting" | "running") => desktopLink.tasks({ action: "sync", entries: [{ taskId: made.id, members: [{ participantId: drew.id, live: { state, since } }] }] });
  ok(await partSync("waiting"));
  ok(await machineLink.tasks({ action: "update", conversationId: CHAT_E, participantId: drew.id, requestId: "m-2", taskId: made.id, column: "Blocked", reason: "Waits for @taylor's schema" }));
  ok(await partSync("running"));
  const part = (await read(made.id)).members?.find((member) => member.handle === "drew");
  assert.deepEqual([part?.columnName, part?.columnNote], ["Blocked", "Waits for @taylor's schema"]);
});

test("a task its assignee blocked with a reason, split by the main session: the reason goes with that assignee's part", async (t) => {
  const context = await setup(t);
  const { tool, oldTool, desktopLink } = context;
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, taylor, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(context.desktopChat, led);
  await until(async () => (await context.page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const asMain = { conversationId: CHAT_E, participantId: main.id };
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const made = ok<TaskRecord>(await desktopLink.tasks({ action: "create", ...asMain, requestId: "d-1", title: "Blocked, then split", type: "Feature",
    notes: "Work.", column: "In progress", assignee: { participantId: taylor.id, handle: taylor.handle } }));
  ok(await oldTool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "Blocked", reason: "Needs the AWS key" }));
  ok(await desktopLink.tasks({ action: "update", ...asMain, requestId: "d-2", taskId: made.id, addMember: { participantId: drew.id, handle: drew.handle } }));
  const split = await read(made.id);
  const part = split.members?.find((member) => member.handle === "taylor");
  assert.deepEqual([split.assignee?.handle, part?.columnName, part?.columnNote], ["main", "Blocked", "Needs the AWS key"]);
  // Back at work on its part: the task is too, its reason gone.
  ok(await tool("desktop", CHAT_E, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, column: "In progress" }));
  const resumed = await read(made.id);
  assert.deepEqual([resumed.labels.column, resumed.columnNote, resumed.members?.find((member) => member.handle === "taylor")?.columnNote], ["In progress", undefined, undefined]);
});
