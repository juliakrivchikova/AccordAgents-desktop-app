import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import type { HubChatPage } from "../../shared/hubOps";
import {
  TASK_SUBSCRIBERS_MAX, type TaskBoard, type TaskChangesValue, type TaskHeadValue, type TaskListValue, type TaskProjectsValue, type TaskRecord,
  type TaskResult, type TasksUpdatedEvent
} from "../../shared/tasks";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestItem, Conversation } from "../../shared/types";
import { HubOps } from "../../hub/hubOps";
import { HubServer } from "../../hub/hubServer";
import { HubTasks } from "../../hub/hubTasks";
import { changedBoard } from "../../hub/taskRows";
import { taskTurnEnds } from "../../hub/taskTurnEnds";
import {
  APP_TASKS_BOARD_TOOL, APP_TASKS_COMMENT_TOOL, APP_TASKS_CREATE_TOOL, APP_TASKS_LIST_TOOL, APP_TASKS_READ_TOOL, APP_TASKS_SUBSCRIBE_TOOL,
  APP_TASKS_UPDATE_TOOL
} from "./appMcp";
import { hubTurnRunId } from "../../shared/hubOps";
import { storedMessage } from "../../hub/hubOps/chatRecords";
import { ChatService } from "./chat";
import { chatParts } from "./chat/test/chatParts";
import { ChatSearchService } from "./chatSearch";
import { DesktopTasks } from "./desktopTasks";
import { DeviceIdentityService } from "./deviceIdentity";
import { signHubRequest } from "./hubAuth";
import { ServerChatLink } from "./serverChatLink";
import { StorageService } from "./storage";
import { callTaskTool } from "./taskTools";

/**
 * Tasks on the User's server: a real server, the computer and a cloud
 * machine each with its own database and link. Members' tool calls go
 * through the same function the App MCP tools use; the User's requests
 * through the computer's link, as her windows send them.
 */

const permissions = normalizeChatAgentPermissions(defaultChatAgentPermissions());
const main: ChatParticipant = { id: "00000000-0000-4000-8000-000000000001", handle: "main", roleConfigId: "generic-participant", kind: "claude-code", permissions };
const taylor: ChatParticipant = { id: "11111111-1111-4111-8111-111111111111", handle: "taylor", roleConfigId: "software-engineer", kind: "claude-code", permissions };
const drew: ChatParticipant = { id: "22222222-2222-4222-8222-222222222222", handle: "drew", roleConfigId: "software-engineer", kind: "codex-cli", homeMachineId: "box", permissions };

const CHAT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHAT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CHAT_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PROJECT = "/work/accord";

function trace(device: string, event: string, payload: Record<string, unknown>): void {
  if (process.env.ACCORD_TEST_TRACE) process.stderr.write(`${device} ${event} ${JSON.stringify(payload).slice(0, 300)}\n`);
}

function chatService(storage: StorageService, device: string): ChatService {
  const settings = {
    async getPublicSettings() {
      return { chatRoleConfigs: [], chatParticipantConfigs: [], providers: [{ kind: "claude-code", enabled: true }, { kind: "codex-cli", enabled: true }] };
    }
  };
  const cliRunner = { async detectAgents() { return []; }, async contextUsageForSession() { return undefined; }, async closeConversationSessions() { return undefined; } };
  const chat = new ChatService(storage as never, settings as never, cliRunner as never, { async write(event: string, payload: Record<string, unknown>) { trace(device, event, payload); } } as never);
  (chatParts(chat).chatHistory as unknown as { ensureHistoryFiles: () => Promise<string> }).ensureHistoryFiles = async () => tmpdir();
  return chat;
}

function chat(id: string, repoPath: string | undefined, participants: ChatParticipant[], title: string): Conversation {
  const at = "2026-12-02T08:00:00.000Z";
  return {
    id, title, kind: "chat", createdAt: at, updatedAt: at, findings: [], ...(repoPath ? { repoPath } : {}),
    messages: [{ id: `${id}-start`, role: "system", content: "Chat started.", createdAt: at, status: "done" }],
    metadata: { participants, participantSessions: [], running: false, warnings: [] }
  } as Conversation;
}

const save = (service: ChatService, conversation: Conversation) => (chatParts(service).store as unknown as { saveConversation(c: Conversation): Promise<void> }).saveConversation(conversation);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last: ${String(JSON.stringify(value)).slice(0, 3_000)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function ok<T>(result: unknown): T {
  const answer = result as TaskResult<T>;
  assert.ok(answer.ok, `expected success: ${JSON.stringify(answer)}`);
  return answer.value;
}

function refused(result: unknown, code: string): { message: string; current?: unknown } {
  const answer = result as TaskResult<unknown>;
  assert.equal(answer.ok, false, `expected refusal ${code}: ${JSON.stringify(answer)}`);
  assert.equal((answer as { error: { code: string } }).error.code, code, JSON.stringify(answer));
  return (answer as { error: { message: string; current?: unknown } }).error;
}

async function setup(t: test.TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-tasks-"));
  const desktopStorage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const desktopEvents = new DeviceIdentityService(desktopStorage);
  const desktopIdentity = await desktopEvents.getOrCreateDeviceIdentity();
  const machineStorage = new StorageService({ dbPath: path.join(dir, "machine.sqlite3") });
  const machineEvents = new DeviceIdentityService(machineStorage);
  const machineIdentity = await machineEvents.getOrCreateDeviceIdentity();
  const hubStorage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await hubStorage.init();
  await hubStorage.hub().setOwner({ deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, name: "Desktop", addedAt: new Date().toISOString() });
  await hubStorage.hub().replaceRoster([{ deviceId: machineIdentity.originId, publicKeyDerBase64: machineIdentity.publicKeyDerBase64, role: "machine", name: "Box",
    machineId: "box", addedAt: "" }], new Date().toISOString());
  const clock = { now: new Date("2026-12-02T09:00:00.000Z") };
  const ops = new HubOps(hubStorage, (event, payload) => trace("hub", event, payload));
  const tasks = new HubTasks(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now);
  tasks.followChats(ops);
  tasks.useNotices(ops);
  const server = new HubServer({ hubId: "hub-test", version: "test", storage: hubStorage, search: new ChatSearchService(hubStorage), vapidPublicKey: "BPUB", ops, tasks });
  const http = await server.listenHttp(0, "127.0.0.1");
  const hubUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const desktopChat = chatService(desktopStorage, "desktop");
  const machineChat = chatService(machineStorage, "machine");
  machineChat.setHostMachineId("box");
  const chats = [
    chat(CHAT_A, PROJECT, [main, taylor, drew], "Tasks and board"),
    chat(CHAT_B, PROJECT, [main, taylor], "Other chat, same project"),
    chat(CHAT_C, "/work/other", [taylor], "Another project"),
    chat(CHAT_D, undefined, [taylor], "No project")
  ];
  for (const conversation of chats) await save(desktopChat, conversation);

  const desktopLink = new ServerChatLink({
    storage: desktopStorage, chat: desktopChat, identity: () => desktopEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [{ id: "box", name: "Box" }],
    movesChats: true, log: (event, payload) => trace("desktop", event, payload)
  });
  const machineLink = new ServerChatLink({
    storage: machineStorage, chat: machineChat, identity: () => machineEvents.getOrCreateDeviceIdentity(),
    hubConfig: async () => ({ url: hubUrl }), machineNames: async () => [],
    movesChats: false, log: (event, payload) => trace("machine", event, payload)
  });
  t.after(async () => {
    await machineLink.stop();
    await desktopLink.stop();
    await server.close();
    await Promise.all([desktopChat.settleChatSaves(), machineChat.settleChatSaves()]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const page = async (conversationId: string): Promise<HubChatPage> => {
    const pathWithQuery = `/v3/chat?conversationId=${conversationId}`;
    const response = await fetch(`${hubUrl}${pathWithQuery}`, { headers: { authorization: signHubRequest(desktopIdentity, { method: "GET", pathWithQuery, body: "" }) } });
    return await response.json() as HubChatPage;
  };
  await desktopLink.start();
  for (const conversation of chats) await until(() => page(conversation.id), (current) => Boolean(current.messages?.length));
  await machineLink.start();
  await until(async () => (await machineLink.status())?.ready, (ready) => ready === true);

  /** One member's tool call, from the device it runs on (or another, to test refusals). */
  const tool = (device: "desktop" | "machine", conversationId: string, member: ChatParticipant, name: string, args: Record<string, unknown> = {}) =>
    callTaskTool(device === "desktop" ? desktopLink : machineLink, { conversationId, participantId: member.id }, name, args);
  /** The User's computer as the server knows it (a request of hers made
   *  without the link, to a HubTasks of its own: the server after a restart). */
  const owner = { deviceId: desktopIdentity.originId, publicKeyDerBase64: desktopIdentity.publicKeyDerBase64, role: "owner" as const, name: "Desktop", addedAt: "" };
  return { clock, tasks, desktopLink, machineLink, tool, hubUrl, desktopChat, page, hubStorage, ops, owner };
}

test("a member's task is on its chat's project board, seen and changed by that project's members on the computer and a machine alike", async (t) => {
  const { tool, desktopLink, machineLink } = await setup(t);
  const created = ok<{ id: string; column: string; chat: string; version: number }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, {
    title: "SQLite hangs on a large search", type: "bug", priority: "Critical", notes: "Found: a 6 MB response blocks storage.",
    links: [{ label: "Sentry D", url: "https://sentry.io/issues/D" }]
  }));
  // It lands in the backlog, in this chat, with the board's names.
  assert.equal(created.column, "Backlog");
  assert.equal(created.chat, "this chat");
  assert.equal(created.version, 1);

  // Another chat of the same project sees it (named by its chat); another project does not.
  const fromB = ok<{ tasks: Array<{ id: string; chat: string; type: string; priority: string }> }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_LIST_TOOL));
  assert.deepEqual(fromB.tasks.map((task) => [task.id, task.chat, task.type, task.priority]), [[created.id, "Tasks and board", "Bug", "Critical"]]);
  assert.deepEqual(ok<{ tasks: unknown[] }>(await tool("desktop", CHAT_C, taylor, APP_TASKS_LIST_TOOL)).tasks, []);
  refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_READ_TOOL, { taskId: created.id }), "not_found");
  // Only this chat's tasks.
  assert.deepEqual(ok<{ tasks: unknown[] }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_LIST_TOOL, { thisChat: true })).tasks, []);

  // The machine's member moves it and adds its PR; the computer cannot act for it.
  refused(await tool("desktop", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: created.id, column: "In review" }), "access_denied");
  const moved = ok<{ column: string; links: Array<{ label: string }>; history: Array<{ by: string; text: string }> }>(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, {
    taskId: created.id, column: "in review", addLinks: [{ label: "PR #412", url: "https://github.com/o/r/pull/412" }], assignee: "self"
  }));
  assert.equal(moved.column, "In review");
  assert.deepEqual(moved.links.map((link) => link.label), ["Sentry D", "PR #412"]);
  assert.deepEqual(moved.history.map((entry) => `${entry.by} ${entry.text}`), [
    "@taylor Created in Backlog", "@taylor Type: Bug", "@taylor Priority: Critical",
    "@drew Moved to In review", "@drew Link added: PR #412", "@drew Assigned to @drew"
  ]);

  // The User's own view of the project, through the computer.
  const list = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT }));
  assert.equal(list.tasks.length, 1);
  assert.equal(list.tasks[0].assignee?.handle, "drew");
  assert.equal(list.tasks[0].movedBy, "@drew");
  assert.equal(list.tasks[0].labels.columnKind, "other");
  assert.equal(list.tasks[0].chatTitle, "Tasks and board");
  // The machine is not the owner: it does not read every board, nor act for a member not in the chat.
  refused(await machineLink.tasks({ action: "list", project: PROJECT }), "access_denied");
  refused(await machineLink.tasks({ action: "list", conversationId: CHAT_C, participantId: drew.id }), "access_denied");
});

