import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { delegationGroupResumeText } from "./chat/requests/delegationGroups";
import { taskResume } from "./chat/tasks/chatTasks";
import { defaultTaskBoard, type HubTasksRequest, type TaskResult, type TaskSummary } from "../../shared/tasks";
import type { ChatMessage } from "../../shared/types";
import {
  delegationBatches, mainActor, mainSession, mainSessionChat, member, participantsOf, sessionRecord, testService, waitFor
} from "./chat/test/mainSessionFixtures";

/**
 * The main session's delegations put tasks on the board (a new member, one
 * already in the chat, itself; rework of the same task), and it is told once
 * when someone else blocks or closes one of its chat's tasks.
 */

/** The User's server as the chat service reaches it: what was asked, and a task back. */
function fakeServer(refuse?: (request: HubTasksRequest) => string | undefined) {
  const asked: HubTasksRequest[] = [];
  /** Where each task stands on the board (In progress unless set). */
  const columns = new Map<string, string>();
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      // The board a delegation's type is checked against, before anything is asked.
      if (request.action === "board") return { ok: true, value: defaultTaskBoard("") as unknown as T };
      // The chat's tasks a resume reads (ChatTasks.stillInWork).
      if (request.action === "list") {
        const board = defaultTaskBoard("");
        const tasks = asked.flatMap((entry) => entry.action === "create" && entry.id ? [entry.id] : []).map((id) => {
          const column = board.columns.find((entry) => entry.id === (columns.get(id) ?? "in-progress"))!;
          return { id, column: column.id, labels: { column: column.name, columnKind: column.kind } };
        });
        return { ok: true, value: { board, tasks, doneTotals: {} } as unknown as T };
      }
      asked.push(JSON.parse(JSON.stringify(request)) as HubTasksRequest);
      const refusal = refuse?.(request);
      if (refusal) return { ok: false, error: { code: "invalid_request", message: refusal } };
      const id = (request as { id?: string; taskId?: string }).id ?? (request as { taskId?: string }).taskId ?? "task-x";
      const record = { id, version: 1, labels: { column: "In progress", columnKind: "working", ...((request as { type?: string }).type ? { type: "Bug" } : {}) } };
      return { ok: true, value: record as unknown as T };
    }
  };
  return { asked, access, columns };
}

function summary(patch: Partial<TaskSummary>): TaskSummary {
  return {
    id: "task-0001", project: "", title: "Fix the stop path", column: "done", fields: {}, conversationId: "conversation-1", links: [], version: 3,
    createdAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:05:00.000Z", createdBy: "@main", updatedBy: "@other",
    columnAt: "2026-11-20T12:05:00.000Z", columnSeq: 12, movedBy: "@other", labels: { column: "Done", columnKind: "done" }, ...patch
  };
}

test("a task given to a new member is on the board, assigned to it in the backlog until it takes it up, and named on its request", async () => {
  const main = mainSession();
  const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
  chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const result = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", task: "Stop must end a waiting task.\nDetails…", type: "Bug", priority: "Critical" });
  assert.equal(result.ok, true, JSON.stringify(result));
  const child = participantsOf(storage.current).find((participant) => participant.id === result.participantId)!;
  const item = delegationBatches(storage.current).at(-1)!.items[0];
  assert.equal(result.taskId, item.taskId, "the request names the task");
  const create = server.asked[0] as Extract<HubTasksRequest, { action: "create" }>;
  assert.equal(create.action, "create");
  assert.equal(create.id, item.taskId);
  assert.equal(create.participantId, main.id);
  // The User, 2026-12-02: its assignee moves it to In progress itself.
  assert.equal(create.startOpen, undefined);
  assert.equal(create.column, undefined, "the backlog, where a new task lands");
  assert.deepEqual(create.assignee, { participantId: child.id, handle: child.handle });
  assert.equal(create.title, "Fix the stop path");
  assert.equal(create.notes, "Stop must end a waiting task.\nDetails…");
  assert.equal(create.type, "Bug");
  assert.equal(create.priority, "Critical");
});

