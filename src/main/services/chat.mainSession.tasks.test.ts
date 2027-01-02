import assert from "node:assert/strict";
import test from "node:test";
import { chatParts } from "./chat/test/chatParts";
import { delegationGroupResumeText } from "./chat/requests/delegationGroups";
import { taskResume } from "./chat/tasks/chatTasks";
import { CHECKLIST_NOT_KEPT_NOTE } from "../../shared/taskChecklist";
import { PAPERS_ASK_NOTE, PAPERS_NOT_KEPT_NOTE } from "../../shared/taskPapers";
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
function fakeServer(refuse?: (request: HubTasksRequest) => string | undefined, options: { ignoresAddMember?: boolean; keepsChecklists?: boolean; asksOfPapers?: boolean } = {}) {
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
      const given = request as { assignee?: unknown; addMember?: unknown };
      // A server older than split tasks ignores addMember (ChatTasks gives it the task again).
      const takes = {
        ...(given.assignee ? { assignee: given.assignee } : {}),
        ...(given.addMember && !options.ignoresAddMember ? { members: [given.addMember] } : {})
      };
      // A server with checklists gives a task's items back (an older one none).
      const added = (request as { checklist?: { add?: string[] } }).checklist?.add ?? [];
      const checklist = options.keepsChecklists
        ? { checklist: added.map((text, index) => ({ id: `c${index}`, text, done: false })), ...(added.length ? { checklistProgress: { done: 0, total: added.length } } : {}) } : {};
      // One with papers gives them back, each with a question that waits.
      const papers = (request as { addPapers?: string[] }).addPapers?.map((artifactId) => ({ artifactId, conversationId: "conversation-1", name: "Plan", version: 1, openDecisions: 1 }));
      const cards = papers?.map(({ artifactId, name }) => ({ id: `card-${artifactId}`, kind: "question", state: "open", question: "Which format?", paper: { kind: "decision", artifactId, name } }));
      const record = { id, version: 1, ...takes, ...checklist, ...(options.asksOfPapers && papers ? { papers, cards } : {}), labels: { column: "In progress", columnKind: "working", ...((request as { type?: string }).type ? { type: "Bug" } : {}) } };
      return { ok: true, value: record as unknown as T };
    }
  };
  return { asked, access, columns };
}

function summary(patch: Partial<TaskSummary>): TaskSummary {
  return {
    id: "task-0001", project: "", title: "Fix the stop path", column: "done", fields: {}, conversationId: "conversation-1", links: [], version: 3,
    createdAt: "2026-11-20T12:00:00.000Z", updatedAt: "2026-11-20T12:05:00.000Z", createdBy: "@main", updatedBy: "@other",
    columnAt: "2026-11-20T12:05:00.000Z", columnSeq: 12, movedBy: "@other", movedIn: "conversation-1", labels: { column: "Done", columnKind: "done" }, ...patch
  };
}

test("a task given to a new member is on the board, assigned to it in the backlog until it takes it up, and named on its request", async () => {
  const main = mainSession();
  const { service, storage } = testService({ conversation: mainSessionChat([main], { participantSessions: [sessionRecord(main, "s")] }) });
  chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const result = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "A waiting task survives Stop.\nStop must end it.", task: "Stop must end a waiting task.\nDetails…", type: "Bug", priority: "Critical" });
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
  // Its description is the main session's few lines, not the brief (the User, 2026-12-03).
  assert.equal(create.notes, "A waiting task survives Stop.\nStop must end it.");
  assert.equal(create.type, "Bug");
  assert.equal(create.priority, "Critical");
});

test("a task for a member already in the chat goes as its member request; for itself nothing is sent; no member is added", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Review the board", description: "What and why.", task: "Review the board's drawer.", assignee: "@Other", type: "Feature" });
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

  const mine = await service.delegateTaskFromTool(mainActor(), { title: "Plan the release", description: "What and why.", task: "Plan the release notes.", assignee: "self", type: "Analysis" });
  assert.equal(mine.ok, true, JSON.stringify(mine));
  assert.equal(mine.status, "yours");
  assert.deepEqual((server.asked[1] as { assignee: unknown }).assignee, { participantId: main.id, handle: "main" });
  assert.equal(requests().length, 1, "nothing sent for its own task");

  const unknown = await service.delegateTaskFromTool(mainActor(), { title: "Ghost", description: "What and why.", task: "Do it.", assignee: "ghost", type: "Bug" });
  assert.equal(unknown.code, "unknown_member");
  const forked = await service.delegateTaskFromTool(mainActor(), { title: "Fork", description: "What and why.", task: "Do it.", assignee: "other", start: "fork", type: "Bug" });
  assert.equal(forked.code, "invalid_request");
});

