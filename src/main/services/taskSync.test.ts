import assert from "node:assert/strict";
import test from "node:test";
import type { HubTasksRequest, TaskResult, TaskSummary } from "../../shared/tasks";
import type { ChatBackgroundTasksEvent, Conversation } from "../../shared/types";
import { BackgroundTasks } from "./chat/turns/backgroundTasks";
import { TaskSync } from "./taskSync";

function task(patch: Partial<TaskSummary>): TaskSummary {
  return {
    id: "task-0001", project: "", title: "Fix", column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 1,
    createdAt: "", updatedAt: "", createdBy: "@main", updatedBy: "@main", columnAt: "", columnSeq: 1, movedBy: "@main",
    assignee: { participantId: "nora-id", handle: "nora" }, labels: {}, ...patch
  };
}

function chat(patch: Record<string, unknown> = {}, messages: unknown[] = []): Conversation {
  return { id: "chat-1", messages, metadata: { participants: [{ id: "nora-id", handle: "nora" }], ...patch } } as unknown as Conversation;
}

test("an open task gets its assignee's plan and live state, each sent once, and nothing for others' members", async () => {
  const sent: HubTasksRequest[] = [];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: [task({}), task({ id: "task-0002", assignee: undefined })] } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as HubTasksRequest);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  await sync.refresh();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Running npm test",
    plan: [{ text: "Repro", status: "completed" }, { text: "Fix", status: "in_progress" }] } });
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "other-id", participantLabel: "@other", state: "running", plan: [{ text: "X", status: "pending" }] } });
  sync.noteChat(chat({ activeRunIds: ["run-1"], participantRunIds: { "nora-id": ["run-1"] } }));
  await sync.settle();
  const first = sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>;
  assert.equal(first.entries.length, 1);
  assert.deepEqual(first.entries[0].plan, [{ text: "Repro", status: "completed" }, { text: "Fix", status: "in_progress" }]);
  assert.ok(first.entries[0].live, "live state sent");
  const count = sent.length;
  // The same again: nothing sent.
  sync.noteChat(chat({ activeRunIds: ["run-1"], participantRunIds: { "nora-id": ["run-1"] } }));
  await sync.settle();
  assert.equal(sent.length, count);
  // Removed from the chat, then the chat archived.
  sync.noteChat(chat({ participants: [] }));
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "removed");
  sync.noteChat(chat({ archived: true }));
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "archived");
  // Another chat's snapshot touches nothing.
  sync.noteChat({ ...chat({ participants: [] }), id: "chat-9" });
  await sync.settle();
  assert.equal((sent.at(-1) as Extract<HubTasksRequest, { action: "sync" }>).entries[0].live?.state, "archived");
});

test("a task closed while its assignee is still at it keeps its plan current until that turn ends, then is let go", async () => {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  let open = [task({})];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  const running = chat({ activeRunIds: ["run-1"] }, [{ id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "", createdAt: "", metadata: { runId: "run-1" } }]);
  const progress = (plan: Array<{ text: string; status: "completed" | "in_progress" | "pending" }>) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "",
    agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Writing", plan } });
  await sync.refresh();
  progress([{ text: "Write", status: "in_progress" }, { text: "Check", status: "pending" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(sent.at(-1)?.entries[0].live?.state, "running");
  // Nora moves her own task to Done and goes on checking.
  open = [];
  await sync.refresh();
  progress([{ text: "Write", status: "completed" }, { text: "Check", status: "completed" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.deepEqual(sent.at(-1)?.entries[0].plan, [{ text: "Write", status: "completed" }, { text: "Check", status: "completed" }]);
  // Her turn ends: its last state goes, and the task is let go.
  sync.noteChat(chat());
  await sync.settle();
  assert.equal(sent.at(-1)?.entries[0].live?.state, "idle");
  const count = sent.length;
  progress([{ text: "Other work", status: "in_progress" }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(sent.length, count, "a closed task is not written again");
});

function recorder(open: () => TaskSummary[]) {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open() } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  const entries = (taskId: string) => sent.flatMap((request) => request.entries).filter((entry) => entry.taskId === taskId);
  return { sync, sent, entries };
}

/** Nora's turn in progress; with a request, the turn answers the first one. */
const runningChat = (extra: Array<{ id: string }> = []) => chat({ activeRunIds: ["run-1"] },
  [...extra, { id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "", createdAt: "2026-12-02T10:00:00.000Z",
    metadata: { runId: "run-1", ...(extra[0] ? { parentMessageId: extra[0].id } : {}) } }]);

test("a live state still waiting to go when the open tasks are read again goes all the same", async () => {
  const { sync, entries } = recorder(() => [task({})]);
  await sync.refresh();
  sync.noteChat(runningChat());
  // Something else changed on the server meanwhile: the open tasks are read again before the send.
  await sync.refresh();
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "running");
});

test("a member's new step goes to the board on its own, without waiting for the chat's next save", async () => {
  const { sync, entries } = recorder(() => [task({})]);
  await sync.refresh();
  sync.noteChat(runningChat());
  await sync.settle();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Running npm test" } });
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.step, "Running npm test");
});

test("a member's plan goes to the task it works on now: never to a task given it later, never over its other open task", async () => {
  let open = [task({})];
  const { sync, entries } = recorder(() => open);
  const plan = (steps: string[]) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: {
    participantId: "nora-id", participantLabel: "@nora", state: "running", plan: steps.map((text) => ({ text, status: "completed" as const })) } });
  await sync.refresh();
  plan(["A1", "A2"]);
  sync.noteChat(chat());
  await sync.settle();
  assert.deepEqual(entries("task-0001").at(-1)?.plan?.map((step) => step.text), ["A1", "A2"]);
  // Task A waits in review; Nora is given task B.
  open = [task({}), task({ id: "task-0002", title: "B" })];
  await sync.refresh();
  sync.noteChat(chat());
  await sync.settle();
  assert.equal(entries("task-0002").some((entry) => entry.plan), false, "B does not get A's finished plan");
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "B", taskId: "task-0002", status: "running" }] } } };
  sync.noteChat(runningChat([request]));
  plan(["A1", "A2", "B1"]);
  await sync.settle();
  assert.deepEqual(entries("task-0002").at(-1)?.plan?.map((step) => step.text), ["A1", "A2", "B1"]);
  assert.deepEqual(entries("task-0001").filter((entry) => entry.plan).at(-1)?.plan?.map((step) => step.text), ["A1", "A2"], "A keeps its own plan");
  // Her work on B ends (QA 2026-12-02): B's plan stays B's.
  const answered = { ...request, metadata: { participantRequest: { ...request.metadata.participantRequest,
    items: [{ ...request.metadata.participantRequest.items[0], status: "answered" }] } } };
  sync.noteChat(chat({}, [answered]));
  await sync.settle();
  assert.deepEqual(entries("task-0001").filter((entry) => entry.plan).at(-1)?.plan?.map((step) => step.text), ["A1", "A2"], "A still keeps its own plan");
});