test("a task for a member already in the chat goes as its member request; for itself nothing is sent; no member is added", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Review the board", task: "Review the board's drawer.", assignee: "@Other", type: "Feature" });
  assert.equal(given.ok, true, JSON.stringify(given));
  assert.equal(given.assignee, "@other");
  assert.equal(participantsOf(storage.current).length, 2, "nobody added");
  const requests = () => storage.current.messages.flatMap((message) => message.metadata?.participantRequest ? [message.metadata.participantRequest] : []);
  const item = requests().at(-1)!.items[0];
  assert.equal(item.targetParticipantId, other.id);
  assert.equal(item.title, "Review the board");
  assert.equal(item.taskId, given.taskId);
  assert.deepEqual((server.asked[0] as { assignee: unknown }).assignee, { participantId: other.id, handle: "other" });
  await waitFor(() => runs.some((run) => run.participant.id === other.id));

  const mine = await service.delegateTaskFromTool(mainActor(), { title: "Plan the release", task: "Plan the release notes.", assignee: "self", type: "Analysis" });
  assert.equal(mine.ok, true, JSON.stringify(mine));
  assert.equal(mine.status, "yours");
  assert.deepEqual((server.asked[1] as { assignee: unknown }).assignee, { participantId: main.id, handle: "main" });
  assert.equal(requests().length, 1, "nothing sent for its own task");

  const unknown = await service.delegateTaskFromTool(mainActor(), { title: "Ghost", task: "Do it.", assignee: "ghost", type: "Bug" });
  assert.equal(unknown.code, "unknown_member");
  const forked = await service.delegateTaskFromTool(mainActor(), { title: "Fork", task: "Do it.", assignee: "other", start: "fork", type: "Bug" });
  assert.equal(forked.code, "invalid_request");
});

test("rework is the same task given again; a new task needs one of the board's types, checked before anything; a server that is down leaves the delegation", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const rework = await service.delegateTaskFromTool(mainActor(), { title: "Fix review findings", task: "Fix the two findings.", assignee: "other", taskId: "task-0001" });
  assert.equal(rework.ok, true, JSON.stringify(rework));
  const update = server.asked[0] as Extract<HubTasksRequest, { action: "update" }>;
  assert.equal(update.action, "update");
  assert.equal(update.taskId, "task-0001");
  assert.equal(update.startOpen, undefined, "given again where it stands: its assignee moves it to In progress as it takes the rework up");
  assert.equal(update.column, undefined);
  assert.match(update.historyNote ?? "", /Given again to @other: Fix review findings/);

  // Every task has a type of its board (the User, 2026-12-02): none, or one
  // the board lacks, is refused before a task is made or a member asked.
  const before = server.asked.length;
  const epic = await service.delegateTaskFromTool(mainActor(), { title: "Big thing", task: "Do the big thing.", assignee: "other", type: "Epic" });
  assert.equal(epic.code, "invalid_request");
  assert.match(String(epic.reason), /no type "Epic"\. Types: Bug, Feature, Analysis/);
  const untyped = await service.delegateTaskFromTool(mainActor(), { title: "Untyped", task: "Do it." });
  assert.equal(untyped.code, "invalid_request");
  assert.match(String(untyped.reason), /needs a type: one of Bug, Feature, Analysis/);
  assert.equal(server.asked.length, before, "no task made, nobody asked");
  assert.equal(participantsOf(storage.current).length, 2, "no member added");

  service.tasks.setAccess(() => undefined);
  const offline = await service.delegateTaskFromTool(mainActor(), { title: "Offline", task: "Do it offline.", assignee: "self", type: "Bug" });
  assert.equal(offline.ok, true);
  assert.match(String(offline.taskError), /not linked/);
});