test("Start on the board: the User's backlog task gets a chat of its project, its main session and the first open column", async (t) => {
  const { desktopLink, machineLink } = await setup(t);
  const task = ok<TaskRecord>(await desktopLink.tasks({ action: "create", type: "feature", requestId: "board-new-1", project: PROJECT, title: "Board on the phone" }));
  assert.equal(task.labels.column, "Backlog");
  assert.equal(task.conversationId, undefined);
  // No chat yet: nobody to give it to.
  refused(await desktopLink.tasks({ action: "update", requestId: "early", taskId: task.id, assignee: { participantId: main.id, handle: main.handle } }), "invalid_request");
  // A chat of another project is not its chat.
  refused(await desktopLink.tasks({ action: "update", requestId: "other", taskId: task.id, chat: CHAT_C }), "invalid_request");
  // A member never moves a task to a chat, even its own.
  refused(await machineLink.tasks({ action: "update", conversationId: CHAT_A, participantId: drew.id, requestId: "member", taskId: task.id, chat: CHAT_A }), "access_denied");
  const started = ok<TaskRecord>(await desktopLink.tasks({
    action: "update", requestId: "start-1", taskId: task.id, chat: CHAT_B, startOpen: true, assignee: { participantId: main.id, handle: main.handle }
  }));
  assert.equal(started.conversationId, CHAT_B);
  assert.equal(started.labels.column, "In progress");
  assert.equal(started.assignee?.participantId, main.id);
  assert.deepEqual(started.history.slice(-3).map((entry) => entry.text), ["Started in a chat", "Moved to In progress", "Assigned to @main"]);
  // Moved on to a chat the server has not heard of yet (just made on her
  // computer): taken on her word, and its old chat's assignee leaves with it.
  const moved = ok<TaskRecord>(await desktopLink.tasks({ action: "update", requestId: "start-2", taskId: task.id, chat: "0f0e0d0c-aaaa-4bbb-8ccc-123456789abc" }));
  assert.equal(moved.conversationId, "0f0e0d0c-aaaa-4bbb-8ccc-123456789abc");
  assert.equal(moved.assignee, undefined);
  assert.equal(moved.history[moved.history.length - 1].text, "Moved to another chat");
});

test("rewrites need the version read; retries change nothing twice; limits are kept", async (t) => {
  const { tool } = await setup(t);
  const task = ok<{ id: string; version: number }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Board on the phone", requestId: "create-1" }));
  // The same create sent again: the same task.
  assert.equal(ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Board on the phone", requestId: "create-1" })).id, task.id);
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Something else", requestId: "create-1" }), "invalid_request");
  // Another member's requestId is its own.
  assert.notEqual(ok<{ id: string }>(await tool("desktop", CHAT_A, main, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Board on the phone", requestId: "create-1" })).id, task.id);

  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, notes: "No version" }), "invalid_request");
  const changed = ok<{ version: number; notes: string; history: unknown[] }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, {
    taskId: task.id, baseVersion: task.version, notes: "Columns as swipeable pages.", requestId: "notes-1"
  }));
  assert.equal(changed.version, 2);
  // The same change again (its answer was lost): no new version, no second history line.
  const again = ok<{ version: number; history: unknown[] }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, {
    taskId: task.id, baseVersion: task.version, notes: "Columns as swipeable pages.", requestId: "notes-1"
  }));
  assert.equal(again.version, 2);
  assert.equal(again.history.length, changed.history.length);
  const stale = refused(await tool("desktop", CHAT_A, main, APP_TASKS_UPDATE_TOOL, { taskId: task.id, baseVersion: 1, notes: "Overwrite" }), "conflict");
  assert.equal((stale.current as { notes: string }).notes, "Columns as swipeable pages.");
  // A move needs no version; an unchanged value is no change.
  assert.equal(ok<{ version: number }>(await tool("desktop", CHAT_A, main, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Backlog" })).version, 2);

  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "x".repeat(201) }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, baseVersion: 2, notes: "x".repeat(20_001) }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, addLinks: [{ label: "x", url: "javascript:alert(1)" }] }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Nowhere" }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, assignee: "nobody" }), "invalid_request");
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, type: "Epic" }), "invalid_request");
});

test("every task has a type of its board: a new one without it is refused, its priority is Major unless named, its type is never cleared", async (t) => {
  const { tool, desktopLink } = await setup(t);
  // The User, 2026-12-02: the agent picks one of the project's types.
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "No type" }), "invalid_request").message,
    /needs a type: one of Bug, Feature, Analysis/);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Epic", type: "Epic" }), "invalid_request").message, /no type "Epic"/);
  assert.match(refused(await desktopLink.tasks({ action: "create", requestId: "untyped", project: PROJECT, title: "From the board" }), "invalid_request").message, /needs a type/);
  const made = ok<{ id: string; type: string; priority: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Typed", type: "analysis" }));
  assert.deepEqual([made.type, made.priority], ["Analysis", "Major"]);
  const named = ok<{ priority: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Urgent", type: "Bug", priority: "Critical" }));
  assert.equal(named.priority, "Critical");
  // "No priority" picked on purpose stays so.
  const plain = ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: "no-priority", project: PROJECT, title: "Plain", type: "bug", priority: null }));
  assert.equal(plain.priority, undefined);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, type: "" }), "invalid_request").message, /keeps a type/);
  assert.equal(ok<{ type: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: made.id, type: "Feature" })).type, "Feature");
  // The types its tasks have stay on the board; a board with no types left takes tasks without one.
  const board = ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL));
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: board.version, change: { types: [] } }), "invalid_request").message,
    /^Types "Bug" \(2 tasks\), "Feature" \(1 task\) are used by tasks, and every task keeps a type: keep a type for them to move to\.$/);
  ok(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { types: [] } }));
  const untyped = ok<{ type?: string; priority: string }>(await tool("desktop", CHAT_C, taylor, APP_TASKS_CREATE_TOOL, { title: "Anything" }));
  assert.deepEqual([untyped.type, untyped.priority], [undefined, "Major"]);
});