test("a member at work on one of its tasks neither runs nor waits on its other open task", async () => {
  const { sync, entries } = recorder(() => [task({}), task({ id: "task-0002", title: "B" })]);
  await sync.refresh();
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "B", taskId: "task-0002", status: "running" }] } } };
  sync.noteChat(runningChat([request]));
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Writing B" } });
  await sync.settle();
  assert.equal(entries("task-0002").at(-1)?.live?.state, "running");
  assert.equal(entries("task-0002").at(-1)?.live?.step, "Writing B");
  assert.equal(entries("task-0001").at(-1)?.live?.state, "idle", "A waits in review; its member works on B");
});

test("a plan made at work on a task the board was not read for yet goes to it once it is", async () => {
  let open: TaskSummary[] = [];
  const { sync, entries } = recorder(() => open);
  await sync.refresh();
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "B", taskId: "task-0002", status: "running" }] } } };
  sync.noteChat(runningChat([request]));
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running",
    plan: [{ text: "B1", status: "in_progress" }] } });
  open = [task({ id: "task-0002", title: "B" })];
  await sync.refresh();
  await sync.settle();
  assert.deepEqual(entries("task-0002").at(-1)?.plan, [{ text: "B1", status: "in_progress" }]);
});

test("a member's turn belongs to the request it answers, not to one queued behind it", async () => {
  const { sync, entries } = recorder(() => [task({}), task({ id: "task-0002", title: "B" })]);
  await sync.refresh();
  const request = (id: string, taskId: string, at: string) => ({ id, role: "participant", participantId: "main-id", content: "", createdAt: at, metadata: { participantRequest: {
    id: `batch-${id}`, items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: taskId, taskId, status: "running" }] } } });
  const a = request("qa", "task-0001", "2026-12-02T09:00:00.000Z");
  const b = request("qb", "task-0002", "2026-12-02T09:01:00.000Z");
  // Nora works on A; B waits behind it (its item reads "running" already).
  sync.noteChat(runningChat([a, b]));
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running",
    plan: [{ text: "A1", status: "in_progress" }] } });
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "running");
  assert.deepEqual(entries("task-0001").at(-1)?.plan, [{ text: "A1", status: "in_progress" }]);
  assert.equal(entries("task-0002").some((entry) => entry.plan || entry.live?.state === "running"), false, "B is not started");
  // A's turn ended on a choice for the User; Nora goes on with B.
  const choice = { id: "c", role: "participant", participantId: "nora-id", status: "done", content: "Which?", createdAt: "2026-12-02T09:30:00.000Z",
    metadata: { parentMessageId: "qa", pendingChoice: { status: "pending" } } };
  const onB = chat({ activeRunIds: ["run-2"] }, [a, b, choice, { id: "m2", role: "participant", participantId: "nora-id", status: "pending", content: "",
    createdAt: "2026-12-02T09:31:00.000Z", metadata: { runId: "run-2", parentMessageId: "qb" } }]);
  sync.noteChat(onB);
  await sync.settle();
  // Her turn on B did not go on from A's card: A still waits for the User.
  assert.equal(entries("task-0001").at(-1)?.live?.state, "waiting", "A waits for the User's answer");
  assert.equal(entries("task-0002").at(-1)?.live?.state, "running", "B runs");
});

