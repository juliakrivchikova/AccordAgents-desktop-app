import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { BoardColumns } from "./board-columns";
import { taskStartMessage } from "./start-task";
import { TasksBoardApp } from "./tasks-board-app";
import { boardTargetFromHash, boardTaskLive, isTasksBoardPage } from "./use-board";

const noop = (): void => undefined;
const board = { ...defaultTaskBoard("/work/app"), fields: [
  { id: "size", name: "Size", kind: "list" as const, values: ["S", "M"], onCards: true },
  { id: "points", name: "Story points", kind: "list" as const, values: ["1", "8"], onCards: true }
] };

function summary(id: string, patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id, project: "/work/app", title: `Task ${id}`, column: "backlog", fields: {}, links: [], version: 1,
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "User", updatedBy: "User",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "Backlog", columnKind: "backlog" }, ...patch
  };
}

test("the board's page and place come from its hash", () => {
  assert.equal(isTasksBoardPage("#tasks"), true);
  assert.equal(isTasksBoardPage("#tasks?project=%2Fwork%2Fapp"), true);
  assert.equal(isTasksBoardPage("#taskschat"), false);
  assert.equal(isTasksBoardPage(""), false);
  assert.deepEqual(boardTargetFromHash("#tasks?project=%2Fwork%2Fapp&chat=c1&task=t1"), { project: "/work/app", chat: "c1", taskId: "t1" });
  assert.deepEqual(boardTargetFromHash("#tasks?project="), { project: "" });
});

test("a task's live state on the board is put right by the chat list", () => {
  const running = summary("a", { assignee: { participantId: "p", handle: "nora" }, live: { state: "running", step: "Reading", since: "2026-12-02T10:00:00.000Z" } });
  const chat = (patch: Partial<ConversationSummary>) => ({ id: "c", title: "C", ...patch }) as ConversationSummary;
  assert.equal(boardTaskLive(running, chat({ running: true }))?.state, "running");
  assert.equal(boardTaskLive(running, chat({ running: false }))?.state, "idle", "a quit cut its turn");
  assert.equal(boardTaskLive(running, chat({ archived: true }))?.state, "archived");
  assert.equal(boardTaskLive(running, undefined)?.state, "running", "a chat this computer does not list: the server's");
  // Its turn over, its CLI's background tasks still run: their own state.
  const withBackground = summary("b", { assignee: { participantId: "p", handle: "nora" }, live: { state: "running", backgroundTasks: 2, since: "2026-12-02T10:00:00.000Z" } });
  assert.deepEqual(boardTaskLive(withBackground, chat({ running: false })), { state: "background", backgroundTasks: 2, since: "2026-12-02T10:00:00.000Z" });
});

test("Start's first message is the task as written, with its id", () => {
  const text = taskStartMessage({
    id: "t-1", title: "Board on the phone", notes: "Columns as pages.", links: [{ label: "Mock", url: "https://example.com/m" }],
    labels: { type: "Feature", priority: "Minor" }
  });
  assert.equal(text, "Board on the phone\n\nType: Feature. Priority: Minor.\n\nColumns as pages.\n\nLinks:\n- [Mock](https://example.com/m)\n\nThis is task t-1 on the board.");
  // Items the User put on its checklist before Start go with it, so the main session ticks them (review 2026-12-03).
  const listed = taskStartMessage({
    id: "t-2", title: "Release", notes: "", links: [], labels: {},
    checklist: [{ id: "a1", text: "Close the Jira ticket", done: false }, { id: "b2", text: "Write the notes", done: true }]
  });
  assert.equal(listed, "Release\n\nChecklist (tick each item with app_tasks_update as you do it; the task cannot go to Done while one is open):\n" +
    "- [ ] Close the Jira ticket\n- [x] Write the notes\n\nThis is task t-2 on the board.");
});