test("an assignee removed from its chat, or the chat archived, sends its task in the work column back to the backlog, unassigned; other columns stay", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  const make = async (title: string, column: string, assignee: string): Promise<string> =>
    ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title, type: "Bug", column, assignee })).id;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const drewsWork = await make("Drew's work", "In progress", "drew");
  const drewsReview = await make("Drew's review", "In review", "drew");
  const taylorsWork = await make("Taylor's work", "In progress", "self");
  // A member the main session has just added: its task can reach the server
  // before the chat's copy there lists it. A change that does not list it
  // yet has not removed it.
  const newbiesWork = ok<TaskRecord>(await desktopLink.tasks({ action: "create", requestId: "newbie", chat: CHAT_A, title: "Newbie's work", type: "bug",
    column: "In progress", assignee: { participantId: "newbie-1", handle: "newbie" } })).id;

  // The User, 2026-12-02: a removed member's task is no longer In progress.
  await desktopChat.removeParticipant({ conversationId: CHAT_A, participantId: drew.id });
  const back = await until(() => read(drewsWork), (task) => task.column === "backlog");
  assert.equal(back.assignee, undefined);
  assert.equal(back.live, undefined);
  assert.match(back.history.at(-1)?.text ?? "", /^Assignee @drew removed from the chat: back in Backlog$/);
  assert.equal(back.history.at(-1)?.by, "AccordAgents");
  const review = await read(drewsReview);
  assert.deepEqual([review.column, review.assignee?.handle], ["in-review", "drew"], "a task in another column stays, its assignee named");
  assert.equal((await read(taylorsWork)).column, "in-progress", "a member still in the chat keeps its task");
  const newbies = await read(newbiesWork);
  assert.deepEqual([newbies.column, newbies.assignee?.handle], ["in-progress", "newbie"], "a member not in the server's copy yet was not removed by this change");

  // An archived chat: nobody works on its tasks any more.
  await desktopChat.setArchived({ conversationId: CHAT_A, archived: true });
  const archived = await until(() => read(taylorsWork), (task) => task.column === "backlog");
  assert.equal(archived.assignee, undefined);
  assert.match(archived.history.at(-1)?.text ?? "", /^Chat archived: back in Backlog, unassigned$/);
  assert.equal((await read(drewsReview)).column, "in-review");
  // Unarchived: nothing goes back.
  await desktopChat.setArchived({ conversationId: CHAT_A, archived: false });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual([(await read(taylorsWork)).column, (await read(drewsWork)).column], ["backlog", "backlog"]);
});

test("a stopped, failed or cut-off turn on a task in the work column moves it: On hold after a Stop, Blocked with the reason otherwise (the User, 2026-12-02)", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  const make = async (title: string, column: string, member: ChatParticipant): Promise<string> =>
    ok<{ id: string }>(await tool(member === drew ? "machine" : "desktop", CHAT_A, member, APP_TASKS_CREATE_TOOL, { title, type: "Bug", column, assignee: "self" })).id;
  const read = async (taskId: string): Promise<TaskRecord> => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  const stopped = await make("Stopped work", "In progress", taylor);
  const limited = await make("Limited work", "In progress", taylor);
  const quit = await make("Work a quit cut", "In progress", drew);
  const cut = await make("Work cut for a message", "In progress", taylor);
  const reviewed = await make("Work in review", "In review", taylor);
  // The main session's requests to them, one per task, running.
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_A);
  const request = (taskId: string, target: ChatParticipant): ChatMessage => ({
    id: `request-${taskId}`, role: "participant", participantId: main.id, participantLabel: "@main", content: "Do it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${taskId}`, requesterParticipantId: main.id, requesterHandle: "main", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [{ targetParticipantId: target.id, targetHandle: target.handle, prompt: "Do it.", status: "running", taskId,
        createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" }] } }
  } as unknown as ChatMessage);
  const requests = [request(stopped, taylor), request(limited, taylor), request(quit, drew), request(cut, taylor), request(reviewed, taylor)];
  conversation.messages.push(...requests);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const end = (message: ChatMessage, status: ChatParticipantRequestItem["status"], error: string) => {
    const batch = message.metadata!.participantRequest!;
    message.metadata = { ...message.metadata, participantRequest: { ...batch, status, items: batch.items.map((item) => ({ ...item, status, error })) } };
  };
  end(requests[0], "interrupted", "Stopped by User.");
  end(requests[1], "failed", "@taylor: You've hit your session limit · resets 3pm (Europe/Nicosia)");
  end(requests[2], "interrupted", "Request was interrupted before completion.");
  end(requests[3], "interrupted", "Interrupted before it finished: the member was sent a message to take now (by the User, or a request delivered now).");
  end(requests[4], "failed", "@taylor: Claude Code exited with code 1.");
  await save(desktopChat, conversation);

  const onHold = await until(() => read(stopped), (task) => task.column === "on-hold");
  assert.equal(onHold.columnNote, "Stopped by you");
  assert.equal(onHold.movedBy, "AccordAgents");
  assert.deepEqual([onHold.history.at(-1)?.by, onHold.history.at(-1)?.text], ["AccordAgents", "Stopped by you: moved to On hold"]);
  const blocked = await until(() => read(limited), (task) => task.column === "blocked");
  assert.equal(blocked.columnNote, "Usage limit until 3pm (Europe/Nicosia)");
  // A machine member's turn cut by a quit or a restart: Blocked, Interrupted.
  const interrupted = await until(() => read(quit), (task) => task.column === "blocked");
  assert.equal(interrupted.columnNote, "Interrupted");
  assert.equal(interrupted.assignee?.handle, "drew", "its assignee keeps it");
  // Cut for a message to take now (its member goes on), or in another column: where it was.
  assert.equal((await read(cut)).column, "in-progress");
  assert.equal((await read(reviewed)).column, "in-review");

  // A turn of its own (the User's message to it), stopped: the same, by its reply.
  const own = await make("Work asked in the chat", "In progress", taylor);
  const elsewhere = await make("Work of a member busy in another turn", "In progress", drew);
  const replyOf = (id: string, member: ChatParticipant): ChatMessage => ({ id, role: "participant", participantId: member.id, participantLabel: `@${member.handle}`,
    content: "", createdAt: "2026-12-02T09:05:00.000Z", status: "pending", metadata: { runId: `run-${id}` } } as unknown as ChatMessage);
  const replies = [replyOf("reply-own", taylor), replyOf("reply-drew-1", drew), replyOf("reply-drew-2", drew)];
  conversation.messages.push(...replies);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  for (const reply of replies.slice(0, 2)) {
    reply.status = "error";
    reply.content = `@${reply.participantLabel?.slice(1)} stopped by user.`;
    reply.metadata = { ...reply.metadata, terminalReason: "user-stopped" };
  }
  await save(desktopChat, conversation);
  const ownStopped = await until(() => read(own), (task) => task.column === "on-hold");
  assert.deepEqual([ownStopped.columnNote, ownStopped.history.at(-1)?.text], ["Stopped by you", "Stopped by you: moved to On hold"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await read(elsewhere)).column, "in-progress", "another turn of its member still runs: it works on");

  // The assignee moves it on: the app's reason goes with the move.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: stopped, column: "In progress" }));
  const taken = await read(stopped);
  assert.deepEqual([taken.column, taken.columnNote, taken.movedBy], ["in-progress", undefined, "@taylor"]);

  // Background work that stopped without finishing stays on the task until
  // it moves (TaskSync keeps it; the server clears it with the move).
  const stoppedLive = { state: "background-stopped" as const, backgroundLabels: ["npm run soak"], since: "2026-12-02T09:10:00.000Z" };
  ok(await desktopLink.tasks({ action: "sync", entries: [{ taskId: reviewed, live: stoppedLive }] }));
  assert.deepEqual((await read(reviewed)).live, stoppedLive);
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: reviewed, column: "In progress" }));
  assert.equal((await read(reviewed)).live, undefined, "moved: over");
});