test("a member is told its task only when the board has it: not when the server refused it or there is no server", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer((request) => (request as { title?: string }).title === "Refused" ? "The server is down." : undefined);
  service.tasks.setAccess(() => server.access);
  const promptOf = async (title: string, assignee?: string) => {
    const given = await service.delegateTaskFromTool(mainActor(), { title, task: `Do ${title}.`, type: "Bug", ...(assignee ? { assignee } : {}) });
    assert.notEqual(given.ok, false, JSON.stringify(given));
    const its = () => runs.find((run) => run.participant.id !== main.id && run.prompt.includes(`Do ${title}.`));
    await waitFor(() => Boolean(its()));
    return { given, prompt: its()!.prompt };
  };
  const onBoard = await promptOf("Review", "other");
  assert.match(onBoard.prompt, new RegExp(`This request is task ${String(onBoard.given.taskId)} on the project's board`));
  const fresh = await promptOf("Fresh");
  assert.match(fresh.prompt, new RegExp(`This request is task ${String(fresh.given.taskId)} on the project's board`), "a new member too");
  const refused = await promptOf("Refused", "other");
  assert.match(String(refused.given.taskError), /server is down/);
  assert.doesNotMatch(refused.prompt, /This request is task/);
  service.tasks.setAccess(() => undefined);
  const unlinked = await promptOf("Unlinked");
  assert.match(String(unlinked.given.taskError), /not linked/);
  assert.doesNotMatch(unlinked.prompt, /This request is task/);
  // What would refuse the request is checked before the task goes on the board.
  service.tasks.setAccess(() => server.access);
  const asked = server.asked.length;
  const tooDeep = await service.delegateTaskFromTool(mainActor(undefined, { participantRequestDepth: 99 }), { title: "Too deep", task: "Do it.", assignee: "other", type: "Bug" });
  assert.equal(tooDeep.code, "limit");
  const notAllowed = await service.delegateTaskFromTool(mainActor(["participants.delegate"]), { title: "Not allowed", task: "Do it.", assignee: "other", type: "Bug" });
  assert.equal(notAllowed.code, "not_allowed");
  assert.equal(server.asked.length, asked, "no task was put on the board for them");
});

test("an assignee whose turn left its task In progress is told on its next turn; not of the task that turn takes up, nor of one it moved on (the User, 2026-12-02)", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const board = defaultTaskBoard("");
  const columns = new Map<string, string>();
  const titles = new Map<string, string>();
  service.tasks.setAccess(() => ({
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "board") return { ok: true, value: board as unknown as T };
      if (request.action === "list") {
        const tasks = [...columns].map(([id, columnId]) => {
          const column = board.columns.find((entry) => entry.id === columnId)!;
          return { id, title: titles.get(id), column: column.id, assignee: { participantId: other.id, handle: "other" }, labels: { column: column.name, columnKind: column.kind } };
        });
        return { ok: true, value: { board, tasks, doneTotals: {} } as unknown as T };
      }
      if (request.action === "create" && request.id) {
        columns.set(request.id, "backlog");
        titles.set(request.id, request.title ?? "");
      }
      const id = (request as { id?: string }).id ?? (request as { taskId?: string }).taskId ?? "task-x";
      return { ok: true, value: { id, version: 1, labels: { column: "Backlog", columnKind: "backlog" } } as unknown as T };
    }
  }));
  const give = async (title: string) => {
    const given = await service.delegateTaskFromTool(mainActor(), { title, task: `Do ${title}.`, type: "Bug", assignee: "other" });
    assert.equal(given.ok, true, JSON.stringify(given));
    await waitFor(() => runs.some((run) => run.participant.id === other.id && run.prompt.includes(`Do ${title}.`)));
    return { taskId: String(given.taskId), prompt: runs.find((run) => run.participant.id === other.id && run.prompt.includes(`Do ${title}.`))!.prompt };
  };
  const first = await give("Fix the stop");
  assert.doesNotMatch(first.prompt, /still in In progress/, "nothing left before its first task");
  // It took the task up and its turn ended with the task still In progress.
  columns.set(first.taskId, "in-progress");
  const second = await give("Fix the board");
  assert.match(second.prompt, new RegExp(`Your task ${first.taskId} "Fix the stop" is still in In progress on the board, though your turn on it ended\\.`));
  assert.doesNotMatch(second.prompt, new RegExp(`Your tasks? [^\\n]*${second.taskId}`), "not the task this turn takes up");
  // Moved on to In review: nothing to say.
  columns.set(first.taskId, "in-review");
  columns.set(second.taskId, "in-review");
  const third = await give("Fix the panel");
  assert.doesNotMatch(third.prompt, /still in In progress/);
  // Back In progress with its background work on it still running: work going on.
  columns.set(first.taskId, "in-progress");
  chatParts(service).backgroundTasks.handleBackgroundTasksChanged("conversation-1", other.id, [{ id: "b1", label: "Soak test", startedAt: "2026-12-02T09:00:00.000Z" }]);
  const fourth = await give("Fix the list");
  assert.doesNotMatch(fourth.prompt, /still in In progress/, "background work alone keeps it In progress");
});