test("rework is the same task given again; a new task needs one of the board's types, checked before anything; a server that is down leaves the delegation", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const rework = await service.delegateTaskFromTool(mainActor(), { title: "Fix review findings", description: "What and why.", task: "Fix the two findings.", assignee: "other", taskId: "task-0001" });
  assert.equal(rework.ok, true, JSON.stringify(rework));
  const update = server.asked[0] as Extract<HubTasksRequest, { action: "update" }>;
  assert.equal(update.action, "update");
  assert.equal(update.taskId, "task-0001");
  assert.equal(update.startOpen, undefined, "given again where it stands: its assignee moves it to In progress as it takes the rework up");
  assert.equal(update.column, undefined);
  // Given to a member: the server splits it when another member has it (addMember).
  assert.deepEqual(update.addMember, { participantId: other.id, handle: "other" });
  assert.match(update.historyNote ?? "", /Given to @other: Fix review findings/);
  assert.equal(server.asked.length, 1, "the server took the member: asked once");

  // A server older than split tasks ignores addMember: the task is given to
  // the member again as its assignee, the way it was before (review 2026-12-03).
  const old = fakeServer(undefined, { ignoresAddMember: true });
  service.tasks.setAccess(() => old.access);
  const again = await service.delegateTaskFromTool(mainActor(), { title: "Fix review findings", description: "What and why.", task: "Fix them again.", assignee: "other", taskId: "task-0001" });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(old.asked.length, 2);
  const retry = old.asked[1] as Extract<HubTasksRequest, { action: "update" }>;
  assert.deepEqual([retry.action, retry.taskId, retry.addMember], ["update", "task-0001", undefined]);
  assert.deepEqual(retry.assignee, { participantId: other.id, handle: "other" });
  assert.match(retry.historyNote ?? "", /Given again to @other: Fix review findings/);
  const requests = storage.current.messages.flatMap((message) => message.metadata?.participantRequest ? [message.metadata.participantRequest] : []);
  assert.equal((requests[0]?.items[0] as { taskPart?: boolean } | undefined)?.taskPart, true, "split on a new server: the member's part");
  const item = requests.at(-1)?.items[0] as { taskPart?: boolean } | undefined;
  assert.equal(item?.taskPart, undefined, "the member's request is the whole task, not a part");
  service.tasks.setAccess(() => server.access);

  // Every task has a type of its board (the User, 2026-12-02): none, or one
  // the board lacks, is refused before a task is made or a member asked.
  const before = server.asked.length;
  const epic = await service.delegateTaskFromTool(mainActor(), { title: "Big thing", description: "What and why.", task: "Do the big thing.", assignee: "other", type: "Epic" });
  assert.equal(epic.code, "invalid_request");
  assert.match(String(epic.reason), /no type "Epic"\. Types: Bug, Feature, Analysis/);
  const untyped = await service.delegateTaskFromTool(mainActor(), { title: "Untyped", description: "What and why.", task: "Do it." });
  assert.equal(untyped.code, "invalid_request");
  assert.match(String(untyped.reason), /needs a type: one of Bug, Feature, Analysis/);
  assert.equal(server.asked.length, before, "no task made, nobody asked");
  assert.equal(participantsOf(storage.current).length, 2, "no member added");

  service.tasks.setAccess(() => undefined);
  // No server linked: no task is made, so no description is asked for.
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
    const given = await service.delegateTaskFromTool(mainActor(), { title, description: "What and why.", task: `Do ${title}.`, type: "Bug", ...(assignee ? { assignee } : {}) });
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
  const tooDeep = await service.delegateTaskFromTool(mainActor(undefined, { participantRequestDepth: 99 }), { title: "Too deep", description: "What and why.", task: "Do it.", assignee: "other", type: "Bug" });
  assert.equal(tooDeep.code, "limit");
  const notAllowed = await service.delegateTaskFromTool(mainActor(["participants.delegate"]), { title: "Not allowed", description: "What and why.", task: "Do it.", assignee: "other", type: "Bug" });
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
    const given = await service.delegateTaskFromTool(mainActor(), { title, description: "What and why.", task: `Do ${title}.`, type: "Bug", assignee: "other" });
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
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Slow server", description: "What and why.", task: "Do it.", assignee: "other", type: "Bug" });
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
  assert.deepEqual(line.metadata?.fromMemberIds, [other.id], "main's reply names whose move it handles");
  assert.match(line.content, /Task "Fix the stop path" is now in Done, moved by @other\./);

  // The same move read again (a restart): no second line, no second wake.
  await service.tasks.tasksChanged({ tasks: [summary({})], deleted: [], boards: [], head: 12 }, 11);
  // Read before the move: nothing; the main session's own move: nothing; an open column: nothing.
  await service.tasks.tasksChanged({ tasks: [summary({ columnSeq: 5 })], deleted: [], boards: [], head: 12 }, 11);
  await service.tasks.tasksChanged({ tasks: [summary({ id: "task-0002", columnSeq: 13, movedBy: "@main" })], deleted: [], boards: [], head: 13 }, 12);
  await service.tasks.tasksChanged({ tasks: [summary({ id: "task-0003", columnSeq: 14, labels: { column: "In review", columnKind: "other" } })], deleted: [], boards: [], head: 14 }, 13);
  // The app's Blocked while its member waits for an answer: the member's card wakes it, not this (taskWaits).
  await service.tasks.tasksChanged({ tasks: [summary({ id: "task-0004", columnSeq: 15, movedBy: "AccordAgents", columnNote: "Waits for answer",
    labels: { column: "Blocked", columnKind: "blocked" } })], deleted: [], boards: [], head: 15 }, 14);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(wakes().length, 1);
  assert.equal(storage.current.messages.filter((message) => message.metadata?.taskWake).length, 1);

  // Members of another chat with the same handles: told, and nobody here is named for it.
  for (const [index, movedBy] of ["@other", "@main"].entries()) {
    await service.tasks.tasksChanged({ tasks: [summary({ id: `task-001${index}`, columnSeq: 20 + index, movedBy, movedIn: "another-chat" })], deleted: [], boards: [], head: 20 + index }, 19 + index);
    await waitFor(() => wakes().length === 2 + index);
  }
  assert.deepEqual(storage.current.messages.filter((message) => message.metadata?.taskWake).map((message) => message.metadata!.fromMemberIds), [[other.id], undefined, undefined]);
  assert.match(storage.current.messages.filter((message) => message.metadata?.taskWake).at(-1)!.content, /moved by @main of another chat\./);
});