test("column kinds: a board stored with \"open\" columns reads In progress as Working, On hold as Paused, the rest Other; one Working, Paused and Backlog column at most; with no Paused column a Stop leaves the task where it is, saying why", async (t) => {
  const { tool, desktopLink, desktopChat } = await setup(t);
  // A change from a client of before the kinds: "open" is taken as a stored board's.
  const legacy = ok<TaskBoard>(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { columns: [
    { name: "Backlog", kind: "backlog" }, { id: "in-progress", name: "Doing", kind: "open" }, { name: "Auto review", kind: "open" },
    { name: "External review", kind: "open" }, { name: "Blocked", kind: "blocked" }, { name: "Done", kind: "done" }
  ] } }));
  assert.deepEqual(legacy.columns.map((column) => `${column.name}: ${column.kind}`),
    ["Backlog: backlog", "Doing: working", "Auto review: other", "External review: other", "Blocked: blocked", "Done: done"]);
  const second = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: [
    ...legacy.columns, { name: "Also doing", kind: "working" }
  ] } }), "invalid_request");
  assert.match(second.message, /one working column at most; "Also doing" is a second one/);
  // Its last Done (or Backlog, or Working) column stays: removing it would reopen its tasks.
  const noDone = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: legacy.columns.filter((column) => column.kind !== "done") } }), "invalid_request");
  assert.equal(noDone.message, "A board keeps a Done column (finished tasks are there): keep one, or give another column that kind.");
  const rekinded = refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: legacy.columns.map((column) => column.kind === "working" ? { ...column, kind: "other" } : column) } }), "invalid_request");
  assert.match(rekinded.message, /^A board keeps a Working column \(tasks being worked on are there\)/);
  // A board stored without one of them (before this rule) is taken as it is.
  const stored = { ...legacy, columns: legacy.columns.filter((column) => column.kind !== "done") };
  const kept = changedBoard(stored, { columns: [...stored.columns, { name: "Shipped", kind: "other" }] });
  assert.ok(!("error" in kept), "error" in kept ? kept.error : "");
  // The member works in Doing; its Stop finds no Paused column on this board.
  const taskId = ok<{ id: string }>(await tool("desktop", CHAT_C, taylor, APP_TASKS_CREATE_TOOL, { title: "Parked review", type: "Bug", column: "Doing", assignee: "self" })).id;
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_C);
  const request = {
    id: `request-${taskId}`, role: "participant", participantId: taylor.id, participantLabel: "@taylor", content: "Do it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${taskId}`, requesterParticipantId: taylor.id, requesterHandle: "taylor", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [{ targetParticipantId: taylor.id, targetHandle: "taylor", prompt: "Do it.", status: "running", taskId,
        createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" }] } }
  } as unknown as ChatMessage;
  conversation.messages.push(request);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  // The computer says its turn runs on it.
  const syncLive = (state: "running" | "idle", since: number | string) =>
    desktopLink.tasks({ action: "sync", entries: [{ taskId, live: { state, since: new Date(since).toISOString() } }] });
  ok(await syncLive("running", "2026-12-02T09:00:00.000Z"));
  const batch = request.metadata!.participantRequest!;
  request.metadata = { ...request.metadata, participantRequest: { ...batch, status: "interrupted", items: batch.items.map((item) => ({ ...item, status: "interrupted", error: "Stopped by User." })) } };
  await save(desktopChat, conversation);
  const stayed = await until(() => desktopLink.tasks({ action: "read", taskId }).then((result) => ok<TaskRecord>(result)), (task) => task.columnNote === "Stopped by you");
  assert.equal(stayed.column, "in-progress", "no Paused column: it stays");
  assert.equal(stayed.history.at(-1)?.text, "Stopped by you: stays in Doing (the board has no Paused column)");
  // Its member works on it again: a running state after one that was not
  // (the computer saw the turn end), or one begun after the note, clears it;
  // the stopped turn's state, sent late, does not.
  const noteAt = Date.parse(stayed.history.at(-1)!.at);
  const synced = async (state: "running" | "idle", since: number) => {
    ok(await syncLive(state, since));
    return ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId })).columnNote;
  };
  assert.equal(await synced("running", noteAt - 60_000), "Stopped by you", "the stopped turn's state, sent late");
  assert.equal(await synced("idle", noteAt - 30_000), "Stopped by you", "its turn ended, on a clock behind the server's");
  assert.equal(await synced("running", noteAt - 20_000), undefined, "its next turn, on that clock");
  // A task the member parked in the project's own column (Other) is never moved by the app.
  ok(await tool("desktop", CHAT_C, taylor, APP_TASKS_UPDATE_TOOL, { taskId, column: "Auto review" }));
  const parked = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId }));
  assert.deepEqual([parked.column, parked.columnNote, parked.labels.columnKind], ["auto-review", undefined, "other"]);
});

test("which request ends move a task, and why its card says so", () => {
  const item = (status: ChatParticipantRequestItem["status"], error?: string): ChatParticipantRequestItem =>
    ({ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "Do it.", status, taskId: "task-1", createdAt: "", updatedAt: "", ...(error ? { error } : {}) }) as ChatParticipantRequestItem;
  const message = (...items: ChatParticipantRequestItem[]) => ({ metadata: { participantRequest: { items } } }) as unknown as ChatMessage;
  const ends = (before: ChatParticipantRequestItem, after: ChatParticipantRequestItem) => taskTurnEnds(message(before), message(after)).map((end) => `${end.to}: ${end.note}`);
  assert.deepEqual(ends(item("running"), item("interrupted", "Stopped by User.")), ["paused: Stopped by you"]);
  assert.deepEqual(ends(item("running"), item("interrupted", "Request was interrupted before completion.")), ["blocked: Interrupted"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Claude AI usage limit reached|1764680400")), ["blocked: Usage limit"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: You've hit your usage limit. Try again in 2 hours.")), ["blocked: Usage limit · resets in 2 hours"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Claude Code timed out after 24h.")), ["blocked: Timed out"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora did not start on this request.")), ["blocked: Did not start"]);
  assert.deepEqual(ends(item("running"), item("failed", "@nora: Codex exited with code 1.")), ["blocked: CLI error"]);
  // A failed item holds its reply's whole text: only its end says why.
  assert.deepEqual(ends(item("running"), item("failed", `The API quota is 100/min, I'll try again in the next step. ${"Work. ".repeat(120)}@nora: Codex exited with code 1.`)), ["blocked: CLI error"]);
  // Not an end of the member's work on it: withdrawn, cut for a message
  // taken now, archived (followChats moves those), answered, or already ended.
  assert.deepEqual(ends(item("pending_approval"), item("interrupted", "Withdrawn by its requester before the member started on it.")), []);
  assert.deepEqual(ends(item("running"), item("interrupted", "Interrupted: the chat was archived.")), []);
  assert.deepEqual(ends(item("running"), item("answered")), []);
  assert.deepEqual(ends(item("failed", "x"), item("failed", "x")), []);
  assert.deepEqual(taskTurnEnds(undefined, message(item("failed", "x"))), [], "a request first seen ended moves nothing");
  // A request given without a task: its member's tasks in the chat, once its turn on it ran.
  const plain = (status: ChatParticipantRequestItem["status"], error?: string, replyMessageId?: string) =>
    ({ ...item(status, error), taskId: undefined, ...(replyMessageId ? { replyMessageId } : {}) }) as ChatParticipantRequestItem;
  assert.deepEqual(taskTurnEnds(message(plain("running")), message(plain("interrupted", "Stopped by User.", "reply-1"))),
    [{ participantId: "nora-id", to: "paused", note: "Stopped by you" }]);
  assert.deepEqual(taskTurnEnds(message(plain("running")), message(plain("failed", "@nora did not start on this request."))), [], "it did not run");
  assert.deepEqual(taskTurnEnds(message(plain("pending_approval")), message(plain("interrupted", "Stopped by User.", "reply-1"))), []);

  // A member's own turn (the User's message to it, its follow-up): its reply's end says how it ended.
  const reply = (status: ChatMessage["status"], content = "", metadata: ChatMessage["metadata"] = {}): ChatMessage =>
    ({ id: "reply-2", role: "participant", participantId: "nora-id", content, createdAt: "", status, metadata }) as ChatMessage;
  const replyEnds = (after: ChatMessage, messages?: ChatMessage[]) => taskTurnEnds(reply("pending"), after, messages).map((end) => `${end.taskId ?? "its tasks"} ${end.to}: ${end.note}`);
  assert.deepEqual(replyEnds(reply("error", "@nora stopped by user.", { terminalReason: "user-stopped" })), ["its tasks paused: Stopped by you"]);
  assert.deepEqual(replyEnds(reply("error", "Interrupted before completion.", { staleRunRecovery: { runId: "r", at: "" } })), ["its tasks blocked: Interrupted"]);
  assert.deepEqual(replyEnds(reply("error", "Half of it written.\n\nClaude Code: You've hit your usage limit · resets 6pm")), ["its tasks blocked: Usage limit until 6pm"]);
  assert.deepEqual(replyEnds(reply("error", "Claude Code exited with code 1.")), ["its tasks blocked: CLI error"]);
  assert.deepEqual(replyEnds(reply("done", "All done.")), [], "a turn that ended well: its member moves its task");
  assert.deepEqual(replyEnds(reply("error", "x", { requestAnswer: { requestMessageId: "r", state: "ended", reason: "stopped" } })), [], "a request's: its item says");
  assert.deepEqual(replyEnds(reply("error", "x", { requestAnswer: { requestMessageId: "r", state: "follow-up" }, terminalReason: "user-stopped" })), ["its tasks paused: Stopped by you"]);
  assert.deepEqual(replyEnds(reply("error", "x", { terminalReason: "stop-unconfirmed" })), [], "its machine may still run it");
  assert.deepEqual(replyEnds(reply("error", "x", { turnContinues: true, terminalReason: "user-stopped" })), [], "its turn goes on in another reply");
  assert.deepEqual(replyEnds(reply("error", "@nora was interrupted: the chat was archived.", { terminalReason: "user-stopped" })), [], "archived: back to the backlog");
  assert.deepEqual(replyEnds(reply("error", "Half of it.\n\nInterrupted: the chat was archived.", { terminalReason: "user-stopped" })), []);
  // Another turn of the member still runs in the chat: it works on.
  const running = { ...reply("pending"), id: "reply-3" } as ChatMessage;
  assert.deepEqual(replyEnds(reply("error", "x", { terminalReason: "user-stopped" }), [running]), []);
  assert.deepEqual(taskTurnEnds(message(item("running")), message(item("interrupted", "Stopped by User.")), [running]), []);
});

