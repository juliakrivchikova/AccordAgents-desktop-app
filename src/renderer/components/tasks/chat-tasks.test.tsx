import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sessionsMemberActivity } from "../../../shared/mainSessionView";
import { chatTaskWork } from "../../../shared/taskLive";
import { type TaskLive, type TaskRecord, type TaskSummary } from "../../../shared/tasks";
import type { ChatAppToolApproval, Conversation } from "../../../shared/types";
import { ChatMembersPanel } from "../chat/chat-members-panel";
import { ChatTasksSection } from "./chat-tasks-section";
import { taskCards } from "./task-cards-data";
import { TaskView } from "./task-view";
import { chatTaskLiveState, useChatTaskLives, type ChatTaskLiveInputs } from "./use-chat-task-lives";
import { noop, textOf, byTestId, NOW, board, summary, drew, tasks, lives, participants, question } from "./chat-tasks.test-helpers";

test("a chat's tasks sit on top of its side panel: waiting first, then at work, closed folded, its agents folded under them", () => {
  const realNow = Date.now;
  Date.now = () => NOW;
  const opened: string[] = [];
  let renderer!: ReturnType<typeof create>;
  try {
    act(() => {
      renderer = create(<TooltipProvider><ChatMembersPanel conversationId="chat-1" rows={{ current: [], previous: [] }}
        tasks={{ tasks, board, closedTotal: 7, lives, onOpenTask: (id) => opened.push(id) }}
        activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()} memberTitle={() => ""} onOpenMember={noop} onClose={noop} /></TooltipProvider>);
    });
    const root = renderer.root;
    const rows = root.findAll(byTestId("chat-task-row"));
    assert.deepEqual(rows.map((row) => row.props["data-task-id"]), ["Waiting one", "Running one", "Idle one"]);
    assert.equal(textOf(rows[0]), "Waiting onenoraBugCriticalBlockedWaits for answer2h");
    assert.equal(textOf(rows[1]), "Running onedrewFeatureIn progressRunning2/6Drawing mockups");
    assert.match(textOf(rows[2]), /^Idle onedrewWaiting for deliverysince \d\d:\d\d$/);
    assert.equal(textOf(root.find(byTestId("chat-tasks-waits"))), "1 waits for you");
    // Closed: folded with the chat's whole count; opened, the few the list gave.
    const closed = root.find(byTestId("chat-tasks-closed"));
    assert.match(textOf(closed), /Closed7/);
    act(() => closed.find((node) => node.type === "button").props.onClick());
    assert.match(textOf(root.find(byTestId("chat-tasks-closed"))), /BugClosed oneToday/);
    act(() => rows[1].props.onClick());
    assert.deepEqual(opened, ["Running one"]);
    // The Agents fold under the tasks, one row until opened.
    const fold = root.find(byTestId("chat-agents-fold"));
    assert.equal(fold.props["aria-expanded"], false);
    act(() => fold.props.onClick());
    assert.equal(root.find(byTestId("chat-agents-fold")).props["aria-expanded"], true);
  } finally {
    Date.now = realNow;
    act(() => renderer.unmount());
  }
});

test("a chat without tasks opens Agents by default with a collapsible fold", () => {
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<TooltipProvider><ChatMembersPanel conversationId="chat-2" rows={{ current: [], previous: [] }}
      activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()} memberTitle={() => ""} onOpenMember={noop} onClose={noop} /></TooltipProvider>);
  });
  assert.equal(renderer.root.findAll(byTestId("chat-tasks")).length, 0);
  const fold = renderer.root.find(byTestId("chat-agents-fold"));
  assert.equal(fold.props["aria-expanded"], true);
  act(() => fold.props.onClick());
  assert.equal(renderer.root.find(byTestId("chat-agents-fold")).props["aria-expanded"], false);
  act(() => renderer.unmount());
});