test("a move while the task's member still works is folded into its resume when the member finishes: its own Done move", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }),
    // The member moves its task to Done as it finishes, then answers.
    run: async (participant, prompt) => {
      if (participant.id === other.id) {
        server.columns.set(taskId, "done");
        await service.tasks.tasksChanged({ tasks: [summary({ id: taskId, movedBy: "@other", labels: { column: "Done", columnKind: "done" }, columnAt: new Date().toISOString() })], deleted: [], boards: [], head: 12 }, 11);
      }
      return { participant, ok: true, content: participant.id === other.id ? "Blocked on the server." : `Done: ${prompt.slice(0, 20)}`, durationMs: 1 };
    }
  });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  let taskId = "";
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  taskId = String(given.taskId);
  assert.ok(taskId);
  // One turn of the main session: the resume, which says where its task went.
  await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes("Auto-resumed @main")), 5000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const mainTurns = runs.filter((run) => run.participant.id === main.id);
  assert.equal(mainTurns.length, 1, mainTurns.map((run) => run.prompt.slice(0, 120)).join(" | "));
  assert.match(mainTurns[0].prompt, /its task is now in Done \(moved by @other\)/);
  assert.ok(storage.current.messages.some((message) => message.metadata?.taskWake?.taskId === taskId));
});

test("a move while the task's member goes on working for long wakes the idle main session now: its resume is not due until the member's turn ends", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  let release: () => void = () => undefined;
  const memberTurn = new Promise<void>((resolve) => { release = resolve; });
  const { service, storage, runs } = testService({
    conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }),
    run: async (participant, prompt) => {
      // The member keeps working on its task; its request stays running.
      if (participant.id === other.id) await memberTurn;
      return { participant, ok: true, content: participant.id === other.id ? "Finished." : `Noted: ${prompt.slice(0, 20)}`, durationMs: 1 };
    }
  });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  const taskId = String(given.taskId);
  await waitFor(() => runs.some((run) => run.participant.id === other.id), 5000);
  // The member moves its task to Blocked, waiting for the main session, and goes on working.
  await service.tasks.tasksChanged({ tasks: [summary({ id: taskId, movedBy: "@other", labels: { column: "Blocked", columnKind: "blocked" },
    columnNote: "Waits for @main: which API" })], deleted: [], boards: [], head: 12 }, 11);
  try {
    await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes("is now in Blocked")), 3000);
  } finally {
    release();
  }
  assert.ok(storage.current.messages.some((message) => message.metadata?.taskWake?.taskId === taskId));
});