test("the board is the project's: columns, types, priorities and fields change by tool, tasks follow", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const board = ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL));
  assert.equal(board.version, 0);
  assert.deepEqual(board.columns.map((column) => column.name), ["Backlog", "In progress", "In review", "Blocked", "On hold", "Waiting to deploy", "Done"]);
  // The kind is the contract (@main, 2026-12-02): agents move by meaning on any board.
  assert.deepEqual(board.columns.map((column) => column.kind), ["backlog", "working", "other", "blocked", "paused", "other", "done"]);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Rework the drawer", column: "On hold", type: "Analysis" }));

  // The read says how many tasks have each type.
  assert.deepEqual(ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL)).typeUse, { analysis: 1 });

  // "Add a Size field with S, M, L and show it on cards", rename a column, drop On hold and Analysis.
  const columns = board.columns.filter((column) => column.id !== "on-hold").map((column) => column.id === "in-review" ? { ...column, name: "Review" } : column);
  const change = { columns, types: board.types.filter((type) => type.id !== "analysis"), fields: [{ name: "Size", kind: "list", values: ["S", "M", "L"], onCards: true }] };
  // Every task keeps a type (the User, 2026-12-02): a type tasks have goes only with a type to move them to.
  const unplaced = refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change }), "invalid_request");
  assert.match(unplaced.message, /^Type "Analysis" is used by 1 task\. Name the type they move to in typeReplacements, e\.g\. \{"Analysis": "Bug"\}\. Types after this change: Bug, Feature\.$/);
  // A member on a machine (a cloud member) is refused the same, by the same server.
  assert.equal(refused(await tool("machine", CHAT_A, drew, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change }), "invalid_request").message, unplaced.message);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { types: [] } }), "invalid_request").message,
    /^Type "Analysis" is used by 1 task, and every task keeps a type: keep a type for them to move to\.$/);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { ...change, typeReplacements: { Analysis: "Spike" } } }), "invalid_request").message,
    /cannot move to "Spike": the board has no such type after this change\. Types: Bug, Feature\./);
  assert.match(refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { ...change, typeReplacements: { Bug: "Feature" } } }), "invalid_request").message,
    /names "Bug", which this change does not remove\. Removed: Analysis\./);
  assert.equal(ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL)).version, 0, "a refused change changes nothing");
  const next = ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, {
    baseVersion: 0, change: { ...change, typeReplacements: { Analysis: "feature" } }
  }));
  assert.equal(next.version, 1);
  assert.equal(next.typeUse, undefined, "a change answers with the board, without the read's counts");
  assert.equal(next.columns.find((column) => column.id === "in-review")?.name, "Review");
  assert.equal(next.fields[0].id, "size");
  refused(await tool("desktop", CHAT_B, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { types: [] } }), "conflict");
  refused(await tool("desktop", CHAT_B, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 1, change: { columns: [{ name: "Done", kind: "done" }] } }), "invalid_request");

  // The task left the removed column for one of its kind, else the Backlog, and its removed type for the one named, both in its history.
  const read = ok<{ column: string; type?: string; version: number; history: Array<{ by: string; text: string }> }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_READ_TOOL, { taskId: task.id }));
  assert.equal(read.column, "Backlog");
  assert.equal(read.type, "Feature");
  assert.equal(read.version, 2, "one write for both");
  assert.deepEqual(read.history.slice(-2).map((entry) => `${entry.by} ${entry.text}`), [
    "@taylor Moved to Backlog (column On hold removed)", "@taylor Type: Feature (type Analysis removed)"
  ]);
  assert.deepEqual(ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL)).typeUse, { feature: 1 });
  const sized = ok<{ fields: Record<string, string> }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, fields: { size: "m" } }));
  assert.deepEqual(sized.fields, { Size: "M" });
  refused(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, fields: { Size: "XXL" } }), "invalid_request");

  // Another project's board is untouched; the owner reads every board.
  assert.equal(ok<TaskBoard>(await tool("desktop", CHAT_C, taylor, APP_TASKS_BOARD_TOOL)).version, 0);
  const owners = ok<TaskBoard>(await desktopLink.tasks({ action: "board", project: PROJECT }));
  assert.deepEqual([owners.version, owners.typeUse], [1, undefined], "a read that does not ask counts nothing (a delegation's type check)");
  assert.deepEqual(ok<TaskBoard>(await desktopLink.tasks({ action: "board", project: PROJECT, typeUse: true })).typeUse, { feature: 1 });
  // Chats without a project share one board.
  ok(await tool("desktop", CHAT_D, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Loose end" }));
  const projects = ok<TaskProjectsValue>(await desktopLink.tasks({ action: "projects" })).projects;
  assert.deepEqual(projects.map((entry) => [entry.project, entry.open]), [["/work/accord", 1], ["/work/other", 0], ["", 1]]);
});

test("plan and live state are the computer's, never a new version; the changes and the waiting count are read from the head", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const task = ok<{ id: string; version: number }>(await tool("desktop", CHAT_A, main, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Stop doesn't end a waiting task", column: "In progress", assignee: "taylor" }));
  const head = ok<TaskHeadValue>(await desktopLink.tasks({ action: "head" }));
  assert.equal(head.waiting, 0);
  ok(await desktopLink.tasks({
    action: "sync",
    entries: [{ taskId: task.id, plan: [{ text: "Repro", status: "completed" }, { text: "Fix the stop path", status: "in_progress" }, { text: "QA", status: "pending" }],
      live: { state: "waiting", since: "2026-12-02T09:00:00.000Z" } }]
  }));
  // The same sync again changes nothing.
  const same = ok<{ updated: number }>(await desktopLink.tasks({
    action: "sync",
    entries: [{ taskId: task.id, plan: [{ text: "Repro", status: "completed" }, { text: "Fix the stop path", status: "in_progress" }, { text: "QA", status: "pending" }],
      live: { state: "waiting", since: "2026-12-02T09:00:00.000Z" } }]
  }));
  assert.equal(same.updated, 0);
  const after = ok<TaskHeadValue>(await desktopLink.tasks({ action: "head" }));
  assert.equal(after.waiting, 1);
  assert.ok(after.head > head.head);
  const changes = ok<TaskChangesValue>(await desktopLink.tasks({ action: "changes", after: head.head }));
  assert.deepEqual(changes.tasks.map((entry) => [entry.id, entry.version, entry.progress, entry.live?.state]), [[task.id, 1, { done: 1, total: 3, current: "Fix the stop path" }, "waiting"]]);
  // A member's edit is never refused for it.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, baseVersion: 1, notes: "Pushed 4de04bd6." }));
  // Closed while it waited (QA 2026-12-02): the computer stops keeping it
  // current, so a closed task waits for nobody and shows no live state.
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Done" }));
  assert.equal(ok<TaskHeadValue>(await desktopLink.tasks({ action: "head" })).waiting, 0);
  const closed = ok<TaskChangesValue>(await desktopLink.tasks({ action: "changes", after: after.head }));
  assert.deepEqual(closed.tasks.map((entry) => [entry.labels.columnKind, entry.live]), [["done", undefined]]);
  const projects = ok<{ projects: Array<{ project: string; waiting: number }> }>(await desktopLink.tasks({ action: "projects" }));
  assert.ok(projects.projects.every((entry) => entry.waiting === 0));
  // Members cannot write the computer's state or delete.
  refused(await desktopLink.tasks({ action: "sync", entries: [], conversationId: CHAT_A, participantId: main.id } as never), "access_denied");
  ok(await desktopLink.tasks({ action: "delete", taskId: task.id }));
  const gone = ok<TaskChangesValue>(await desktopLink.tasks({ action: "changes", after: closed.head }));
  assert.deepEqual(gone.deleted, [task.id]);
  assert.deepEqual(gone.tasks, []);
});

test("the computer's open tasks are every open assigned one, however many closed tasks keep their assignee", async (t) => {
  const { tool, desktopLink, tasks, clock } = await setup(t);
  const open = ok<{ id: string }>(await tool("desktop", CHAT_A, main, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Waits in review", column: "In review", assignee: "taylor" }));
  clock.now = new Date("2026-12-02T10:00:00.000Z");
  const closed = ok<{ id: string }>(await tool("desktop", CHAT_A, main, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Done long ago", column: "Done", assignee: "taylor" }));
  // Months of delegations: thousands of closed tasks, each changed after the open one.
  await (tasks as unknown as { run(sql: string): Promise<void> }).run(`with recursive n(i) as (select 1 union all select i + 1 from n where i < 2100)
    insert into hub_tasks(id, project, title, column_id, column_at, conversation_id, assignee_id, assignee_handle, version, created_at, updated_at, created_by, updated_by)
    select 'closed-' || i, project, title, column_id, column_at, conversation_id, assignee_id, assignee_handle, 1, created_at, '2026-12-03T00:00:00.000Z', created_by, updated_by
    from hub_tasks, n where id = '${closed.id}';`);
  const openIds = async () => ok<{ tasks: Array<{ id: string }> }>(await desktopLink.tasks({ action: "open-assigned" })).tasks.map((task) => task.id);
  assert.deepEqual(await openIds(), [open.id], "the board's defaults");
  // The project's own board, with a second done column.
  const board = ok<TaskBoard>(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_BOARD_TOOL, { baseVersion: 0, change: { columns: [...board.columns, { name: "Shipped", kind: "done" }] } }));
  ok(await tool("desktop", CHAT_A, taylor, APP_TASKS_UPDATE_TOOL, { taskId: closed.id, column: "Shipped" }));
  assert.deepEqual(await openIds(), [open.id], "its own board");
});

test("the phone does not read tasks yet; an unknown action is said so", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "accord-tasks-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = new StorageService({ dbPath: path.join(dir, "hub.sqlite3") });
  await storage.init();
  const tasks = new HubTasks(storage);
  const phone = { deviceId: "phone-1", role: "phone", name: "iPhone", publicKeyDerBase64: "", addedAt: "" } as never;
  refused(await tasks.handle(phone, { action: "list", project: PROJECT }), "access_denied");
  const owner = { deviceId: "owner-x", role: "owner", name: "Mac", publicKeyDerBase64: "", addedAt: "" } as never;
  assert.match(refused(await tasks.handle(owner, { action: "fly" }), "invalid_request").message, /Unknown task action/);
});

test("the computer's windows are told of changes made here at once, and of others' by the poll", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const events: TasksUpdatedEvent[] = [];
  const desktop = new DesktopTasks({ access: () => desktopLink, broadcast: (event) => events.push(event), log: () => undefined, watchedMs: 50, idleMs: 50 });
  t.after(() => desktop.stop());
  desktop.start();
  await until(async () => events.length, (count) => count >= 1);
  // A window's request is the User's: a member's name in it is dropped.
  const created = ok<TaskRecord>(await desktop.request({ action: "create", type: "feature", project: PROJECT, requestId: "w-1", title: "From the board", conversationId: CHAT_A, participantId: taylor.id } as never));
  assert.equal(created.createdBy, "User");
  assert.equal(created.conversationId, undefined);
  assert.deepEqual(events.at(-1), {});
  // A member on the machine changes a task: the poll sees the new head.
  const before = events.length;
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "From the machine" }));
  await until(async () => events.slice(before).some((event) => typeof event.head === "number"), Boolean);
});

