import assert from "node:assert/strict";
import test from "node:test";
import { act as domAct } from "react";
import { createRoot } from "react-dom/client";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { TooltipProvider } from "@/components/ui/tooltip";
import { sessionsMemberActivity } from "../../../shared/mainSessionView";
import { chatTaskWork } from "../../../shared/taskLive";
import { defaultTaskBoard, type TaskLive, type TaskRecord, type TaskSummary } from "../../../shared/tasks";
import type { AppSettings, ChatAppToolApproval, ChatParticipant, Conversation } from "../../../shared/types";
import { ChatMembersPanel } from "../chat/chat-members-panel";
import type { ChatPanelMessageContext } from "../chat/chat-panel-message-props";
import { ChatTaskPanel } from "./chat-task-panel";
import { ChatTasksSection } from "./chat-tasks-section";
import { ApprovalLinkContext } from "./task-card-links";
import { taskCards } from "./task-cards-data";
import { shownComments } from "./task-comments";
import { TaskView } from "./task-view";
import { chatTaskLiveState, useChatTaskLives, type ChatTaskLiveInputs } from "./use-chat-task-lives";

const noop = (): void => undefined;
const textOf = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(textOf).join("");
const byTestId = (id: string) => (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === id;

(globalThis as { window?: Window }).window ??= globalThis as unknown as Window;
const bridge = window as unknown as { consensus: unknown };

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const board = defaultTaskBoard("/repo");

function summary(id: string, patch: Partial<TaskSummary>): TaskSummary {
  return {
    id, project: "/repo", title: id, column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 1,
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "@main", updatedBy: "@main",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "@main",
    labels: { column: "In progress", columnKind: "working" }, ...patch
  };
}

const nora = { participantId: "p-nora", handle: "nora" };
const drew = { participantId: "p-drew", handle: "drew" };
const tasks: TaskSummary[] = [
  summary("Idle one", { assignee: drew, updatedAt: "2026-12-02T11:00:00.000Z", column: "waiting-to-deploy", labels: { column: "Waiting to deploy", columnKind: "other" } }),
  summary("Running one", { assignee: drew, progress: { done: 2, total: 6, current: "Drawing" }, labels: { column: "In progress", columnKind: "working", type: "Feature" } }),
  summary("Waiting one", { assignee: nora, column: "blocked", labels: { column: "Blocked", columnKind: "blocked", type: "Bug", priority: "Critical", priorityRed: true } }),
  summary("Closed one", { column: "done", labels: { column: "Done", columnKind: "done", type: "Bug" } })
];
const lives = new Map<string, TaskLive>([
  ["Running one", { state: "running", step: "Drawing mockups", since: "2026-12-02T11:00:00.000Z" }],
  ["Waiting one", { state: "waiting", since: new Date(NOW - 2 * 3_600_000).toISOString() }],
  ["Idle one", { state: "idle", since: "2026-12-02T10:00:00.000Z" }]
]);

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
    assert.equal(textOf(rows[0]), "Waiting onenoraBug·Critical·Waits for your answer·2h");
    assert.equal(textOf(rows[1]), "Running onedrewFeature·In progress·2/6·Drawing mockups");
    assert.match(textOf(rows[2]), /^Idle onedrewWaiting to deploy·since \d\d:\d\d$/);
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

test("a chat without tasks shows its Agents as before, no fold", () => {
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(<TooltipProvider><ChatMembersPanel conversationId="chat-2" rows={{ current: [], previous: [] }}
      activity={sessionsMemberActivity([])} runIdsByParticipantId={new Map()} memberTitle={() => ""} onOpenMember={noop} onClose={noop} /></TooltipProvider>);
  });
  assert.equal(renderer.root.findAll(byTestId("chat-tasks")).length, 0);
  assert.equal(renderer.root.findAll(byTestId("chat-agents-fold")).length, 0);
  act(() => renderer.unmount());
});