/** A member that keeps its request running until `release`, and a main session that records its turns. */
function longWorkingMember(withBusyMain?: { release: () => void; started: () => void }) {
  const main = mainSession();
  const other = member("other-id", "other");
  let release: () => void = () => undefined;
  const memberTurn = new Promise<void>((resolve) => { release = resolve; });
  const made = testService({
    conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }),
    run: async (participant, prompt) => {
      if (participant.id === other.id) await memberTurn;
      else if (withBusyMain && prompt.includes("busy")) {
        withBusyMain.started();
        await new Promise<void>((resolve) => { withBusyMain.release = resolve; });
      }
      return { participant, ok: true, content: participant.id === other.id ? "Finished." : `Noted: ${prompt.slice(0, 20)}`, durationMs: 1 };
    }
  });
  const server = fakeServer();
  made.service.tasks.setAccess(() => server.access);
  return { ...made, main, other, release: () => release(), server };
}

test("a Done move by the request's own member waits a grace period for its resume; if the member is still at work then, the main session is told", async () => {
  const { service, storage, runs, other, release } = longWorkingMember();
  service.tasks.moveGraceMs = 150;
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  const taskId = String(given.taskId);
  await waitFor(() => runs.some((run) => run.participant.id === other.id), 5000);
  const done = summary({ id: taskId, movedBy: "@other", labels: { column: "Done", columnKind: "done" } });
  await service.tasks.tasksChanged({ tasks: [done], deleted: [], boards: [], head: 12 }, 11);
  const wakes = () => runs.filter((run) => run.participant.id !== other.id && run.prompt.includes("is now in Done"));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(wakes().length, 0, "not told within the grace");
  try {
    await waitFor(() => wakes().length === 1, 3000);
  } finally {
    release();
  }
  assert.equal(storage.current.messages.filter((message) => message.metadata?.taskWake?.taskId === taskId).length, 1);
});