test("a turn that goes on from a request (after a compaction) is its task's; one that answers two requests at once is both tasks'", async () => {
  const { sync, entries } = recorder(() => [task({}), task({ id: "task-0002", title: "B" }), task({ id: "task-0003", title: "C" })]);
  await sync.refresh();
  const request = (id: string, taskId: string) => ({ id, role: "participant", participantId: "main-id", content: "", createdAt: "2026-12-02T09:00:00.000Z", metadata: {
    participantRequest: { id: `batch-${id}`, items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: taskId, taskId, status: "running" }] } } });
  const turn = (metadata: Record<string, unknown>) => ({ id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "",
    createdAt: "2026-12-02T10:00:00.000Z", metadata: { runId: "run-1", ...metadata } });
  const plan = (text: string) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora",
    state: "running", plan: [{ text, status: "in_progress" }] } });
  // Resumed after its own compaction: its trigger is the app's event, its batch is A's.
  const event = { id: "e", role: "system", content: "Compacted.", createdAt: "2026-12-02T09:59:00.000Z" };
  sync.noteChat(chat({ activeRunIds: ["run-1"] }, [request("qa", "task-0001"), event, turn({ parentMessageId: "e", sourceMessageId: "e", participantRequestBatchId: "batch-qa" })]));
  plan("A after compaction");
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "running");
  assert.equal(entries("task-0001").at(-1)?.plan?.[0]?.text, "A after compaction");
  assert.equal(entries("task-0002").some((entry) => entry.plan), false);
  // B and C went out together in one turn.
  sync.noteChat(chat({ activeRunIds: ["run-1"] }, [request("qb", "task-0002"), request("qc", "task-0003"),
    turn({ parentMessageId: "qb", sourceMessageId: "qb", combinedRequestMessageIds: ["qc"] })]));
  plan("B and C");
  await sync.settle();
  for (const id of ["task-0002", "task-0003"]) {
    assert.equal(entries(id).at(-1)?.live?.state, "running", id);
    assert.equal(entries(id).at(-1)?.plan?.[0]?.text, "B and C", id);
  }
  assert.equal(entries("task-0001").at(-1)?.live?.state, "idle");
  assert.equal(entries("task-0001").filter((entry) => entry.plan).at(-1)?.plan?.[0]?.text, "A after compaction", "A keeps its plan");
  // A card raised in that turn holds both tasks.
  sync.noteChat(chat({ activeRunIds: ["run-1"], pendingAppToolApprovals: [{ id: "card", status: "pending", requesterParticipantId: "nora-id",
    toolName: "app_tool_permission", createdAt: "2026-12-02T10:01:00.000Z", resumeContext: { runId: "run-1", triggerMessageId: "qb", participantRequestBatchId: "batch-qb" } }] },
  [request("qb", "task-0002"), request("qc", "task-0003"), turn({ parentMessageId: "qb", sourceMessageId: "qb", combinedRequestMessageIds: ["qc"] })]));
  await sync.settle();
  assert.equal(entries("task-0002").at(-1)?.live?.state, "waiting");
  assert.equal(entries("task-0003").at(-1)?.live?.state, "waiting");
  // On A again, she asked another member; her turn goes on with its answer.
  const own = { id: "ask", role: "participant", participantId: "nora-id", content: "", createdAt: "2026-12-02T10:10:00.000Z", metadata: {
    parentMessageId: "qa", sourceMessageId: "qa", participantRequest: { id: "batch-ask", requesterParticipantId: "nora-id",
      items: [{ targetParticipantId: "drew-id", targetHandle: "drew", prompt: "?", status: "answered" }] } } };
  sync.noteChat(chat({ activeRunIds: ["run-1"] }, [request("qa", "task-0001"), own, { id: "line", role: "system", content: "@drew answered.", createdAt: "2026-12-02T10:11:00.000Z" },
    turn({ parentMessageId: "line", sourceMessageId: "line", participantRequestBatchId: "batch-ask" })]));
  plan("A after drew");
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "running");
  assert.equal(entries("task-0001").at(-1)?.plan?.[0]?.text, "A after drew");
});

test("a task given to another member drops the last one's state, on the server too, until its chat says the new one's", async () => {
  let open = [task({})];
  const { sync, entries } = recorder(() => open);
  await sync.refresh();
  sync.noteChat(runningChat());
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "running");
  // Given to Drew; the open tasks are read twice before the send (the server still has Nora's).
  open = [task({ assignee: { participantId: "drew-id", handle: "drew" }, live: { state: "running", since: "2026-12-02T09:00:00.000Z" } })];
  await sync.refresh();
  await sync.refresh();
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live, null, "nora's running is not drew's");
  assert.equal(entries("task-0001").at(-1)?.plan, null, "nor her plan");
  // Drew's chat says how he is doing: it goes, even when it reads as Nora's did.
  open = [task({ assignee: { participantId: "drew-id", handle: "drew" } })];
  await sync.refresh();
  sync.noteChat(chat({ participants: [{ id: "nora-id", handle: "nora" }, { id: "drew-id", handle: "drew" }] }));
  await sync.settle();
  assert.equal(entries("task-0001").at(-1)?.live?.state, "idle");
});