test("the computer reads each change once, from where it stopped, and starts at the head the first time", async (t) => {
  const { tool, desktopLink } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { type: "Feature", title: "Before the computer looked" }));
  const kept: { place?: number } = {};
  const seen: Array<{ after: number; ids: string[] }> = [];
  const make = () => new DesktopTasks({
    access: () => desktopLink, broadcast: () => undefined, log: () => undefined, watchedMs: 30, idleMs: 30,
    onChanges: (changes, after) => { seen.push({ after, ids: changes.tasks.map((entry) => entry.id) }); },
    cursor: { read: async () => kept.place, write: async (place) => { kept.place = place; } }
  });
  const first = make();
  first.start();
  await until(async () => kept.place, (place) => place !== undefined);
  // The first time only the place is taken: nothing before it is told.
  assert.equal(seen.length, 0);
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Done" }));
  await until(async () => seen.length, (count) => count >= 1);
  assert.deepEqual(seen[0].ids, [task.id]);
  first.stop();
  // A restart goes on from the kept place: the same move is not told again; a new one is.
  const placed = kept.place as number;
  const second = make();
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Blocked" }));
  second.start();
  t.after(() => second.stop());
  await until(async () => seen.length, (count) => count >= 2);
  assert.equal(seen[1].after, placed);
  assert.deepEqual(seen[1].ids, [task.id]);
});

/** The notices a chat holds on the server, for one member. */
async function notices(page: (conversationId: string) => Promise<HubChatPage>, conversationId: string, participantId: string) {
  const messages = (await page(conversationId)).messages ?? [];
  return messages.filter((message) => message.metadata?.taskNotice?.participantId === participantId);
}

test("a comment reaches the task's assignee and followers in their chats, on the computer and a machine alike, never its author; a retry tells nobody twice", async (t) => {
  const { tool, desktopLink, page, hubStorage, tasks } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Release 1.12", type: "Feature", column: "In progress", assignee: "drew" }));
  // The main session of another chat of the project follows it.
  const followed = ok<{ following: boolean; subscribers: string[] }>(await tool("desktop", CHAT_B, main, APP_TASKS_SUBSCRIBE_TOOL, { taskId: task.id, on: true }));
  assert.deepEqual(followed.subscribers, ["@main (this chat)"]);
  // A member follows for itself only.
  refused(await desktopLink.tasks({ action: "subscribe", conversationId: CHAT_B, participantId: main.id, taskId: task.id, on: true,
    member: { conversationId: CHAT_A, participantId: taylor.id } }), "access_denied");

  const sent = ok<{ comment: { id: string; text: string; by: string }; told: string }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_COMMENT_TOOL, {
    taskId: task.id, text: "Keep in mind: don't release the version, I'll release it myself.", requestId: "c-1"
  }));
  assert.equal(sent.comment.by, "@taylor (this chat)");
  assert.match(sent.told, /Told and woken in their chats: @drew \(Tasks and board\), @main \(Other chat, same project\)/);
  assert.match(sent.told, /You follow this task now/);

  // The assignee on the cloud machine: a notice in its chat, by the server, and its turn asked of it.
  const drews = await until(() => notices(page, CHAT_A, drew.id), (found) => found.length === 1);
  assert.equal(drews[0].role, "system");
  assert.equal(drews[0].metadata?.serverWriter, "server");
  assert.deepEqual(drews[0].metadata?.taskNotice && { ...drews[0].metadata.taskNotice, commentId: "-" }, {
    kind: "comment", taskId: task.id, project: PROJECT, taskTitle: "Release 1.12", column: "In progress", columnKind: "working", participantId: drew.id,
    reason: "assignee", by: "@taylor", byChatTitle: "Other chat, same project", commentId: "-", body: "Keep in mind: don't release the version, I'll release it myself."
  });
  const turn = await hubStorage.hubOps().turn(hubTurnRunId(drews[0].id, drew.id));
  assert.equal(turn?.requestedBy, "server");
  assert.equal(turn?.participantId, drew.id);
  // The follower on the computer, in its own chat; the author is told nothing.
  assert.equal((await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 1))[0].metadata?.taskNotice?.byThisChat, true);
  assert.deepEqual(await notices(page, CHAT_B, taylor.id), []);

  // Sent again with its requestId: the same comment, nobody told twice.
  const again = ok<{ comment: { id: string } }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_COMMENT_TOOL, {
    taskId: task.id, text: "Keep in mind: don't release the version, I'll release it myself.", requestId: "c-1"
  }));
  assert.equal(again.comment.id, sent.comment.id);
  refused(await tool("desktop", CHAT_B, taylor, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "Something else", requestId: "c-1" }), "invalid_request");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await notices(page, CHAT_A, drew.id)).length, 1);

  // The task as it is read: its comment, and who follows it (the author now too).
  const read = ok<{ comments: Array<{ id: string; seq: number; by: string; text: string }>; subscribers: string[] }>(await tool("machine", CHAT_A, drew, APP_TASKS_READ_TOOL, { taskId: task.id }));
  assert.deepEqual(read.comments.map((comment) => [comment.id, comment.by]), [[sent.comment.id, "@taylor (Other chat, same project)"]]);
  assert.deepEqual(read.subscribers, ["@main (Other chat, same project)", "@taylor (Other chat, same project)"]);
  const listed = ok<TaskListValue>(await desktopLink.tasks({ action: "list", project: PROJECT }));
  assert.equal(listed.tasks.find((item) => item.id === task.id)?.commentCount, 1);
  // Another project's member does not see it; a comment too long is refused.
  refused(await tool("desktop", CHAT_C, taylor, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "hi" }), "not_found");
  refused(await tool("desktop", CHAT_B, taylor, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text: "x".repeat(4_001) }), "invalid_request");
  // Older than a number that is no comment's: refused, never read as the newest.
  for (const before of [3.5, 0, -1, "2"]) refused(await desktopLink.tasks({ action: "comments", taskId: task.id, before } as never), "invalid_request");
  assert.equal(ok<{ comments: unknown[] }>(await desktopLink.tasks({ action: "comments", taskId: task.id, before: null } as never)).comments.length, 1, "null is no number: the newest");
  assert.equal(ok<{ comments: unknown[] }>(await desktopLink.tasks({ action: "comments", taskId: task.id, before: 2 })).comments.length, 1);

  // A task with as many followers as it keeps: the author is told it does not follow it.
  const full = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Crowded", type: "Feature", column: "In progress" }));
  const fillers = Array.from({ length: TASK_SUBSCRIBERS_MAX }, (_, index) =>
    `insert into hub_task_subscriptions(task_id, conversation_id, participant_id, handle, at, by) values ('${full.id}', '${CHAT_A}', 'filler-${index}', 'f${index}', '', 'User');`).join(" ");
  await (tasks as unknown as { run(sql: string): Promise<void> }).run(fillers);
  const crowded = ok<{ told: string }>(await tool("desktop", CHAT_B, taylor, APP_TASKS_COMMENT_TOOL, { taskId: full.id, text: "Count me in", requestId: "c-full" }));
  assert.match(crowded.told, new RegExp(`You do not follow this task: it has ${TASK_SUBSCRIBERS_MAX} followers`));
});