test("a Done move left to its resume is not told twice: the resume that carries the line cancels the grace", async () => {
  const { service, runs, other, release } = longWorkingMember();
  service.tasks.moveGraceMs = 300;
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  const taskId = String(given.taskId);
  await waitFor(() => runs.some((run) => run.participant.id === other.id), 5000);
  await service.tasks.tasksChanged({ tasks: [summary({ id: taskId, movedBy: "@other", labels: { column: "Done", columnKind: "done" } })], deleted: [], boards: [], head: 12 }, 11);
  // The member finishes within the grace: its resume carries the line.
  release();
  await waitFor(() => runs.some((run) => run.participant.id !== other.id && run.prompt.includes("Auto-resumed @main")), 5000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const mainTurns = runs.filter((run) => run.participant.id !== other.id);
  assert.equal(mainTurns.length, 1, mainTurns.map((run) => run.prompt.slice(0, 100)).join(" | "));
  assert.match(mainTurns[0].prompt, /its task is now in Done \(moved by @other\)/);
});

test("a Done move by anyone but the request's member wakes the idle main session at once, while its request runs", async () => {
  const { service, runs, other, release } = longWorkingMember();
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  await waitFor(() => runs.some((run) => run.participant.id === other.id), 5000);
  try {
    await service.tasks.tasksChanged({ tasks: [summary({ id: String(given.taskId), movedBy: "User", labels: { column: "Done", columnKind: "done" } })], deleted: [], boards: [], head: 12 }, 11);
    await waitFor(() => runs.some((run) => run.participant.id !== other.id && run.prompt.includes("is now in Done, moved by User")), 3000);
  } finally {
    release();
  }
});

test("a Blocked move while the main session is busy waits for its turn, then tells it", async () => {
  let release = (): void => undefined;
  const busy = { release, started: () => undefined };
  const { service, storage, runs, main, other, release: releaseMember } = longWorkingMember(busy);
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug" });
  const taskId = String(given.taskId);
  await waitFor(() => runs.some((run) => run.participant.id === other.id), 5000);
  // The main session is in a turn of its own.
  let mainStarted = false;
  busy.started = () => { mainStarted = true; };
  void service.tasks.tasksChanged({ tasks: [summary({ id: "task-9999", title: "busy work", movedBy: "@other", labels: { column: "Blocked", columnKind: "blocked" } })], deleted: [], boards: [], head: 11 }, 10);
  await waitFor(() => mainStarted, 3000);
  const before = runs.filter((run) => run.participant.id === main.id).length;
  await service.tasks.tasksChanged({ tasks: [summary({ id: taskId, movedBy: "@other", columnSeq: 20, labels: { column: "Blocked", columnKind: "blocked" } })], deleted: [], boards: [], head: 20 }, 19);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(runs.filter((run) => run.participant.id === main.id).length, before, "queued behind its turn");
  assert.ok(storage.current.messages.some((message) => message.metadata?.taskWake?.taskId === taskId), "the line is kept");
  busy.release();
  await waitFor(() => runs.filter((run) => run.participant.id === main.id).length === before + 1, 3000);
  releaseMember();
});

test("finished work nobody moved: a task answered while still In progress has its resume ask the main session to move it", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  const resumeOf = async (title: string): Promise<string> => {
    const given = await service.delegateTaskFromTool(mainActor(), { title, description: "What and why.", task: `Do ${title}.`, assignee: "other", type: "Bug" });
    assert.equal(given.ok, true, JSON.stringify(given));
    if (title === "Reviewed") server.columns.set(String(given.taskId), "in-review");
    await waitFor(() => runs.some((run) => run.participant.id === main.id && run.prompt.includes(`task "${title}"`)), 5000);
    return runs.find((run) => run.participant.id === main.id && run.prompt.includes(`task "${title}"`))!.prompt;
  };
  // The User, 2026-12-02: agents keep their tasks current, the app does not guess.
  const stuck = await resumeOf("Left behind");
  assert.match(stuck, /answered \(message [^)]+\); its task \S+ is still in In progress on the board: move it to where the work stands \(In review or Done\) with app_tasks_update, or block it with app_tasks_block when it waits for an answer/);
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
  // Its member still at work: its resume comes when its whole turn ends (the User, 2026-12-13).
  assert.equal(taskResume(conversation, "main-id", task), "none");
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "@other", labels: { column: "Blocked", columnKind: "blocked" } }), "none", "Blocked: told at once");
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "User", labels: { column: "Done", columnKind: "done" } }), "none", "another's move: told at once");
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "@other", labels: { column: "Done", columnKind: "done" } }), "late", "its own Done: left to its resume for a while");
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "@Other", labels: { column: "Done", columnKind: "done" } }), "late", "the mover's case does not matter");
  const batch = request.metadata!.participantRequest!;
  batch.items[0].status = "answered";
  assert.equal(taskResume(conversation, "main-id", task), "due", "answered, its resume not out yet");
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "User", labels: { column: "Blocked", columnKind: "blocked" } }), "due", "its reply is in: the resume carries it");
  // Another task of the same turn still at work: the group's resume waits for it, hours maybe.
  const sibling = structuredClone(request) as ChatMessage;
  sibling.id = "request-2";
  sibling.metadata!.participantRequest!.id = "batch-2";
  sibling.metadata!.participantRequest!.items[0] = { ...sibling.metadata!.participantRequest!.items[0], taskId: "task-0002", targetHandle: "third", status: "running" };
  (batch as { delegation?: unknown }).delegation = { turnId: "turn-1" };
  (sibling.metadata!.participantRequest as { delegation?: unknown }).delegation = { turnId: "turn-1" };
  conversation.messages.push(sibling);
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "User", labels: { column: "Blocked", columnKind: "blocked" } }), "none", "answered, but the group waits for another task");
  sibling.metadata!.participantRequest!.items[0].status = "answered";
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "User", labels: { column: "Blocked", columnKind: "blocked" } }), "due", "all of the group answered");
  conversation.messages.pop();
  (batch as { delegation?: unknown }).delegation = undefined;
  assert.equal(taskResume(conversation, "main-id", { ...task, movedBy: "@Other", labels: { column: "Done", columnKind: "done" } }), "due", "answered: due whatever the case of the mover");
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
  const progress: Array<{ plan?: unknown; state?: string; activity?: string; partialContent?: string }> = [];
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
          out({ kind: "tool", text: "Running tests\n", activityKind: "command", activityStatus: "started" });
          out({ kind: "text", text: "Working on fix..." });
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
    const callback = args[1] as ((value: { agentProgress?: { plan?: unknown; state?: string; activity?: string; partialContent?: string } }) => void) | undefined;
    args[1] = (value: { agentProgress?: { plan?: unknown; state?: string; activity?: string; partialContent?: string } }) => {
      progress.push({
        plan: value.agentProgress?.plan,
        state: value.agentProgress?.state,
        activity: value.agentProgress?.activity,
        partialContent: value.agentProgress?.partialContent
      });
      callback?.(value);
    };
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
  const runningAfterPlan = progress.filter((entry) => entry.state === "running" && (entry.partialContent || entry.activity === "Running tests"));
  assert.ok(runningAfterPlan.length > 0, "subsequent tool/text frames were emitted");
  for (const frame of runningAfterPlan) {
    assert.deepEqual(frame.plan, [{ text: "Repro", status: "completed" }, { text: "Fix", status: "pending" }], "plan is preserved on subsequent live text/tool frames");
  }
  await ask("Second turn", "t2");
  await waitFor(() => storage.current.messages.some((message) => message.participantId === other.id && message.content.startsWith("Done 2")), 5000);
  const secondReply = storage.current.messages.find((message) => message.participantId === other.id && message.content.startsWith("Done 2"))!;
  assert.deepEqual(secondReply.metadata?.plan, [{ id: "1", text: "Repro", status: "completed" }, { id: "2", text: "Fix", status: "completed" }]);
  assert.ok(runs.length >= 2);
});