test("a task given to another member while a send is on its way keeps the new member's clearing", async () => {
  let open = [task({})];
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  let release!: () => void;
  let hold = false;
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      if (hold) await new Promise<void>((resolve) => { release = resolve; });
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z") });
  await sync.refresh();
  hold = true;
  sync.noteChat(runningChat());
  const sending = sync.settle();
  await new Promise((resolve) => setTimeout(resolve, 10));
  // Given to Drew while Nora's state is on its way.
  open = [task({ assignee: { participantId: "drew-id", handle: "drew" } })];
  await sync.refresh();
  hold = false;
  release();
  await sending;
  await sync.settle();
  const last = sent.at(-1)?.entries.find((entry) => entry.taskId === "task-0001");
  assert.equal(last?.live, null, "Nora's state is cleared for Drew after all");
});

test("background tasks alone are their own state, beside a turn they are counted; a turn ended waiting on members says whom (the User, 2026-12-02)", async () => {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: [task({})] } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  let background: Record<string, Array<{ id: string; label: string }>> = { "nora-id": [{ id: "b1", label: "npm run build" }, { id: "b2", label: "tail -f log" }] };
  const sync = new TaskSync({
    access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z"),
    backgroundTasks: () => background as never
  });
  await sync.refresh();
  // No turn: only its CLI's background tasks run.
  const idle = chat();
  sync.noteChat(idle);
  await sync.settle();
  assert.deepEqual(sent.at(-1)?.entries[0].live, { state: "background", backgroundTasks: 2, backgroundLabels: ["npm run build", "tail -f log"], since: "2026-12-02T10:00:00.000Z" });
  // A turn starts beside them: Running, with the count.
  const running = chat({ activeRunIds: ["run-1"] }, [{ id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "", createdAt: "", metadata: { runId: "run-1" } }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(sent.at(-1)?.entries[0].live?.state, "running");
  assert.equal(sent.at(-1)?.entries[0].live?.backgroundTasks, 2);
  // The turn ends, the background work ends: told when the work changes, without a save of the chat.
  sync.noteChat(idle);
  background = {};
  sync.noteBackground({ conversationId: "chat-1", participantId: "nora-id", tasks: [] });
  await sync.settle();
  assert.deepEqual(sent.at(-1)?.entries[0].live, { state: "idle", since: "2026-12-02T10:00:00.000Z" });
  // Its turn on the task ended waiting on a member it asked: whom.
  const at = "2026-12-02T09:00:00.000Z";
  const waiting = chat({}, [
    { id: "req", role: "participant", participantId: "main-id", status: "done", content: "", createdAt: at, metadata: { participantRequest: {
      id: "batch-1", requesterParticipantId: "main-id", requesterHandle: "main", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", status: "running", taskId: "task-0001",
        replyMessageId: "reply" }] } } },
    { id: "ask", role: "participant", participantId: "nora-id", status: "done", content: "", createdAt: at, metadata: { participantRequest: {
      id: "batch-2", requesterParticipantId: "nora-id", requesterHandle: "nora", items: [{ targetParticipantId: "drew-id", targetHandle: "drew", status: "running" }] } } },
    { id: "reply", role: "participant", participantId: "nora-id", status: "done", content: "Asked @drew.", createdAt: at, metadata: { requestAnswer: { state: "interim", waitingOn: ["ask"] } } }
  ]);
  sync.noteChat(waiting);
  await sync.settle();
  assert.deepEqual(sent.at(-1)?.entries[0].live?.waitsFor, ["drew"]);
  assert.equal(sent.at(-1)?.entries[0].live?.state, "idle");
});