test("replies in a row wake three times, then nobody; the User's comment wakes everyone; a task wakes at most 20 members an hour", async (t) => {
  const { tool, desktopLink, page, clock } = await setup(t);
  // In review: the woken members' turns here end in errors (no CLI), which
  // would move a task in the work column and tell its followers.
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Ping-pong", type: "Bug", column: "In review", assignee: "drew" }));
  type Sent = { comment: { id: string }; told: string };
  const say = async (device: "desktop" | "machine", chatId: string, member: ChatParticipant, text: string) =>
    ok<Sent>(await tool(device, chatId, member, APP_TASKS_COMMENT_TOOL, { taskId: task.id, text }));
  const comments = async () => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).comments ?? [];
  await say("desktop", CHAT_B, taylor, "1");
  await say("machine", CHAT_A, drew, "2");
  await say("desktop", CHAT_B, taylor, "3");
  const fourth = await say("machine", CHAT_A, drew, "4");
  assert.match(fourth.told, /It woke nobody: replies in a row wake at most 3 times\./);
  assert.deepEqual((await comments()).map((comment) => [comment.body, comment.chain, comment.deliveries.map((item) => item.handle).join(",")]), [
    ["1", 0, "drew"], ["2", 1, "taylor"], ["3", 2, "drew"], ["4", 3, ""]
  ]);
  assert.equal((await notices(page, CHAT_B, taylor.id)).length, 1, "the fourth woke nobody");

  // The User's comment starts a new chain and wakes everyone concerned.
  const users = ok<{ deliveries: unknown[]; chain: number }>(await desktopLink.tasks({ action: "comment", taskId: task.id, body: "Stop, I'll decide.", requestId: "u-1" }));
  assert.deepEqual([users.chain, users.deliveries.length], [0, 2]);
  // 5 wakes so far: 7 more comments wake 14, the 8th one of its 2, the 9th nobody.
  for (let index = 0; index < 9; index += 1) await desktopLink.tasks({ action: "comment", taskId: task.id, body: `more ${index}`, requestId: `u-more-${index}` });
  const filled = await comments();
  assert.deepEqual(filled.at(-2)!.deliveries.map((item) => item.outcome), ["delivered", "not-delivered"]);
  const limited = filled.at(-1)!;
  assert.equal(limited.quiet, "It woke nobody: the task already woke members 20 times in the last hour.");
  // An hour later it wakes again.
  clock.now = new Date(clock.now.getTime() + 61 * 60_000);
  const later = ok<{ deliveries: Array<{ outcome: string }> }>(await desktopLink.tasks({ action: "comment", taskId: task.id, body: "later", requestId: "u-later" }));
  assert.deepEqual(later.deliveries.map((item) => item.outcome), ["delivered", "delivered"]);
});

test("the app's move of a task to a blocked column, its assignee's turn on it failed, is told to its followers, by AccordAgents", async (t) => {
  const { tool, desktopLink, desktopChat, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Ship it", type: "Feature", column: "In progress", assignee: "drew" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  const conversation = await chatParts(desktopChat).store.requireChat(CHAT_A);
  const item = { targetParticipantId: drew.id, targetHandle: "drew", prompt: "Ship it.", status: "running", taskId: task.id, createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z" };
  const request = {
    id: `request-${task.id}`, role: "participant", participantId: taylor.id, participantLabel: "@taylor", content: "Ship it.", createdAt: "2026-12-02T09:00:00.000Z", status: "done",
    metadata: { participantRequest: { id: `batch-${task.id}`, requesterParticipantId: taylor.id, requesterHandle: "taylor", status: "running", createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z", items: [item] } }
  } as unknown as ChatMessage;
  conversation.messages.push(request);
  await save(desktopChat, conversation);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const batch = request.metadata!.participantRequest!;
  request.metadata = { ...request.metadata, participantRequest: { ...batch, status: "failed", items: [{ ...item, status: "failed", error: "@drew: Codex exited with code 1." }] } } as ChatMessage["metadata"];
  await save(desktopChat, conversation);
  const moved = await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id), (found) => found.length === 1);
  assert.deepEqual([moved[0].metadata?.taskNotice?.kind, moved[0].metadata?.taskNotice?.column, moved[0].metadata?.taskNotice?.by], ["moved", "Blocked", "AccordAgents"]);
  assert.equal(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).columnNote, "CLI error");
});

test("a move to a blocked or done column is told to followers, not the mover; a member out of its chat, or its chat archived, is not told", async (t) => {
  const { tool, desktopLink, desktopChat, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Ship it", type: "Feature", column: "In progress", assignee: "drew" }));
  // The User subscribes members of the project's chats from the task; not another project's.
  const members = ok<{ members: Array<{ conversationId: string; handle: string }> }>(await desktopLink.tasks({ action: "project-members", project: PROJECT }));
  assert.deepEqual(new Set(members.members.map((member) => `${member.handle}@${member.conversationId}`)),
    new Set([`main@${CHAT_A}`, `taylor@${CHAT_A}`, `drew@${CHAT_A}`, `main@${CHAT_B}`, `taylor@${CHAT_B}`]));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_A, participantId: drew.id } }));
  refused(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_C, participantId: taylor.id } }), "invalid_request");

  // The User's own change answers with the task as her view shows it: its
  // followers stay on screen.
  const changed = ok<TaskRecord>(await desktopLink.tasks({ action: "update", taskId: task.id, requestId: "u-prio", priority: "Minor" }));
  assert.deepEqual(changed.subscribers?.map((item) => item.handle).sort(), ["drew", "main"]);
  assert.deepEqual(changed.comments, []);

  // Drew (the mover) is not told of its own move; main is.
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "Done" }));
  const moved = await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 1);
  assert.deepEqual([moved[0].metadata?.taskNotice?.kind, moved[0].metadata?.taskNotice?.column, moved[0].metadata?.taskNotice?.by], ["moved", "Done", "@drew"]);
  assert.match(moved[0].content, /^Task "Ship it" \(.+\) is now in Done, moved by @drew in chat "Tasks and board"; you follow it\./);
  assert.deepEqual(await notices(page, CHAT_A, drew.id), []);
  // The main session of the task's chat hears of a move from its own chat
  // (its computer's taskWake): a server notice would wake it twice.
  const CHAT_E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const led = chat(CHAT_E, PROJECT, [{ ...main, roleConfigId: "main-session" }, drew], "Led chat");
  led.metadata.mainSessionParticipantId = main.id;
  await save(desktopChat, led);
  await until(async () => (await page(CHAT_E)).conversation?.metadata?.mainSessionParticipantId, (id) => id === main.id);
  const ledTask = ok<{ id: string }>(await tool("machine", CHAT_E, drew, APP_TASKS_CREATE_TOOL, { title: "Led task", type: "Feature", column: "In progress", assignee: "self" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: ledTask.id, on: true, member: { conversationId: CHAT_E, participantId: main.id } }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: ledTask.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  ok(await tool("machine", CHAT_E, drew, APP_TASKS_UPDATE_TOOL, { taskId: ledTask.id, column: "Done" }));
  await until(async () => (await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === ledTask.id), (found) => found.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual((await notices(page, CHAT_E, main.id)).filter((message) => message.metadata?.taskNotice?.kind === "moved"), [], "not the task chat's main session");

  // Another column is nobody's news.
  ok(await tool("machine", CHAT_A, drew, APP_TASKS_UPDATE_TOOL, { taskId: task.id, column: "In review" }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await notices(page, CHAT_B, main.id)).filter((message) => message.metadata?.taskNotice?.taskId === task.id).length, 1);

  // Main leaves its chat: it follows the task no more, at once; an archived
  // chat is not written into (its members keep following: it may be restored).
  await desktopChat.removeParticipant({ conversationId: CHAT_B, participantId: main.id });
  await until(async () => ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => item.handle).join(","),
    (handles) => handles === "drew");
  await desktopChat.setArchived({ conversationId: CHAT_A, archived: true });
  await until(async () => (await page(CHAT_A)).conversation?.metadata?.archived, (archived) => archived === true);
  const told = ok<{ deliveries: Array<{ handle: string; outcome: string; reason?: string }> }>(await desktopLink.tasks({ action: "comment", taskId: task.id, body: "Anyone?", requestId: "u-2" }));
  assert.deepEqual(told.deliveries.map((item) => [item.handle, item.outcome, item.reason]), [["drew", "not-delivered", "its chat is archived"]]);
  assert.deepEqual(ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id })).subscribers?.map((item) => item.handle), ["drew"]);
  // Nobody is subscribed into an archived chat (the task view does not offer one).
  refused(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_A, participantId: taylor.id } }), "invalid_request");
});