test("a new task the server took but did not confirm is read before it is taken for one not made", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const made = new Map<string, unknown>();
  service.tasks.setAccess(() => ({
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "create") {
        made.set(request.id ?? "", { id: request.id, version: 1, labels: { column: "In progress", columnKind: "working" } });
        return { ok: false, error: { code: "server_unavailable", message: "Your server did not confirm this change (timeout)." } };
      }
      if (request.action === "board") return { ok: true, value: defaultTaskBoard("") as unknown as T };
      if (request.action === "read" && made.has(request.taskId)) return { ok: true, value: made.get(request.taskId) as T };
      return { ok: false, error: { code: "not_found", message: "No such task." } };
    }
  }));
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Slow server", task: "Do it.", assignee: "other", type: "Bug" });
  assert.equal(given.ok, true, JSON.stringify(given));
  assert.equal(given.taskError, undefined);
  await waitFor(() => runs.some((run) => run.participant.id === other.id));
  assert.match(runs.find((run) => run.participant.id === other.id)!.prompt, /This request is task/);
});

test("someone else closing a task wakes the main session once; its own move, or a resume still due, does not", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const wakes = () => runs.filter((run) => run.participant.id === main.id && run.prompt.includes("is now in Done"));

  await service.tasks.tasksChanged({ tasks: [summary({})], deleted: [], boards: [], head: 12 }, 11);
  await waitFor(() => wakes().length === 1);
  const line = storage.current.messages.find((message) => message.metadata?.taskWake)!;
  assert.deepEqual(line.metadata?.taskWake, { taskId: "task-0001", columnSeq: 12, column: "Done", movedBy: "@other" });
  assert.match(line.content, /Task "Fix the stop path" is now in Done, moved by @other\./);

  // The same move read again (a restart): no second line, no second wake.
  await service.tasks.tasksChanged({ tasks: [summary({})], deleted: [], boards: [], head: 12 }, 11);
  // Read before the move: nothing; the main session's own move: nothing; an open column: nothing.
  await service.tasks.tasksChanged({ tasks: [summary({ columnSeq: 5 })], deleted: [], boards: [], head: 12 }, 11);
  await service.tasks.tasksChanged({ tasks: [summary({ id: "task-0002", columnSeq: 13, movedBy: "@main" })], deleted: [], boards: [], head: 13 }, 12);
  await service.tasks.tasksChanged({ tasks: [summary({ id: "task-0003", columnSeq: 14, labels: { column: "In review", columnKind: "other" } })], deleted: [], boards: [], head: 14 }, 13);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(wakes().length, 1);
  assert.equal(storage.current.messages.filter((message) => message.metadata?.taskWake).length, 1);
});

test("a move while the task's member still works is folded into the resume that is due anyway", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }),
    // The member moves its task to Blocked while it works, then answers.
    run: async (participant, prompt) => {
      if (participant.id === other.id) {
        server.columns.set(taskId, "blocked");
        await service.tasks.tasksChanged({ tasks: [summary({ id: taskId, movedBy: "@other", labels: { column: "Blocked", columnKind: "blocked" }, columnAt: new Date().toISOString() })], deleted: [], boards: [], head: 12 }, 11);
      }
      return { participant, ok: true, content: participant.id === other.id ? "Blocked on the server." : `Done: ${prompt.slice(0, 20)}`, durationMs: 1 };
    }
  });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  let taskId = "";
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", task: "Fix it.", assignee: "other", type: "Bug" });
  taskId = String(given.taskId);
  assert.ok(taskId);
  // One turn of the main session: the resume, which says where its task went.
  await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes("Auto-resumed @main")), 5000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const mainTurns = runs.filter((run) => run.participant.id === main.id);
  assert.equal(mainTurns.length, 1, mainTurns.map((run) => run.prompt.slice(0, 120)).join(" | "));
  assert.match(mainTurns[0].prompt, /its task is now in Blocked \(moved by @other\)/);
  assert.ok(storage.current.messages.some((message) => message.metadata?.taskWake?.taskId === taskId));
});