test("background work that went away without its CLI saying it ended is \"Background stopped\" with what it was, until its member works on the task again or it moves; a normal end is not (the User, 2026-12-02)", async () => {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  let open = [task({})];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  let clock = new Date("2026-12-02T10:00:00.000Z");
  let background: Record<string, Array<{ label: string; messageId?: string }>> = { "nora-id": [{ label: "npm run soak" }] };
  const sync = new TaskSync({ access: () => access, log: () => undefined, debounceMs: 5, now: () => clock, backgroundTasks: () => background as never });
  const live = () => sent.at(-1)?.entries.find((entry) => entry.taskId === "task-0001")?.live;
  await sync.refresh();
  const idle = chat();
  sync.noteChat(idle);
  await sync.settle();
  assert.deepEqual(live(), { state: "background", backgroundTasks: 1, backgroundLabels: ["npm run soak"], since: "2026-12-02T10:00:00.000Z" });
  // Its process went away with it running (a kill, a crash).
  clock = new Date("2026-12-02T10:05:00.000Z");
  background = {};
  sync.noteBackground({ conversationId: "chat-1", participantId: "nora-id", tasks: [], lost: true });
  await sync.settle();
  assert.deepEqual(live(), { state: "background-stopped", backgroundLabels: ["npm run soak"], since: "2026-12-02T10:05:00.000Z" });
  // Later saves of the chat with nobody on the task do not turn it into idle.
  const count = sent.length;
  clock = new Date("2026-12-02T10:30:00.000Z");
  sync.noteChat(chat({ warnings: ["x"] }));
  await sync.settle();
  assert.equal(sent.length, count, "kept: nothing new to send");
  // Its member works on the task again: that state.
  const running = chat({ activeRunIds: ["run-1"] }, [{ id: "m", role: "participant", participantId: "nora-id", status: "pending", content: "", createdAt: "", metadata: { runId: "run-1" } }]);
  sync.noteChat(running);
  await sync.settle();
  assert.equal(live()?.state, "running");

  // A normal end: the CLI said it ended before its process went away.
  background = { "nora-id": [{ label: "npm run build" }] };
  sync.noteChat(idle);
  await sync.settle();
  assert.equal(live()?.state, "background");
  background = {};
  sync.noteBackground({ conversationId: "chat-1", participantId: "nora-id", tasks: [] });
  sync.noteBackground({ conversationId: "chat-1", participantId: "nora-id", tasks: [], lost: true });
  await sync.settle();
  assert.equal(live()?.state, "idle", "ended by its CLI: nothing stopped");

  // Stopped again, then the task moves: it is over.
  background = { "nora-id": [{ label: "npm run soak" }] };
  sync.noteChat(idle);
  background = {};
  sync.noteBackground({ conversationId: "chat-1", participantId: "nora-id", tasks: [], lost: true });
  await sync.settle();
  assert.equal(live()?.state, "background-stopped");
  open = [task({ column: "in-review", live: undefined })];
  await sync.refresh();
  sync.noteChat(idle);
  await sync.settle();
  assert.equal(live()?.state, "idle", "moved: the server cleared it, and nothing brings it back");
});

test("after a start, background work the server still has for a task is stopped once its member's work is known: here at once, on a machine once it sent its list", async () => {
  const sent: Array<Extract<HubTasksRequest, { action: "sync" }>> = [];
  const stored = { state: "background" as const, backgroundTasks: 1, backgroundLabels: ["tail -f server.log"], since: "2026-12-02T09:00:00.000Z" };
  // The machine's member was in a turn beside its background work when the computer went away.
  const storedRunning = { ...stored, state: "running" as const, step: "Reading server.log" };
  const open = [task({ live: stored }), task({ id: "task-0002", assignee: { participantId: "drew-id", handle: "drew" }, live: storedRunning })];
  const access = {
    async tasks<T>(request: HubTasksRequest): Promise<TaskResult<T>> {
      if (request.action === "open-assigned") return { ok: true, value: { tasks: open } as T };
      sent.push(JSON.parse(JSON.stringify(request)) as Extract<HubTasksRequest, { action: "sync" }>);
      return { ok: true, value: { updated: 1 } as T };
    }
  };
  const members = { participants: [{ id: "nora-id", handle: "nora" }, { id: "drew-id", handle: "drew", homeMachineId: "box" }] };
  const read: string[] = [];
  const sync = new TaskSync({
    access: () => access, log: () => undefined, debounceMs: 5, now: () => new Date("2026-12-02T10:00:00.000Z"), backgroundTasks: () => ({}),
    readChat: async (id) => { read.push(id); return chat(members); }
  });
  await sync.refresh();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await sync.settle();
  assert.deepEqual(read, ["chat-1"], "the chat nothing changed in yet is read once");
  const lives = () => new Map(sent.flatMap((request) => request.entries).map((entry) => [entry.taskId, entry.live?.state]));
  assert.equal(lives().get("task-0001"), "background-stopped", "a member of this computer: its work died with the quit");
  assert.equal(lives().get("task-0002"), "background", "a machine's member: not heard of yet, its background work stays, its turn has ended");
  const kept = sent.flatMap((request) => request.entries).find((entry) => entry.taskId === "task-0002")?.live;
  assert.deepEqual(kept && { tasks: kept.backgroundTasks, labels: kept.backgroundLabels }, { tasks: 1, labels: ["tail -f server.log"] });
  sync.noteMachineReported("box");
  await sync.settle();
  assert.equal(lives().get("task-0002"), "background-stopped");
  await sync.refresh();
  assert.deepEqual(read, ["chat-1"], "not read again");
});