test("the board shows a project's columns; Start makes a chat, gives it the task and its first message, and shows it", async () => {
  const tasks: TaskSummary[] = [
    summary("backlog-1", { title: "Board on the phone", type: "feature", priority: "minor", fields: { size: "M", points: "8" }, labels: { column: "Backlog", columnKind: "backlog", type: "Feature", priority: "Minor", fields: { Size: "M", "Story points": "8" } } }),
    summary("waiting-1", { column: "blocked", conversationId: "chat-1", assignee: { participantId: "p-nora", handle: "nora" },
      live: { state: "waiting", since: "2026-12-02T09:30:00.000Z" }, progress: { done: 3, total: 7 },
      labels: { column: "Blocked", columnKind: "blocked", type: "Bug", priority: "Critical", priorityRed: true } }),
    summary("done-1", { column: "done", labels: { column: "Done", columnKind: "done", type: "Bug" } })
  ];
  const calls: string[] = [];
  const record = (id: string): TaskRecord => ({ ...tasks.find((task) => task.id === id)!, notes: "", history: [] });
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      calls.push(request.action === "update" ? `update ${String((request as { chat?: string }).chat)} ${String((request as { startOpen?: boolean }).startOpen)}` : request.action);
      if (request.action === "projects") return { ok: true, value: { projects: [{ project: "/work/app", open: 2, waiting: 1 }] } };
      if (request.action === "list") return { ok: true, value: { board, tasks, doneTotals: { done: 9 } } satisfies TaskListValue };
      if (request.action === "read") return { ok: true, value: record(request.taskId) };
      return { ok: true, value: record("backlog-1") };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop,
    onTasksBoardTarget: () => noop,
    listConversations: async () => [{ id: "chat-1", title: "Задачи и доска" }],
    createChatConversation: async (request: { title: string; repoPath?: string; skipDefaultParticipants?: boolean }) => {
      calls.push(`create ${request.title} ${request.repoPath} ${String(request.skipDefaultParticipants)}`);
      return { conversation: { id: "chat-new", metadata: { mainSessionParticipantId: "p-main", participants: [{ id: "p-main", handle: "main" }] } } };
    },
    sendChatMessage: async (request: { conversationId: string; content: string }) => { calls.push(`send ${request.conversationId} ${request.content.split("\n")[0]}`); },
    openTaskChat: async (target: { conversationId: string }) => { calls.push(`open ${target.conversationId}`); },
    openConversation: async () => undefined,
    setChatArchived: async () => undefined
  };
  window.history.replaceState(null, "", "#tasks?project=%2Fwork%2Fapp");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<TooltipProvider><TasksBoardApp /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  try {
    const columns = [...host.querySelectorAll<HTMLElement>("[data-testid=tasks-board-column]")];
    assert.deepEqual(columns.map((column) => column.dataset.columnId), board.columns.map((column) => column.id));
    const blocked = columns.find((column) => column.dataset.columnId === "blocked")!;
    const waiting = blocked.querySelector<HTMLElement>("[data-testid=tasks-board-card]")!;
    assert.ok(waiting.classList.contains("is-waiting"), "a yellow edge");
    assert.match(waiting.textContent ?? "", /BugCriticalWaits for answer.*Задачи и доска3\/7/);
    assert.match(host.querySelector("[data-column-id=backlog]")?.textContent ?? "", /Board on the phoneFeatureMinorM8 ptsNot started/, "story points with their unit");
    const done = host.querySelector<HTMLElement>("[data-column-id=done]")!;
    assert.match(done.textContent ?? "", /Done9/);
    assert.equal(done.querySelector("[data-testid=tasks-board-show-more]")?.textContent, "Show 8 more");
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-task-id=backlog-1]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.ok(host.querySelector("[data-testid=tasks-board-drawer] [data-testid=task-view]"), "the task opens in the drawer");
    const start = host.querySelector("[data-testid=tasks-board-start]")!;
    const assignee = host.querySelector("[data-testid=tasks-board-drawer] [data-testid=task-assignee]")!;
    assert.ok(start.compareDocumentPosition(assignee) & Node.DOCUMENT_POSITION_FOLLOWING, "nobody on it yet: its assignee under Start (mockup v5, 06)");
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid=tasks-board-start]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.deepEqual(calls.filter((call) => /^(create|update|send|open)/.test(call)), [
      "create Board on the phone /work/app true", "update chat-new true", "send chat-new Board on the phone", "open chat-new"
    ]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("a task opened in the drawer comes into sight on the board, and stays there as the board narrows, never against the User's scrolling", async () => {
  assert.equal((globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM, true, "run with scripts/renderer-jsdom-setup.mjs");
  let resized = noop;
  let width = 600;
  const KeptObserver = globalThis.ResizeObserver;
  const keptScroll = HTMLElement.prototype.scrollIntoView;
  const keptWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true,
    get(this: HTMLElement) { return this.dataset.testid === "tasks-board-columns" ? width : 0; } });
  globalThis.ResizeObserver = class { constructor(callback: () => void) { resized = callback; } observe = noop; unobserve = noop; disconnect = noop; } as unknown as typeof ResizeObserver;
  const revealed: string[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { revealed.push(`${this.closest<HTMLElement>("[data-column-id]")?.dataset.columnId}:${this.dataset.taskId}`); };
  const task = (column: string) => summary("t", { column, labels: { column, columnKind: column === "done" ? "done" : "backlog" } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (openTaskId: string | undefined, tasks: TaskSummary[], columns = board.columns) => act(async () => {
    root.render(<BoardColumns board={{ ...board, columns }} tasks={tasks} doneTotals={{}} live={() => undefined} chatTitle={() => undefined}
      openTaskId={openTaskId} onOpenTask={noop} onShowMore={noop} />);
  });
  try {
    await render(undefined, [task("done")]);
    await render("t", [task("done")]);
    assert.deepEqual(revealed, ["done:t"], "opened: its Done row into sight");
    resized();
    assert.equal(revealed.length, 1, "the board's width unchanged (a scrollbar, a height change): no scroll");
    width = 400; resized();
    resized();
    assert.deepEqual(revealed, ["done:t", "done:t"], "the drawer dragged wider: follows it, once");
    await render("t", [task("done")]);
    await render("t", [], board.columns);
    await render("t", [task("done")]);
    assert.equal(revealed.length, 2, "a re-read, or a search that hides it and shows it again, leaves the User's scrolling alone");
    await render("t", [task("backlog")]);
    assert.deepEqual(revealed.at(-1), "backlog:t", "moved to another column: there");
    await render("t", [task("done")], board.columns.filter((column) => column.id !== "done"));
    width = 500; resized();
    assert.equal(revealed.length, 3, "its column hidden by a filter: nothing to show");
    await render("t", [task("done")]);
    assert.deepEqual(revealed.at(-1), "done:t", "its column shown again: into sight");
    await render("t", [task("done")], board.columns.filter((column) => column.id !== "done"));
    await render("t", [task("done")]);
    assert.equal(revealed.length, 5, "hidden and shown again in the same column: into sight again");
    await render(undefined, [task("done")]);
    width = 600; resized();
    assert.equal(revealed.length, 5, "closed: nothing followed");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.ResizeObserver = KeptObserver;
    HTMLElement.prototype.scrollIntoView = keptScroll;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", keptWidth);
  }
});