test("work off the board (onBoard false) makes no task: the member is asked, nothing reaches the server; a new board task needs a short description", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const server = fakeServer();
  service.tasks.setAccess(() => server.access);
  // A one-off check: no type, no description, no task (the User, 2026-12-03).
  const check = await service.delegateTaskFromTool(mainActor(), { title: "Check the logs", task: "Is the server up?", assignee: "other", onBoard: false });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.taskId, undefined);
  assert.equal(server.asked.length, 0, "nothing on the board");
  const requestOf = () => storage.current.messages.flatMap((message) => message.metadata?.participantRequest ? [message.metadata.participantRequest] : []).at(-1)!.items[0];
  const item = requestOf();
  assert.equal(item.targetParticipantId, other.id);
  assert.equal(item.taskId, undefined);
  await waitFor(() => runs.some((run) => run.participant.id === other.id));
  assert.doesNotMatch(runs.find((run) => run.participant.id === other.id)!.prompt, /on the project's board/);

  for (const [label, input, reason] of [
    ["no description", { title: "New", task: "Do it.", assignee: "other", type: "Bug" }, /needs a description/],
    ["a brief as description", { title: "New", task: "Do it.", description: "x".repeat(1_001), assignee: "other", type: "Bug" }, /at most 1000 characters/],
    ["off the board, given again", { title: "Again", task: "Do it.", assignee: "other", taskId: "task-0001", onBoard: false }, /leave onBoard out/],
    ["off the board, for itself", { title: "Mine", task: "Do it.", assignee: "self", onBoard: false }, /just do the work/]
  ] as const) {
    const refused = await service.delegateTaskFromTool(mainActor(), input);
    assert.equal(refused.code, "invalid_request", label);
    assert.match(String(refused.reason), reason, label);
  }
  assert.equal(server.asked.length, 0, "nothing made");
  assert.equal(participantsOf(storage.current).length, 2, "nobody added");
});

test("a task given to a second member is split on the server: that member is asked for its part, with the part's rules", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const third = member("third-id", "third");
  const { service, storage, runs } = testService({ conversation: mainSessionChat([main, other, third], { participantSessions: [sessionRecord(main, "s")] }) });
  const asked: HubTasksRequest[] = [];
  service.tasks.setAccess(() => ({
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "board") return { ok: true, value: defaultTaskBoard("") as unknown as T };
      if (request.action === "list") return { ok: true, value: { board: defaultTaskBoard(""), tasks: [], doneTotals: {} } as unknown as T };
      asked.push(request);
      // The server split it: the main session leads it, both members do parts.
      return { ok: true, value: { id: "task-0001", version: 4, labels: { column: "In progress", columnKind: "working", type: "Feature" },
        assignee: { participantId: main.id, handle: "main" },
        members: [{ participantId: other.id, handle: "other", column: "in-progress" }, { participantId: third.id, handle: "third", column: "backlog" }] } as unknown as T };
    }
  }));
  const given = await service.delegateTaskFromTool(mainActor(), { title: "The server part", task: "Store the members.", assignee: "third", taskId: "task-0001" });
  assert.equal(given.ok, true, JSON.stringify(given));
  assert.deepEqual((asked[0] as { addMember?: unknown }).addMember, { participantId: third.id, handle: "third" });
  assert.deepEqual(given.task, { column: "In progress", type: "Feature", version: 4, members: 2 });
  const item = storage.current.messages.flatMap((message) => message.metadata?.participantRequest ? [message.metadata.participantRequest] : []).at(-1)!.items[0];
  assert.deepEqual([item.taskId, item.taskPart], ["task-0001", true]);
  await waitFor(() => runs.some((run) => run.participant.id === third.id));
  assert.match(runs.find((run) => run.participant.id === third.id)!.prompt, /your part of task task-0001/);
});