test("a member's background tasks end lost when their process went away or their machine no longer has them; a CLI's own end is not lost", () => {
  const events: ChatBackgroundTasksEvent[] = [];
  const tasks = new BackgroundTasks({ workingMembers: { changed: () => undefined } } as never, { debugLogs: { write: async () => undefined } } as never);
  tasks.onBackgroundTasksChanged((event) => events.push(event));
  tasks.handleBackgroundTasksChanged("chat-1", "nora-id", [{ id: "t1", label: "npm run soak", startedAt: "2026-12-02T09:00:00.000Z", origin: { runId: "r", messageId: "reply-1" } }]);
  assert.deepEqual(events.at(-1)?.tasks, [{ label: "npm run soak", startedAt: "2026-12-02T09:00:00.000Z", messageId: "reply-1" }], "the reply that started it goes with it");
  tasks.handleBackgroundTasksChanged("chat-1", "nora-id", []);
  assert.equal(events.at(-1)?.lost, undefined);
  tasks.handleBackgroundTasksChanged("chat-1", "nora-id", [{ id: "t2", label: "watch", startedAt: "2026-12-02T09:00:00.000Z" }]);
  tasks.handleBackgroundTasksChanged("chat-1", "nora-id", [], false, true);
  assert.equal(events.at(-1)?.lost, true);
  tasks.applyMachineBackgroundTasks("box", { conversationId: "chat-1", participantId: "drew-id", tasks: [{ label: "build" }] });
  tasks.replaceMachineBackgroundTasks("box", []);
  assert.deepEqual([events.at(-1)?.participantId, events.at(-1)?.lost], ["drew-id", true], "gone from the machine's full list: died with it");
});

test("a task split among members: each member's plan and live state go by member, the task's line is theirs together with no step, and no plan of the main session leading it (the User, 2026-12-03)", async () => {
  const split = task({
    assignee: { participantId: "main-id", handle: "main" },
    members: [{ participantId: "nora-id", handle: "nora", column: "in-progress" }, { participantId: "drew-id", handle: "drew", column: "backlog" }]
  });
  const { sync, entries } = recorder(() => [split]);
  await sync.refresh();
  // Nora's request is her part of the task; she runs and plans.
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "Your part", taskId: "task-0001", taskPart: true, status: "running" }] } } };
  const participants = [{ id: "main-id", handle: "main" }, { id: "nora-id", handle: "nora" }, { id: "drew-id", handle: "drew" }];
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running",
    activity: "Writing the store", plan: [{ text: "Store", status: "in_progress" }] } });
  // The main session plans its own work: not this task's.
  sync.noteProgress({ runId: "r2", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "main-id", participantLabel: "@main", state: "running",
    plan: [{ text: "Lead everything", status: "in_progress" }] } });
  const running = runningChat([request]);
  sync.noteChat({ ...running, metadata: { ...running.metadata, participants } } as Conversation);
  await sync.settle();
  const sent = entries("task-0001");
  assert.equal(sent.some((entry) => entry.plan), false, "no plan of the main session");
  const nora = sent.flatMap((entry) => entry.members ?? []).filter((member) => member.participantId === "nora-id");
  assert.deepEqual(nora.find((member) => member.plan)?.plan, [{ text: "Store", status: "in_progress" }]);
  assert.equal(nora.filter((member) => member.live).at(-1)?.live?.state, "running");
  const line = sent.filter((entry) => entry.live).at(-1)?.live;
  assert.equal(line?.state, "running");
  assert.equal(line?.step, undefined, "each member's step is in its own row");
  // A new step goes to Nora's row only.
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", activity: "Running tests" } });
  await sync.settle();
  const latest = entries("task-0001").at(-1);
  assert.equal(latest?.members?.find((member) => member.participantId === "nora-id")?.live?.step, "Running tests");
  assert.equal(latest?.live, undefined);
});

test("a task split after its assignee planned on it: that plan is taken off once, the members' plans are its own (review 2026-12-03)", async () => {
  const participants = [{ id: "main-id", handle: "main" }, { id: "nora-id", handle: "nora" }];
  let open = [task({ assignee: { participantId: "main-id", handle: "main" } })];
  const { sync, entries } = recorder(() => open);
  await sync.refresh();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "main-id", participantLabel: "@main", state: "running",
    plan: [{ text: "Do it all", status: "in_progress" }] } });
  sync.noteChat(chat({ activeRunIds: ["run-1"], participants }, [{ id: "m", role: "participant", participantId: "main-id", status: "pending", content: "",
    createdAt: "2026-12-02T10:00:00.000Z", metadata: { runId: "run-1" } }]));
  await sync.settle();
  assert.deepEqual(entries("task-0001").find((entry) => entry.plan)?.plan, [{ text: "Do it all", status: "in_progress" }]);
  // The main session gives a part to Nora: the task is split, its assignee stays.
  open = [task({ assignee: { participantId: "main-id", handle: "main" }, members: [{ participantId: "nora-id", handle: "nora", column: "in-progress" }] })];
  await sync.refresh();
  await sync.settle();
  const cleared = entries("task-0001").filter((entry) => entry.plan === null);
  assert.equal(cleared.length, 1, "the old plan goes");
  // Read again and the main session plans on: nothing more for the task's own plan.
  await sync.refresh();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "main-id", participantLabel: "@main", state: "running",
    plan: [{ text: "Do it all", status: "completed" }] } });
  await sync.settle();
  assert.equal(entries("task-0001").filter((entry) => entry.plan === null).length, 1, "taken off once");
  assert.equal(entries("task-0001").filter((entry) => Array.isArray(entry.plan)).length, 1, "no plan of the main session after the split");
});