test("finished work nobody moved: a task answered while still In progress has its resume ask the main session to move it", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const resumeOf = async (title: string): Promise<string> => {
    const given = await service.delegateTaskFromTool(mainActor(), { title, task: `Do ${title}.`, assignee: "other", type: "Bug" });
    assert.equal(given.ok, true, JSON.stringify(given));
    if (title === "Reviewed") server.columns.set(String(given.taskId), "in-review");
    await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes(`task "${title}"`)), 5000);
    return runs.find((run) => run.participant.id === main.id && run.prompt.includes(`task "${title}"`))!.prompt;
  };
  // The User, 2026-12-02: agents keep their tasks current, the app does not guess.
  const stuck = await resumeOf("Left behind");
  assert.match(stuck, /answered \(message [^)]+\); its task \S+ is still in In progress on the board: move it to where the work stands \(In review, Done or Blocked\) with app_tasks_update/);
  const moved = await resumeOf("Reviewed");
  assert.doesNotMatch(moved, /still in In progress/, "a task its member moved on is not asked about");
  // Its member's background work on it still runs (here of a runtime that
  // does not say which turn started it): work going on, nobody is asked.
  chatParts(service).backgroundTasks.handleBackgroundTasksChanged("conversation-1", other.id, [{ id: "b1", label: "Soak test", startedAt: "2026-12-02T09:00:00.000Z" }]);
  const soaking = await resumeOf("Soaking");
  assert.doesNotMatch(soaking, /still in In progress/, "background work alone keeps it In progress (the User, 2026-12-02)");
  assert.match(soaking, /answered \(message [^)]+\); its background work on task \S+ still runs: the work is not over, leave the task where it stands/);
});

test("background work a member's turn on a request started counts as work on its task; another turn's does not", () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const item = { targetParticipantId: other.id, replyMessageId: "reply-1", earlierReplyMessageIds: ["reply-0"] };
  assert.equal(service.tasks.backgroundWorkOn("conversation-1", item), false, "none runs");
  const started = (messageId: string) => chatParts(service).backgroundTasks.handleBackgroundTasksChanged("conversation-1", other.id,
    [{ id: "b1", label: "Soak test", startedAt: "2026-12-02T09:00:00.000Z", origin: { runId: "run-1", messageId } }]);
  started("reply-9");
  assert.equal(service.tasks.backgroundWorkOn("conversation-1", item), false, "another turn's");
  started("reply-0");
  assert.equal(service.tasks.backgroundWorkOn("conversation-1", item), true, "the turn before its compaction");
  started("reply-1");
  assert.equal(service.tasks.backgroundWorkOn("conversation-1", { ...item, targetParticipantId: main.id }), false, "another member's");
});

test("a resume is due until it went out: an answered task whose resume went out wakes the main session", () => {
  const conversation = mainSessionChat([mainSession(), member("other-id", "other")]);
  const request = {
    id: "request-1", role: "participant", participantId: "main-id", content: "Task", createdAt: "2026-11-20T12:00:00.000Z", status: "done",
    metadata: { participantRequest: {
      id: "batch-1", requesterParticipantId: "main-id", requesterHandle: "main", source: "mcp", resumeRequester: true, status: "running",
      depth: 1, requesterDepth: 0, chainRootId: "root", createdAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:00:00.000Z",
      items: [{ targetParticipantId: "other-id", targetHandle: "other", prompt: "Fix it.", taskId: "task-0001", status: "running", createdAt: "", updatedAt: "" }]
    } }
  } as unknown as ChatMessage;
  conversation.messages.push(request);
  const task = { id: "task-0001", columnAt: "2026-11-20T12:05:00.000Z" };
  assert.equal(taskResume(conversation, "main-id", task), "due");
  const batch = request.metadata!.participantRequest!;
  batch.items[0].status = "answered";
  assert.equal(taskResume(conversation, "main-id", task), "due", "answered, its resume not out yet");
  // QA 2026-12-02: the item stays "answered" after its batch resumed the main session.
  conversation.messages.push({ id: "resume-1", role: "system", content: "Auto-resumed", createdAt: "2026-11-20T12:06:00.000Z", status: "done" } as ChatMessage);
  batch.autoResumeMessageId = "resume-1";
  batch.status = "completed";
  assert.equal(taskResume(conversation, "main-id", task), "none");
  batch.autoResumeMessageId = undefined;
  batch.items[0].status = "completed";
  assert.equal(taskResume(conversation, "main-id", task), "none");
  assert.equal(taskResume(conversation, "main-id", { id: "task-0009" }), "none");
  // The resume line names where the task went.
  conversation.messages.push({ id: "wake-1", role: "system", content: "Task", createdAt: "2026-11-20T12:05:00.000Z", status: "done",
    metadata: { taskWake: { taskId: "task-0001", columnSeq: 3, column: "Done", movedBy: "User" } } } as ChatMessage);
  const text = delegationGroupResumeText(conversation, mainSession(), [{ message: request, batch }]);
  assert.match(text, /- @other \(task "Fix it"\): answered; its task is now in Done \(moved by User\)/);
});