test("a split task whose member's part waits for an answer is still at work: its lead is neither asked to move it nor told it was left there", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  const board = defaultTaskBoard("");
  const split = (id: string, part: Record<string, unknown>) => ({
    id, title: id, column: "in-progress", assignee: { participantId: main.id, handle: "main" },
    labels: { column: "In progress", columnKind: "working" }, members: [{ participantId: other.id, handle: "other", ...part }]
  });
  const tasks = [
    split("task-working", { column: "in-progress" }),
    // Its member asked a question: its part stands in Blocked, held there by the app for the answer.
    split("task-held", { column: "blocked", heldForAnswer: true }),
    // Blocked by its member, with its reason: nobody works on it.
    split("task-blocked", { column: "blocked", note: "Waits for the keys" }),
    split("task-reviewed", { column: "in-review" })
  ];
  service.tasks.setAccess(() => ({
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "list") return { ok: true, value: { board, tasks, doneTotals: {} } as unknown as T };
      return { ok: true, value: board as unknown as T };
    }
  }));
  const ids = tasks.map((task) => task.id);
  assert.deepEqual([...(await service.tasks.stillInWork("conversation-1", main.id, ids)).keys()], ["task-blocked", "task-reviewed"]);
  // The lead had these tasks in this chat; its next turn is told only of those nobody works on.
  const conversation = { id: "conversation-1", metadata: {}, messages: [{ id: "request-1", metadata: { participantRequest: { items: ids.map((taskId) => ({ taskId, targetParticipantId: main.id })) } } }] };
  const note = await service.tasks.leftInWork(conversation as never, main.id, "trigger-1");
  assert.match(note ?? "", /Your tasks task-blocked "task-blocked", task-reviewed "task-reviewed" are still in In progress/);
});

test("a delegation's checklist goes on its task: a new task's items, a rework's to add; one that does not read is refused before anything, one the task cannot take is left out with a note", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const full = (request: HubTasksRequest) => request.action === "update" && (request as { checklist?: unknown }).checklist ? "A task's checklist keeps at most 50 items." : undefined;
  let refuse: ((request: HubTasksRequest) => string | undefined) | undefined;
  const server = fakeServer((request) => refuse?.(request), { keepsChecklists: true });
  service.tasks.setAccess(() => server.access);
  const items = ["Close the Jira ticket", "Remove the worktree"];
  const given = await service.delegateTaskFromTool(mainActor(), { title: "Fix the stop path", description: "What and why.", task: "Fix it.", assignee: "other", type: "Bug", checklist: items });
  assert.equal(given.ok, true, JSON.stringify(given));
  const create = server.asked[0] as Extract<HubTasksRequest, { action: "create" }>;
  assert.deepEqual([create.action, create.checklist], ["create", { add: items }]);
  assert.deepEqual([(given.task as { checklist?: string }).checklist, given.taskNote], ["0/2 done", undefined], "the answer shows the items went on");

  // Rework: the items go as ones to add; the server adds those the task lacks.
  const rework = await service.delegateTaskFromTool(mainActor(), { title: "Rework", task: "Fix the findings.", assignee: "other", taskId: "task-0001", checklist: ["Remove the worktree", "Stop the services"] });
  assert.equal(rework.ok, true, JSON.stringify(rework));
  assert.deepEqual((server.asked[1] as { checklist?: unknown }).checklist, { add: ["Remove the worktree", "Stop the services"] });

  // A checklist that does not read is refused in the server's words, before a task is made or a member asked.
  const before = { asked: server.asked.length, members: participantsOf(storage.current).length, batches: delegationBatches(storage.current).length };
  for (const [checklist, message, onBoard] of [
    [["  "], /A checklist item has text\./],
    [["x".repeat(201)], /at most 200 characters/],
    [Array.from({ length: 51 }, (_, index) => `Item ${index}`), /at most 50 items/],
    ["Close it", /checklist is a list of texts/],
    [["Close it"], /off the board \(onBoard false\) there is none/, false]
  ] as Array<[unknown, RegExp, boolean?]>) {
    const refused = await service.delegateTaskFromTool(mainActor(), { title: "Bad", description: "What and why.", task: "Do it.", type: "Bug", checklist, ...(onBoard === false ? { onBoard } : {}) });
    assert.equal(refused.code, "invalid_request", JSON.stringify(checklist).slice(0, 40));
    assert.match(String(refused.reason), message);
  }
  assert.deepEqual({ asked: server.asked.length, members: participantsOf(storage.current).length, batches: delegationBatches(storage.current).length }, before, "nothing made, nobody asked");

  // A rework whose items the task cannot take (past its limit): given again without them, and the answer says so.
  refuse = full;
  const past = await service.delegateTaskFromTool(mainActor(), { title: "Rework", task: "Again.", assignee: "other", taskId: "task-0001", checklist: ["One more"] });
  assert.equal(past.ok, true, JSON.stringify(past));
  assert.deepEqual(server.asked.slice(-2).map((request) => (request as { checklist?: unknown }).checklist), [{ add: ["One more"] }, undefined]);
  assert.match(String(past.taskNote), /^A task's checklist keeps at most 50 items\. The task was given again without these checklist items: it keeps the ones it has\.$/);
  refuse = undefined;

  // A server from before checklists makes the task and drops the items: the answer says they were not kept.
  const old = fakeServer();
  service.tasks.setAccess(() => old.access);
  const unkept = await service.delegateTaskFromTool(mainActor(), { title: "Old server", description: "What and why.", task: "Do it.", assignee: "other", type: "Bug", checklist: items });
  assert.equal(unkept.ok, true, JSON.stringify(unkept));
  assert.equal(unkept.taskNote, CHECKLIST_NOT_KEPT_NOTE);
  // No checklist asked: no note about one.
  const plain = await service.delegateTaskFromTool(mainActor(), { title: "Plain", description: "What and why.", task: "Do it.", assignee: "other", type: "Bug" });
  assert.equal(plain.taskNote, undefined);
});