test("a split task none of whose members is in the chat any more is idle, not running (review 2026-12-03)", async () => {
  const split = task({
    assignee: { participantId: "main-id", handle: "main" },
    members: [{ participantId: "nora-id", handle: "nora", column: "in-progress" }]
  });
  const { sync, entries } = recorder(() => [split]);
  await sync.refresh();
  const running = runningChat();
  sync.noteChat({ ...running, metadata: { ...running.metadata, participants: [{ id: "main-id", handle: "main" }, { id: "nora-id", handle: "nora" }] } } as Conversation);
  await sync.settle();
  assert.equal(entries("task-0001").filter((entry) => entry.live).at(-1)?.live?.state, "running");
  // Nora is removed from the chat.
  sync.noteChat(chat({ participants: [{ id: "main-id", handle: "main" }] }));
  await sync.settle();
  const last = entries("task-0001").filter((entry) => entry.live).at(-1);
  assert.equal(last?.live?.state, "idle", "nobody works on it");
  assert.equal(last?.members?.find((member) => member.participantId === "nora-id")?.live?.state, "removed");
});

test("a turn of no task (the User's message) and the plan it makes are the member's task at work only, not its tasks in other columns; a request's turn is its task's wherever it stands (the User, 2026-12-03)", async () => {
  const atWork = task({ labels: { column: "In progress", columnKind: "working" } });
  const waiting = task({ id: "task-0002", column: "backlog", labels: { column: "Backlog", columnKind: "backlog" } });
  const { sync, entries } = recorder(() => [atWork, waiting]);
  await sync.refresh();
  sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: "", agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running",
    activity: "Answering the User", plan: [{ text: "Answer", status: "in_progress" }] } });
  sync.noteChat(runningChat());
  await sync.settle();
  assert.equal(entries("task-0001").filter((entry) => entry.live).at(-1)?.live?.state, "running");
  assert.deepEqual(entries("task-0001").find((entry) => entry.plan)?.plan, [{ text: "Answer", status: "in_progress" }]);
  assert.equal(entries("task-0002").filter((entry) => entry.live).at(-1)?.live?.state ?? "idle", "idle", "not Running in the Backlog");
  assert.equal(entries("task-0002").some((entry) => entry.plan), false, "nor its plan");
  // Asked about the Backlog task: that turn is its own, wherever it stands.
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "Look at it", taskId: "task-0002", status: "running" }] } } };
  sync.noteChat(runningChat([request]));
  await sync.settle();
  assert.equal(entries("task-0002").filter((entry) => entry.live).at(-1)?.live?.state, "running");
  assert.notEqual(entries("task-0001").filter((entry) => entry.live).at(-1)?.live?.state, "running");
});

/** A CLI's list noted at a time (its progress's createdAt), and the lists sent as "steps@hh:mm" (each with its time). */
function timedPlans(sync: TaskSync, entries: (taskId: string) => Array<{ plan?: Array<{ text: string }> | null; planAt?: string }>) {
  const plan = (steps: string[], minute: string) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: `2026-12-03T10:${minute}:00.000Z`, agentProgress: {
    participantId: "nora-id", participantLabel: "@nora", state: "running", plan: steps.map((text) => ({ text, status: "pending" as const })) } });
  const sentPlans = () => entries("task-0001").filter((entry) => entry.plan).map((entry) => `${entry.plan?.map((step) => step.text).join(",")}@${entry.planAt?.slice(11, 16)}`);
  return { plan, sentPlans };
}

const ownAt = (minute: string): Partial<TaskSummary> => ({ planBy: "agent", planAt: `2026-12-03T10:${minute}:00.000Z`, progress: { done: 0, total: 1 } });

test("a member's own plan on the server (app_tasks_plan): a list its CLI makes after the write goes over it, the same steps included; nothing older goes again (the User, 2026-12-03)", async () => {
  let own: Partial<TaskSummary> = {};
  const { sync, entries } = recorder(() => [task(own)]);
  const { plan, sentPlans } = timedPlans(sync, entries);
  await sync.refresh();
  plan(["A"], "00");
  sync.noteChat(chat());
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00"], "a list goes with the time its CLI made it");
  // The member writes its own plan at 10:01; the server says so on the next read. Nothing of the CLI's goes by itself.
  own = ownAt("01");
  await sync.refresh();
  sync.noteChat(chat());
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00"], "a CLI that made no new list leaves the member's own plan");
  // Its CLI states the same list again after the write: it goes, the list made last.
  plan(["A"], "02");
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02"]);
  // Once sent, the same steps again are not sent while the server shows the CLI's.
  own = {};
  await sync.refresh();
  plan(["A"], "03");
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02"]);
});