test("a member's turn and cards show on the task of the request they answer: its other open task is not running and has no cards of it", () => {
  const request = (id: string, taskId: string) => ({ id, role: "participant", participantId: "p-main", content: "", createdAt: "2026-12-02T09:00:00.000Z", metadata: {
    participantRequest: { id: `batch-${id}`, items: [{ targetParticipantId: "p-nora", targetHandle: "nora", prompt: taskId, taskId, status: "running" }] } } });
  const choiceOnA = { id: "c", role: "participant", participantId: "p-nora", status: "done", content: "Which?", createdAt: "2026-12-02T09:30:00.000Z",
    metadata: { parentMessageId: "qa", pendingChoice: { status: "pending" } } };
  const turnOnB = { id: "m", role: "participant", participantId: "p-nora", status: "pending", content: "", createdAt: "2026-12-02T09:31:00.000Z",
    metadata: { runId: "run-2", parentMessageId: "qb" } };
  const chatWith = (approvals: ChatAppToolApproval[]) => ({ id: "chat-1", kind: "chat", messages: [request("qa", "task-a"), request("qb", "task-b"), choiceOnA, turnOnB],
    metadata: { participants, activeRunIds: ["run-2"], pendingAppToolApprovals: approvals } }) as unknown as Conversation;
  const inputs = (conversation: Conversation) => ({
    archived: false, memberIds: new Set(["p-nora"]), statusById: new Map([["p-nora", "running" as const]]), waitingSince: new Map<string, string>(),
    currentStep: () => "Writing B", work: chatTaskWork(conversation)
  });
  // At work on B: B runs; A, whose choice she left before, still waits for the User.
  const onB = chatWith([]);
  assert.deepEqual(chatTaskWork(onB).working.get("p-nora"), ["task-b"]);
  assert.deepEqual(chatTaskLiveState(inputs(onB), "p-nora", "task-b"), { state: "running", step: "Writing B" });
  assert.deepEqual(chatTaskLiveState(inputs(onB), "p-nora", "task-a"), { state: "waiting", since: "2026-12-02T09:30:00.000Z" }, "A's own choice still waits");
  // B's turn raised a question: it holds B.
  const conversation = chatWith([question({ resumeContext: { runId: "run-2", triggerMessageId: "qb", participantRequestBatchId: "batch-qb" } })]);
  assert.equal(chatTaskLiveState(inputs(conversation), "p-nora", "task-b").state, "waiting", "B's question holds B");
  assert.deepEqual(taskCards(conversation, ["p-nora"], "task-b").map((card) => card.kind), ["approval"]);
  assert.deepEqual(taskCards(conversation, ["p-nora"], "task-a").map((card) => card.kind), ["message"], "A's own choice stays A's");
});