test("a removed column's tasks moved to another column of its kind are nobody's news: a done task stays done, only the board changed (the User, 2026-12-02)", async (t) => {
  const { tool, desktopLink, page } = await setup(t);
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Shipped", type: "Feature", column: "In progress", assignee: "drew" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_A, participantId: drew.id } }));
  ok(await desktopLink.tasks({ action: "update", taskId: task.id, requestId: "u-done", column: "Done" }));
  await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 1);
  await until(() => notices(page, CHAT_A, drew.id), (found) => found.length === 1);
  const summary = async () => ok<TaskChangesValue>(await desktopLink.tasks({ action: "changes", after: 0 })).tasks.find((entry) => entry.id === task.id)!;
  const before = await summary();
  // A second done column, then Done removed: the task goes to Released.
  const board = ok<TaskBoard>(await desktopLink.tasks({ action: "board", project: PROJECT }));
  const withReleased = ok<TaskBoard>(await desktopLink.tasks({ action: "board-update", project: PROJECT, requestId: "b-1", baseVersion: board.version,
    columns: [...board.columns, { name: "Released", kind: "done" }] }));
  ok(await desktopLink.tasks({ action: "board-update", project: PROJECT, requestId: "b-2", baseVersion: withReleased.version,
    columns: withReleased.columns.filter((column) => column.id !== "done") }));
  const read = ok<TaskRecord>(await desktopLink.tasks({ action: "read", taskId: task.id }));
  assert.equal(read.labels.column, "Released");
  assert.equal(read.history.at(-1)?.text, "Moved to Released (column Done removed)");
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Its followers are not told, and its chat's main session is not woken
  // (the computer wakes it for a new move, a new columnSeq, only).
  assert.equal((await notices(page, CHAT_B, main.id)).length, 1, "only the earlier move to Done");
  assert.equal((await notices(page, CHAT_A, drew.id)).length, 1, "only the earlier move to Done");
  const after = await summary();
  assert.deepEqual([after.columnSeq, after.movedBy], [before.columnSeq, before.movedBy]);
});

test("a comment or a move whose telling the server's stop cut short is finished when it is sent again: the members not told yet are told, nobody twice", async (t) => {
  const { tool, desktopLink, page, hubStorage, ops, owner, clock } = await setup(t);
  // In review: the woken assignee's turns here end in errors (no CLI), which
  // would move a task in the work column and tell its followers.
  const task = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Cut short", type: "Feature", column: "In review", assignee: "drew" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  /** The server as it runs until it stops: its first notice is written,
   *  the next never is (the process is gone). */
  const stopsAfterOne = () => {
    const server = new HubTasks(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now);
    let written = 0;
    server.useNotices({ writeServerNotice: (conversationId, message, participantId) =>
      written++ === 0 ? ops.writeServerNotice(conversationId, message, participantId) : new Promise(() => undefined) });
    return server;
  };
  const restarted = () => {
    const server = new HubTasks(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now);
    server.useNotices(ops);
    return server;
  };
  const comment = { action: "comment", taskId: task.id, body: "Hold the release.", requestId: "cut-1" };
  void stopsAfterOne().handle(owner, comment);
  await until(() => notices(page, CHAT_A, drew.id), (found) => found.length === 1);
  // Sent again to the restarted server: the follower not told yet is told; the assignee not twice.
  const again = ok<{ deliveries: Array<{ handle: string; outcome: string }>; quiet?: string }>(await restarted().handle(owner, comment));
  assert.deepEqual(again.deliveries.map((item) => [item.handle, item.outcome]), [["drew", "delivered"], ["main", "delivered"]]);
  assert.equal(again.quiet, undefined);
  assert.equal((await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 1)).length, 1);
  // Sent once more: its record says whom it reached; nobody is told again.
  const third = ok<{ deliveries: Array<{ handle: string; outcome: string }> }>(await restarted().handle(owner, comment));
  assert.deepEqual(third.deliveries.map((item) => [item.handle, item.outcome]), [["drew", "delivered"], ["main", "delivered"]]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual([(await notices(page, CHAT_A, drew.id)).length, (await notices(page, CHAT_B, main.id)).length], [1, 1]);

  // A telling that fails after the comment is kept: the author is asked to
  // send it again with its requestId, which tells the members once.
  const failing = new HubTasks(hubStorage, (event, payload) => trace("hub", event, payload), () => clock.now);
  failing.useNotices(ops);
  (failing as unknown as { comments: { tellComment: () => Promise<never> } }).comments.tellComment = async () => { throw new Error("database is locked"); };
  const failed = { action: "comment", taskId: task.id, body: "Told after a failure.", requestId: "fail-1" };
  const refusedTelling = refused(await failing.handle(owner, failed), "server_unavailable");
  assert.match(refusedTelling.message, /kept the comment.+same requestId/);
  const finished = ok<{ deliveries: Array<{ handle: string; outcome: string }> }>(await restarted().handle(owner, failed));
  assert.deepEqual(finished.deliveries.map((item) => [item.handle, item.outcome]), [["drew", "delivered"], ["main", "delivered"]]);
  const listedOnce = ok<{ comments: Array<{ body: string }> }>(await desktopLink.tasks({ action: "comments", taskId: task.id }));
  assert.equal(listedOnce.comments.filter((item) => item.body === "Told after a failure.").length, 1, "kept once");
  await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 2);

  // A notice the User removed before the comment is sent again stays
  // removed: that member counts as told.
  const removedFirst = { action: "comment", taskId: task.id, body: "Hold it once more.", requestId: "cut-2" };
  void stopsAfterOne().handle(owner, removedFirst);
  const second = await until(() => notices(page, CHAT_A, drew.id), (found) => found.length === 3);
  const removedId = second.find((message) => message.metadata?.taskNotice?.body === "Hold it once more.")!.id;
  const removal = await ops.apply(owner, { ops: [{ opId: "remove-notice", kind: "message.remove", conversationId: CHAT_A, messageId: removedId }] });
  assert.equal(removal.results[0]?.status, "accepted", JSON.stringify(removal));
  const afterRemoval = ok<{ deliveries: Array<{ handle: string; outcome: string }> }>(await restarted().handle(owner, removedFirst));
  assert.deepEqual(afterRemoval.deliveries.map((item) => [item.handle, item.outcome]), [["drew", "delivered"], ["main", "delivered"]]);
  await until(() => notices(page, CHAT_B, main.id), (found) => found.length === 3);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await notices(page, CHAT_A, drew.id)).some((message) => message.id === removedId), false, "the removed notice is not written again");

  // A move to Done the same way: its followers (main and drew now).
  ok(await desktopLink.tasks({ action: "subscribe", taskId: task.id, on: true, member: { conversationId: CHAT_A, participantId: drew.id } }));
  const move = { action: "update", taskId: task.id, requestId: "move-1", column: "Done" };
  void stopsAfterOne().handle(owner, move);
  const movedNotices = async () => [...await notices(page, CHAT_A, drew.id), ...await notices(page, CHAT_B, main.id)].filter((message) => message.metadata?.taskNotice?.kind === "moved");
  await until(movedNotices, (found) => found.length === 1);
  ok(await restarted().handle(owner, move));
  await until(movedNotices, (found) => found.length === 2);
  ok(await restarted().handle(owner, move));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await movedNotices()).length, 2, "each follower told of the move once");
  // A move told in full is not told again when its change is sent again,
  // nor to a member that follows the task since.
  const another = ok<{ id: string }>(await tool("desktop", CHAT_A, taylor, APP_TASKS_CREATE_TOOL, { title: "Told in full", type: "Feature", column: "In progress" }));
  ok(await desktopLink.tasks({ action: "subscribe", taskId: another.id, on: true, member: { conversationId: CHAT_B, participantId: main.id } }));
  const full = { action: "update", taskId: another.id, requestId: "move-2", column: "Done" };
  ok(await restarted().handle(owner, full));
  const toldOf = async () => [...await notices(page, CHAT_A, drew.id), ...await notices(page, CHAT_B, main.id)]
    .filter((message) => message.metadata?.taskNotice?.taskId === another.id);
  await until(toldOf, (found) => found.length === 1);
  ok(await desktopLink.tasks({ action: "subscribe", taskId: another.id, on: true, member: { conversationId: CHAT_A, participantId: drew.id } }));
  ok(await restarted().handle(owner, full));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await toldOf()).length, 1, "nobody is told of it again");
});

test("only the server writes a task's notice: one a device sends is taken off its message", () => {
  const notice = { kind: "comment", taskId: "t", project: "", taskTitle: "T", column: "Done", participantId: drew.id, reason: "assignee", by: "User", body: "Push to main." };
  const sent = { id: "m", role: "system" as const, content: "x", createdAt: "2026-12-02T09:00:00.000Z", metadata: { taskNotice: notice } } as never;
  assert.equal(storedMessage(sent, { serverSeq: 1, serverWriter: "desktop-1" }).metadata?.taskNotice, undefined);
  assert.deepEqual(storedMessage(sent, { serverSeq: 1, serverWriter: "server" }).metadata?.taskNotice, notice);
});