test("a delegation's papers go on its task, and the answer says when their questions block it; one the task cannot take is left out alone, with a note", async () => {
  const main = mainSession();
  const other = member("other-id", "other");
  const { service, storage } = testService({ conversation: mainSessionChat([main, other], { participantSessions: [sessionRecord(main, "s")] }) });
  chatParts(service).participantRequests.startDeferredParticipantRequestRunners = () => undefined;
  const use = (server: ReturnType<typeof fakeServer>) => { service.tasks.setAccess(() => server.access); return server.asked as Array<{ action: string; addPapers?: string[]; checklist?: unknown }>; };
  const give = (extra: Record<string, unknown>) => service.delegateTaskFromTool(mainActor(), { title: "Build the export", description: "What and why.", task: "Build it.", assignee: "other", type: "Feature", ...extra });
  const asked = use(fakeServer(undefined, { asksOfPapers: true }));
  assert.equal((await give({ papers: ["plan-1", " plan-1 "] })).taskNote, PAPERS_ASK_NOTE);
  assert.equal((await give({ papers: ["plan-1"], taskId: "task-0001" })).taskNote, PAPERS_ASK_NOTE);
  assert.deepEqual(asked.map(({ action, addPapers }) => [action, addPapers]), [["create", ["plan-1"]], ["update", ["plan-1"]]]);

  // What does not read is refused before anything is made or asked.
  const batches = delegationBatches(storage.current).length;
  for (const [extra, message] of [
    [{ papers: "plan-1" }, /papers is a list/], [{ papers: Array.from({ length: 21 }, (_, index) => `p${index}`) }, /at most 20 papers/],
    [{ papers: ["plan-1"], onBoard: false }, /off the board/], [{ papers: ["plan-1"], task: "" }, /papers belong/]
  ] as Array<[Record<string, unknown>, RegExp]>) assert.match(String((await give(extra)).reason), message);
  assert.deepEqual([asked.length, delegationBatches(storage.current).length], [2, batches]);

  // A paper called a checklist is no refusal of the checklist.
  const refusal = `The paper "Release checklist" has no text yet, its proposals are still collected: attach it once its first text is written.`;
  const retried = use(fakeServer((request) => ((request as { addPapers?: unknown }).addPapers ? refusal : undefined), { keepsChecklists: true }));
  assert.equal((await give({ papers: ["draft-1"], checklist: ["Close it"] })).taskNote, `${refusal} The task was put on the board without these papers; attach them with app_tasks_update (addPapers).`);
  assert.deepEqual(retried.map(({ addPapers, checklist }) => [addPapers, checklist]), [[["draft-1"], { add: ["Close it"] }], [undefined, { add: ["Close it"] }]]);
  // A server from before papers on tasks.
  use(fakeServer());
  assert.equal((await give({ papers: ["plan-1"] })).taskNote, PAPERS_NOT_KEPT_NOTE);
});