test("a question the main session asked her on a member's request shows on the member's task, which waits for her (the User, 2026-12-07)", () => {
  // The main session gave nora tasks A and B; at work on A, nora asked the
  // main session within her turn, and the main session asked the User.
  const gives = (id: string, taskId: string) => ({ id, role: "participant", participantId: "p-main", content: "", createdAt: "2026-12-07T10:00:00.000Z", metadata: {
    participantRequest: { id: `batch-${id}`, requesterParticipantId: "p-main", items: [{ targetParticipantId: "p-nora", targetHandle: "nora", prompt: taskId, taskId, status: "running" }] } } });
  const noraAsks = { id: "nora-asks", role: "participant", participantId: "p-nora", content: "@main May I add left-pad?", status: "done", createdAt: "2026-12-07T10:00:30.000Z",
    metadata: { parentMessageId: "qa", participantRequest: { id: "batch-nora", requesterParticipantId: "p-nora", resumeRequester: false, requesterRunId: "run-nora",
      items: [{ targetParticipantId: "p-main", targetHandle: "main", prompt: "May I add left-pad?", status: "running" }] } } };
  const noraTurn = { id: "nora-turn", role: "participant", participantId: "p-nora", status: "pending", content: "", createdAt: "2026-12-07T10:00:10.000Z",
    metadata: { runId: "run-nora", parentMessageId: "qa" } };
  const mainTurn = { id: "main-turn", role: "participant", participantId: "p-main", status: "pending", content: "", createdAt: "2026-12-07T10:00:31.000Z",
    metadata: { runId: "run-main", parentMessageId: "nora-asks", participantRequestBatchId: "batch-nora" } };
  const mainAsks = question({ id: "main-asks", requesterParticipantId: "p-main", requesterHandle: "main", createdAt: "2026-12-07T10:00:32.000Z",
    resumeContext: { runId: "run-main", triggerMessageId: "nora-asks", participantRequestBatchId: "batch-nora" } });
  const conversation = { id: "chat-1", kind: "chat", messages: [gives("qa", "task-a"), gives("qb", "task-b"), noraTurn, noraAsks, mainTurn],
    metadata: { participants, activeRunIds: ["run-nora", "run-main"], pendingAppToolApprovals: [mainAsks] } } as unknown as Conversation;
  const inputs = {
    archived: false, memberIds: new Set(["p-nora"]), statusById: new Map([["p-nora", "running" as const]]), waitingSince: new Map<string, string>(),
    currentStep: () => "Asking @main", work: chatTaskWork(conversation)
  };
  assert.deepEqual(taskCards(conversation, ["p-nora"], "task-a").map((card) => card.kind === "approval" && card.approval.id), ["main-asks"]);
  assert.deepEqual(chatTaskLiveState(inputs, "p-nora", "task-a"), { state: "waiting", since: "2026-12-07T10:00:32.000Z" });
  // Her other task, and a question the main session asked on its own, are not hers to answer there.
  assert.deepEqual(taskCards(conversation, ["p-nora"], "task-b"), []);
  const ownQuestion = { ...conversation, metadata: { ...conversation.metadata, pendingAppToolApprovals: [{ ...mainAsks, resumeContext: { runId: "run-other" } }] } } as Conversation;
  assert.deepEqual(taskCards(ownQuestion, ["p-nora"], "task-a"), []);
  // She waits on it only while she waits for the main session's answer.
  const asked = (request: Record<string, unknown>, item: Record<string, unknown> = {}, turns = [noraTurn]) => {
    const batch = { ...noraAsks.metadata.participantRequest, ...request, items: [{ ...noraAsks.metadata.participantRequest.items[0], ...item }] };
    const messages = [gives("qa", "task-a"), gives("qb", "task-b"), ...turns, { ...noraAsks, metadata: { ...noraAsks.metadata, participantRequest: batch } }, mainTurn];
    const chat = { ...conversation, messages } as unknown as Conversation;
    const statusById = new Map([["p-nora", turns.length ? "running" as const : "idle" as const]]);
    return chatTaskLiveState({ ...inputs, statusById, work: chatTaskWork(chat) }, "p-nora", "task-a").state;
  };
  const cardsWhen = (request: Record<string, unknown>) => {
    const batch = { ...noraAsks.metadata.participantRequest, ...request };
    const messages = [gives("qa", "task-a"), gives("qb", "task-b"), noraTurn, { ...noraAsks, metadata: { ...noraAsks.metadata, participantRequest: batch } }, mainTurn];
    return taskCards({ ...conversation, messages } as unknown as Conversation, ["p-nora"], "task-a").length;
  };
  assert.equal(cardsWhen({}), 1);
  assert.equal(cardsWhen({ inlineWaitEndedAt: "2026-12-07T10:02:30.000Z" }), 0, "her task shows no card she does not wait on");
  assert.equal(asked({ inlineWaitEndedAt: "2026-12-07T10:02:30.000Z" }), "running", "her call stopped waiting: she works on");
  assert.equal(asked({ inlineWaitEndedAt: "2026-12-07T10:02:30.000Z" }, {}, []), "idle", "her turn over: an answer within a call resumes nobody");
  assert.equal(asked({}, { status: "completed" }), "running", "the main session answered her");
  assert.equal(asked({ requesterRunId: "run-earlier" }), "running", "asked in an earlier turn of hers");
  assert.equal(asked({ resumeRequester: true }, {}, []), "waiting", "her turn over, the answer will resume her");
  assert.equal(asked({ resumeRequester: true, requesterResumeEnded: { reason: "stopped", at: "2026-12-07T10:01:00.000Z" } }, {}, []), "idle", "nothing will resume her");
});