test("a member's plan goes with its live progress when it changes, stays on its reply, and its next turn goes on from it", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const progress: Array<{ plan?: unknown }> = [];
  let turn = 0;
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }),
    run: async (participant, prompt, runOptions) => {
      if (participant.id === other.id) {
        turn += 1;
        const out = runOptions.onOutput as (event: Record<string, unknown>) => void;
        if (turn === 1) {
          out({ kind: "tool", text: "", planOp: { add: { id: "1", text: "Repro" } } });
          out({ kind: "tool", text: "", planOp: { add: { id: "2", text: "Fix" } } });
          out({ kind: "tool", text: "", planOp: { update: { id: "1", status: "completed" } } });
        } else {
          // Its CLI's task #2, made in the turn before.
          out({ kind: "tool", text: "", planOp: { update: { id: "2", status: "completed" } } });
        }
      }
      return { participant, ok: true, content: `Done ${turn}: ${prompt.slice(0, 10)}`, durationMs: 1 };
    }
  });
  const internals = service as unknown as { modules: { pendingReplies: { createAgentProgressSink: (...args: unknown[]) => { emit: (event: unknown) => void } } } };
  const original = internals.modules.pendingReplies.createAgentProgressSink.bind(internals.modules.pendingReplies);
  internals.modules.pendingReplies.createAgentProgressSink = (...args: unknown[]) => {
    const callback = args[1] as ((value: { agentProgress?: { plan?: unknown } }) => void) | undefined;
    args[1] = (value: { agentProgress?: { plan?: unknown } }) => { progress.push({ plan: value.agentProgress?.plan }); callback?.(value); };
    return original(...args);
  };
  const ask = async (prompt: string, trigger: string) => {
    const result = await service.requestParticipantsFromTool(mainActor(undefined, { triggerMessageId: trigger }), { requests: [{ target: "other", prompt }] });
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  await ask("First turn", "t1");
  await waitFor(() => storage.current.messages.some((message) => message.participantId === other.id && message.status === "done" && message.content.startsWith("Done 1")), 5000);
  const firstReply = storage.current.messages.find((message) => message.participantId === other.id && message.content.startsWith("Done 1"))!;
  assert.deepEqual(firstReply.metadata?.plan, [{ id: "1", text: "Repro", status: "completed" }, { id: "2", text: "Fix", status: "pending" }]);
  assert.ok(progress.some((entry) => Array.isArray(entry.plan) && (entry.plan as unknown[]).length === 2), "the plan went with the live progress");
  await ask("Second turn", "t2");
  await waitFor(() => storage.current.messages.some((message) => message.participantId === other.id && message.content.startsWith("Done 2")), 5000);
  const secondReply = storage.current.messages.find((message) => message.participantId === other.id && message.content.startsWith("Done 2"))!;
  assert.deepEqual(secondReply.metadata?.plan, [{ id: "1", text: "Repro", status: "completed" }, { id: "2", text: "Fix", status: "completed" }]);
  assert.ok(runs.length >= 2);
});