test("a list goes by when its CLI made it, not by when this computer read the member's write: made after the write it goes, made before it never does, a cleared plan included (review 2026-12-03)", async () => {
  let own: Partial<TaskSummary> = {};
  const { sync, entries } = recorder(() => [task(own)]);
  const { plan, sentPlans } = timedPlans(sync, entries);
  await sync.refresh();
  plan(["A"], "00");
  sync.noteChat(chat());
  await sync.settle();
  // The member writes at 10:01; its CLI states the same list at 10:02, before this computer reads the write: nothing new to send yet,
  // and once the write is read, the list made after it goes.
  plan(["A"], "02");
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00"]);
  own = ownAt("01");
  await sync.refresh();
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02"], "a list made after the member's write goes over it");
  // A list made at 10:03, still gathering when the member's write of 10:04 is read: it stays under it (the server would keep the
  // write all the same, by the list's time: see tasks.server.plans.test.ts).
  own = {};
  await sync.refresh();
  plan(["B"], "03");
  own = ownAt("04");
  await sync.refresh();
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02"], "a list older than the member's write does not replace it");
  // The member clears its plan at 10:05: no plan shows, its time stays; the CLI's older list does not come back.
  own = { planAt: "2026-12-03T10:05:00.000Z" };
  await sync.refresh();
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02"], "a cleared plan keeps an older list out");
  // The CLI's next list goes.
  plan(["C"], "06");
  await sync.settle();
  assert.deepEqual(sentPlans(), ["A@10:00", "A@10:02", "C@10:06"]);
});

test("a split task's member with its own plan on the server gets its CLI's next list over it, by member, timed", async () => {
  let own: Partial<TaskSummary> = {};
  const split = () => task({ assignee: { participantId: "main-id", handle: "main" },
    members: [{ participantId: "nora-id", handle: "nora", column: "in-progress", ...own }] });
  const { sync, entries } = recorder(() => [split()]);
  const participants = [{ id: "main-id", handle: "main" }, { id: "nora-id", handle: "nora" }];
  const request = { id: "q", role: "participant", participantId: "main-id", content: "", createdAt: "", metadata: { participantRequest: {
    id: "b", items: [{ targetParticipantId: "nora-id", targetHandle: "nora", prompt: "Your part", taskId: "task-0001", taskPart: true, status: "running" }] } } };
  const running = runningChat([request]);
  const plan = (minute: string) => sync.noteProgress({ runId: "r", phase: "debate", message: "", createdAt: `2026-12-03T10:${minute}:00.000Z`, agentProgress: {
    participantId: "nora-id", participantLabel: "@nora", state: "running", plan: [{ text: "Store", status: "in_progress" }] } });
  await sync.refresh();
  sync.noteChat({ ...running, metadata: { ...running.metadata, participants } } as Conversation);
  plan("00");
  await sync.settle();
  const partPlans = () => entries("task-0001").flatMap((entry) => entry.members ?? []).filter((member) => member.plan).map((member) => member.planAt?.slice(11, 16));
  assert.deepEqual(partPlans(), ["10:00"]);
  own = ownAt("01");
  await sync.refresh();
  await sync.settle();
  assert.deepEqual(partPlans(), ["10:00"], "nothing of the CLI's goes by itself");
  plan("02");
  await sync.settle();
  assert.deepEqual(partPlans(), ["10:00", "10:02"]);
});

test("subsequent live frames carrying an unchanged plan with the same planAt do not bump planAt or overwrite a newer app_tasks_plan write", async () => {
  let own: Partial<TaskSummary> = {};
  const { sync, entries, sent } = recorder(() => [task(own)]);
  await sync.refresh();
  const steps = [{ text: "Step 1", status: "in_progress" as const }];
  sync.noteProgress({
    runId: "r",
    phase: "debate",
    message: "",
    createdAt: "2026-12-03T10:00:00.000Z",
    agentProgress: { participantId: "nora-id", participantLabel: "@nora", state: "running", plan: steps, planAt: "2026-12-03T10:00:00.000Z" }
  });
  sync.noteChat(chat());
  await sync.settle();
  const sentBefore = sent.length;
  assert.equal(entries("task-0001").filter((entry) => entry.plan).length, 1);

  // Member writes its own plan at 10:01 via app_tasks_plan.
  own = ownAt("01");
  await sync.refresh();

  // Subsequent text frame at 10:02 carries forward the same CLI plan with its original planAt (10:00).
  sync.noteProgress({
    runId: "r",
    phase: "debate",
    message: "",
    createdAt: "2026-12-03T10:02:00.000Z",
    agentProgress: {
      participantId: "nora-id",
      participantLabel: "@nora",
      state: "running",
      partialContent: "Streaming text...",
      plan: steps,
      planAt: "2026-12-03T10:00:00.000Z"
    }
  });
  await sync.settle();
  assert.equal(sent.length, sentBefore, "unchanged carried-forward plan triggers no sync churn and does not overwrite app_tasks_plan");

  // An actual plan update at 10:03 with a newer planAt DOES sync.
  sync.noteProgress({
    runId: "r",
    phase: "debate",
    message: "",
    createdAt: "2026-12-03T10:03:00.000Z",
    agentProgress: {
      participantId: "nora-id",
      participantLabel: "@nora",
      state: "running",
      plan: [{ text: "Step 1", status: "completed" }],
      planAt: "2026-12-03T10:03:00.000Z"
    }
  });
  await sync.settle();
  assert.equal(entries("task-0001").filter((entry) => entry.plan).length, 2);
  assert.equal(entries("task-0001").filter((entry) => entry.plan).at(-1)?.planAt, "2026-12-03T10:03:00.000Z");
});