test("an open task says after its assignee how it is doing: Running in purple, background tasks, removed from the chat, chat archived; never \"not running\"", () => {
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const record = (patch: Partial<TaskSummary>): TaskRecord =>
      ({ ...summary("Task", { assignee: drew, labels: { column: "In progress", columnKind: "working", work: true }, ...patch }), notes: "", history: [] });
    const said = (task: TaskRecord, live?: TaskLive): string | undefined => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      domAct(() => {
        root.render(<TooltipProvider><TaskView task={task} board={board} live={live} update={async () => undefined} rewrite={async () => undefined} reload={noop} /></TooltipProvider>);
      });
      const shown = host.querySelector("[data-testid=task-assignee] .task-assignee-state"), state = shown ? `${shown.textContent}${shown.querySelector(".chat-task-status.is-run") ? " (purple)" : ""}` : undefined;
      domAct(() => root.unmount());
      host.remove();
      return state;
    };
    assert.equal(said(record({}), { state: "running", since: "2026-12-02T11:00:00.000Z" }), "· Running (purple)");
    // The User, 2026-12-02: no "not running" in the work column; the column is the truth.
    assert.equal(said(record({}), { state: "idle", since: "2026-12-02T11:00:00.000Z" }), undefined);
    assert.equal(said(record({}), { state: "background", backgroundTasks: 2, since: "2026-12-02T11:00:00.000Z" }), "· background tasks");
    const onHold = record({ column: "on-hold", labels: { column: "Paused", columnKind: "paused" } });
    assert.equal(said(onHold, { state: "removed", since: "2026-12-02T11:00:00.000Z" }), "· removed from the chat", "no status line: the assignee row says it");
    assert.equal(said(onHold, { state: "archived", since: "2026-12-02T11:00:00.000Z" }), "· chat archived");
    assert.equal(said(onHold), undefined);
  } finally {
    Date.now = realNow;
  }
});

test("a running task's step in the side panel: the window's own, else the server's when the window missed it (as the board shows it)", () => {
  const task = summary("Running one", { assignee: drew, live: { state: "running", step: "Drawing mockups", since: "2026-12-02T11:00:00.000Z" } });
  const read = (status: "running" | "idle", step: string | undefined): TaskLive | undefined => {
    const inputs: ChatTaskLiveInputs = {
      archived: false, memberIds: new Set(["p-drew"]), statusById: new Map([["p-drew", status]]), waitingSince: new Map(), currentStep: () => step
    };
    let value: ReadonlyMap<string, TaskLive> | undefined;
    const Probe = (): null => { value = useChatTaskLives([task], "chat-1", inputs); return null; };
    const host = document.createElement("div");
    const root = createRoot(host);
    domAct(() => root.render(<Probe />));
    domAct(() => root.unmount());
    return value?.get("Running one");
  };
  assert.equal(read("running", undefined)?.step, "Drawing mockups", "opened while the step ran: the server's");
  assert.equal(read("running", "Code review")?.step, "Code review", "its own when it has one");
  assert.equal(read("idle", undefined)?.step, undefined, "not running: no step");
});