const participants = [{ id: "p-nora", handle: "nora", roleConfigId: "software-engineer", kind: "claude-code" }] as unknown as ChatParticipant[];

function question(patch: Partial<ChatAppToolApproval> = {}): ChatAppToolApproval {
  return {
    id: "question-1", conversationId: "chat-1", requesterParticipantId: "p-nora", requesterHandle: "nora", requesterRoleConfigId: "software-engineer",
    toolName: "app_tool_permission", capability: "permissions.request", status: "pending", summary: "Cap or stream?",
    request: { kind: "toolPermission", agentMode: "default", toolName: "AskUserQuestion", userQuestion: { questions: [
      { id: "q1", header: "Search", question: "Cap or stream?", options: [{ label: "Cap" }, { label: "Stream" }], multiSelect: false, allowsOther: false }
    ] } },
    createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z", ...patch
  } as ChatAppToolApproval;
}

test("a task waiting for the User shows its assignee's card, answered as in the chat, and Open in chat marks the chat's own", async () => {
  const record: TaskRecord = { ...tasks[2], notes: "Found: a 6 MB response.", history: [], plan: [{ text: "Choose", status: "in_progress" }] };
  bridge.consensus = {
    tasksRequest: async () => ({ ok: true, value: record }),
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const answers: Array<{ id: string; approve: boolean }> = [];
  const focused: string[] = [];
  const context = {
    participants, settings: { chatParticipantConfigs: [], chatRoleConfigs: [], cliProviderHosts: [] } as unknown as AppSettings,
    submittingChoiceIds: new Set<string>(), submittingApprovalIds: new Set<string>(),
    onCompactParticipant: async () => undefined,
    onRespondToAppToolApproval: async (id: string, approve: boolean) => { answers.push({ id, approve }); },
    contextUsageByParticipant: new Map(), sessionsByParticipant: new Map(), continuedMentionRequestIds: new Set<string>(),
    inferredParticipantRequestsByTrigger: new Map(), liveProgressById: new Map()
  } as unknown as ChatPanelMessageContext;
  const conversation = {
    id: "chat-1", kind: "chat", repoPath: "/repo", messages: [],
    metadata: { participants, pendingAppToolApprovals: [question(), question({ id: "other", requesterParticipantId: "p-drew" })] }
  } as unknown as Conversation;
  // Mounted with react-dom: the kit selects (Radix) keep their lists in a
  // portal, which react-test-renderer cannot hold.
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><ApprovalLinkContext.Provider value={(id) => focused.push(id)}>
      <ChatTaskPanel taskId="Waiting one" board={board} live={lives.get("Waiting one")} conversation={conversation} participants={participants}
        messageContext={context} onBack={noop} onClose={noop} onOpenMember={noop} />
    </ApprovalLinkContext.Provider></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  try {
    const cards = host.querySelector<HTMLElement>("[data-testid=task-cards]")!;
    assert.ok(cards.hasAttribute("data-card-copy"), "a copy: a jump marks the chat's own card");
    assert.match(cards.textContent ?? "", /Cap or stream\?/);
    assert.equal(cards.querySelectorAll("[data-app-tool-approval-id=other]").length, 0, "only its assignee's cards");
    await domAct(async () => { cards.querySelector<HTMLButtonElement>("button.chat-choice-cancel")!.click(); });
    assert.deepEqual(answers, [{ id: "question-1", approve: false }]);
    await domAct(async () => { host.querySelector<HTMLButtonElement>("[data-testid=task-card-open-in-chat]")!.click(); });
    assert.deepEqual(focused, ["question-1"]);
    assert.match(host.querySelector("[data-testid=task-waiting]")?.textContent ?? "", /Waits for your answer/);
    assert.match(host.querySelector("[data-testid=task-waiting] .task-waitbox-age")?.textContent ?? "", /^ · \d+[smhd]/, "its age apart, small letters (mockup v5, 02)");
    assert.equal(host.querySelector(".chat-task-panel-crumb")?.tagName, "SPAN", "a crumb, not the header's title");
    assert.match(host.querySelector("[data-testid=task-plan]")?.textContent ?? "", /0\/1Choose/);
    assert.equal(host.querySelector("[data-testid=task-column]")?.textContent, "Blocked");
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
  }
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
  assert.deepEqual(taskCards(conversation, "p-nora", "task-b").map((card) => card.kind), ["approval"]);
  assert.deepEqual(taskCards(conversation, "p-nora", "task-a").map((card) => card.kind), ["message"], "A's own choice stays A's");
});

test("an open task says after its assignee how it is doing: working, background tasks, removed from the chat, chat archived; never \"not running\"", () => {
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
        root.render(<TooltipProvider><TaskView task={task} board={board} live={live} update={async () => undefined} reload={noop} /></TooltipProvider>);
      });
      const state = host.querySelector("[data-testid=task-assignee] .task-assignee-state")?.textContent ?? undefined;
      domAct(() => root.unmount());
      host.remove();
      return state;
    };
    assert.equal(said(record({}), { state: "running", since: "2026-12-02T11:00:00.000Z" }), "· working");
    // The User, 2026-12-02: no "not running" in the work column; the column is the truth.
    assert.equal(said(record({}), { state: "idle", since: "2026-12-02T11:00:00.000Z" }), undefined);
    assert.equal(said(record({}), { state: "background", backgroundTasks: 2, since: "2026-12-02T11:00:00.000Z" }), "· background tasks");
    const onHold = record({ column: "on-hold", labels: { column: "On hold", columnKind: "paused" } });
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
  const status = host.querySelector("[data-testid=chat-task-row] .chat-task-status");
  assert.equal(status?.className, "chat-task-status is-background");
  assert.equal(host.querySelector("[data-testid=chat-task-row] .chat-task-meta")?.textContent, "Background·2 tasks");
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
    assert.equal(host.querySelector("[data-testid=chat-task-row] .chat-task-status")?.className, "chat-task-status is-stopped");
    assert.match(host.querySelector("[data-testid=chat-task-row] .chat-task-meta")?.textContent ?? "", /^Background stopped·1h$/);
    domAct(() => {
      root.render(<TooltipProvider><TaskView task={{ ...task, notes: "", history: [] }} board={board} live={stopped} update={async () => undefined} /></TooltipProvider>);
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

test("the User comments under a task and answers a comment, sees whom one did not reach, and takes a subscriber off", async () => {
  const asked: Array<Record<string, unknown>> = [];
  let reloads = 0;
  bridge.consensus = {
    tasksRequest: async (request: Record<string, unknown>) => {
      asked.push(request);
      if (request.action === "project-members") return { ok: true, value: { members: [] } };
      return { ok: true, value: {} };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const record: TaskRecord = {
    ...summary("Release 1.12", { assignee: drew, commentCount: 1 }), notes: "", history: [],
    subscribers: [{ conversationId: "chat-2", participantId: "p-rel", handle: "rel", chatTitle: "Release", at: "2026-12-02T10:00:00.000Z", by: "@rel" }],
    comments: [{
      id: "c-1", taskId: "Release 1.12", seq: 1, at: "2026-12-02T10:00:00.000Z", by: "@rel", chat: { id: "chat-2", title: "Release" },
      body: "Don't release the version, I'll release it myself.", chain: 0,
      deliveries: [{ handle: "drew", conversationId: "chat-1", participantId: "p-drew", outcome: "not-delivered", reason: "its chat is archived" }]
    }]
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><TaskView task={record} board={board} update={async () => undefined} reload={() => { reloads += 1; }} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const type = async (text: string): Promise<void> => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-testid=task-comment-form] textarea")!;
    await domAct(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const send = async (): Promise<void> => {
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-comment-send]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    const comment = host.querySelector("[data-testid=task-comment]")!;
    assert.match(comment.textContent ?? "", /@relRelease.*Don't release the version/);
    assert.equal(host.querySelector("[data-testid=task-comment-problem]")?.textContent, "Did not reach @drew: its chat is archived.");
    await type("Agreed: Drew stops at the build.");
    await send();
    const sent = asked.filter((request) => request.action === "comment");
    assert.deepEqual(sent.map((request) => [request.taskId, request.body, request.replyTo]), [["Release 1.12", "Agreed: Drew stops at the build.", undefined]]);
    assert.equal(typeof sent[0]!.requestId, "string");
    assert.equal(reloads, 1);
    // An answer to the comment names it.
    await domAct(async () => { comment.querySelector<HTMLButtonElement>("button[aria-label=Reply]")!.click(); });
    assert.match(host.querySelector(".task-comment-replying")?.textContent ?? "", /Replying to @rel/);
    await type("OK.");
    await send();
    assert.equal(asked.filter((request) => request.action === "comment").at(-1)!.replyTo, "c-1");
    // A subscriber taken off from the task.
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-subscriber] button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(asked.filter((request) => request.action === "subscribe"),
      [{ action: "subscribe", taskId: "Release 1.12", on: false, member: { conversationId: "chat-2", participantId: "p-rel" } }]);
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
  }
});

test("a comment draft whose answer was lost is sent again as the same comment; a changed draft is a new one", async () => {
  const asked: Array<Record<string, unknown>> = [];
  let answers = [{ ok: false, error: { code: "server_unavailable", message: "Your server did not answer." } }, { ok: true, value: {} }, { ok: true, value: {} }];
  bridge.consensus = {
    tasksRequest: async (request: Record<string, unknown>) => {
      if (request.action === "project-members") return { ok: true, value: { members: [] } };
      asked.push(request);
      const [next, ...rest] = answers;
      answers = rest;
      return next ?? { ok: true, value: {} };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop
  };
  const record: TaskRecord = { ...summary("Release 1.12", { assignee: drew }), notes: "", history: [], subscribers: [], comments: [] };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await domAct(async () => {
    root.render(<TooltipProvider><TaskView task={record} board={board} update={async () => undefined} reload={noop} /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const type = async (text: string): Promise<void> => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-testid=task-comment-form] textarea")!;
    await domAct(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const send = async (): Promise<void> => {
    await domAct(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=task-comment-send]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    await type("Hold the release.");
    await send();
    assert.equal(host.querySelector("[data-testid=task-comment-form] .task-error")?.textContent, "Your server did not answer.");
    await send();
    assert.equal(asked[1]!.requestId, asked[0]!.requestId, "the same draft, the same comment");
    await type("Hold the release until Friday.");
    await send();
    assert.notEqual(asked[2]!.requestId, asked[1]!.requestId, "an edited draft is another comment");
  } finally {
    await domAct(async () => { root.unmount(); });
    host.remove();
  }
});

test("older comments join the newest ones only without a gap: a comment made since does not hide the one in between", () => {
  const comment = (seq: number) => ({ id: `c-${seq}`, taskId: "t", seq, at: "2026-12-02T10:00:00.000Z", by: "User", body: `#${seq}`, chain: 0, deliveries: [] });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => comment(from + index));
  assert.deepEqual(shownComments(range(6, 15), range(16, 25)).map((item) => item.seq), range(6, 25).map((item) => item.seq));
  // #26 came: the newest are 17..26; the older page 6..15 waits until #16 is read.
  assert.deepEqual(shownComments(range(6, 15), range(17, 26)).map((item) => item.seq), range(17, 26).map((item) => item.seq));
  assert.deepEqual(shownComments(range(6, 16), range(17, 26)).map((item) => item.seq), range(6, 26).map((item) => item.seq));
  assert.deepEqual(shownComments([], []), []);
});