test("background tasks alone are their own state in the side panel, neutral, not Running; beside a turn they are counted on its step (the User, 2026-12-02)", () => {
  const inputs = (status: "running" | "background" | "idle", background: number): ChatTaskLiveInputs => ({
    archived: false, memberIds: new Set(["p-drew"]), statusById: new Map([["p-drew", status]]), waitingSince: new Map(), currentStep: () => "Building",
    backgroundTasks: () => Array.from({ length: background }, (_, index) => ({ label: `job ${index + 1}` }))
  });
  assert.deepEqual(chatTaskLiveState(inputs("background", 2), "p-drew", "task-a"), { state: "background", backgroundTasks: 2, backgroundLabels: ["job 1", "job 2"] });
  assert.deepEqual(chatTaskLiveState(inputs("running", 1), "p-drew", "task-a"), { state: "running", step: "Building", backgroundTasks: 1, backgroundLabels: ["job 1"] });
  assert.deepEqual(chatTaskLiveState(inputs("idle", 0), "p-drew", "task-a"), { state: "idle" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const task = summary("Build", { assignee: drew, column: "in-progress", labels: { column: "In progress", columnKind: "working", work: true } });
  domAct(() => {
    root.render(<TooltipProvider><ChatTasksSection tasks={[task]} board={board} closedTotal={0}
      lives={new Map([["Build", { state: "background", backgroundTasks: 2, since: "2026-12-02T11:00:00.000Z" }]])} onOpenTask={() => undefined} /></TooltipProvider>);
  });
  const status = host.querySelector("[data-testid=chat-task-row] [data-testid=task-session-state]");
  assert.equal(status?.className, "chat-task-status is-background");
  assert.equal(host.querySelector("[data-testid=chat-task-row] .chat-task-meta")?.textContent, "In progress2 background tasks");
  domAct(() => root.unmount());
  host.remove();
});

test("background work that stopped without finishing: amber in the side panel, kept from the server until its member works on the task again, and the open task lists what it was", () => {
  const stopped: TaskLive = { state: "background-stopped", backgroundLabels: ["npm run soak", "tail -f server.log"], since: "2026-12-02T11:00:00.000Z" };
  const task = summary("Soak", { assignee: drew, column: "in-progress", labels: { column: "In progress", columnKind: "working", work: true }, live: stopped });
  const read = (status: "running" | "idle", background: Array<{ label: string }> = []): TaskLive | undefined => {
    const inputs: ChatTaskLiveInputs = {
      archived: false, memberIds: new Set(["p-drew"]), statusById: new Map([["p-drew", status]]), waitingSince: new Map(), currentStep: () => "Reading",
      backgroundTasks: () => background
    };
    let value: ReadonlyMap<string, TaskLive> | undefined;
    const Probe = (): null => { value = useChatTaskLives([task], "chat-1", inputs); return null; };
    const host = document.createElement("div");
    const root = createRoot(host);
    domAct(() => root.render(<Probe />));
    domAct(() => root.unmount());
    return value?.get("Soak");
  };
  assert.deepEqual(read("idle"), stopped, "nobody on it: the server's");
  assert.equal(read("running")?.state, "running", "its member works on it again");
  assert.equal(read("idle", [{ label: "npm run soak" }])?.state, "background", "its background work runs again");
  const realNow = Date.now;
  Date.now = () => NOW;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    domAct(() => {
      root.render(<TooltipProvider><ChatTasksSection tasks={[task]} board={board} closedTotal={0} lives={new Map([["Soak", stopped]])} onOpenTask={() => undefined} /></TooltipProvider>);
    });
    assert.equal(host.querySelector("[data-testid=chat-task-row] [data-testid=task-session-state]")?.className, "chat-task-status is-stopped");
    assert.match(host.querySelector("[data-testid=chat-task-row] .chat-task-meta")?.textContent ?? "", /^In progressBackground stopped1h$/);
    domAct(() => {
      root.render(<TooltipProvider><TaskView task={{ ...task, notes: "", history: [] }} board={board} live={stopped} update={async () => undefined} rewrite={async () => undefined} /></TooltipProvider>);
    });
    const box = host.querySelector("[data-testid=task-background-stopped]");
    assert.equal(box?.querySelector(".task-stoppedbox-title")?.textContent, "Background stopped · 1h");
    assert.deepEqual([...box?.querySelectorAll("li") ?? []].map((item) => item.textContent), ["npm run soak", "tail -f server.log"]);
    assert.equal(host.querySelector("[data-testid=task-assignee] .task-assignee-state")?.textContent, "· background stopped");
  } finally {
    Date.now = realNow;
    domAct(() => root.unmount());
    host.remove();
  }
});
