import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import type { ConversationSummary } from "../../../../shared/types";
import { BoardColumns, revealInScroller } from "./board-columns";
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

/** A scroller and an item laid out by hand (jsdom lays nothing out): the
 *  item's box follows the scroller's scroll, as a real one does, whenever
 *  it is mounted. */
function laidOut(scroller: HTMLElement, size: { width: number; height: number }, isItem: (element: HTMLElement) => boolean,
  at: { left: number; top: number; width: number; height: number }) {
  const view = { width: size.width, height: size.height };
  let scrollLeft = 0;
  let scrollTop = 0;
  const rect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(scroller, "clientWidth", { configurable: true, get: () => view.width });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => view.height });
  Object.defineProperty(scroller, "scrollLeft", { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = Math.max(0, value); } });
  Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, value); } });
  const kept = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this === scroller) return rect(0, 0, view.width, view.height);
    if (isItem(this)) return rect(at.left - scrollLeft, at.top - scrollTop, at.width, at.height);
    return kept.call(this);
  };
  return {
    view,
    scroll: () => ({ left: scrollLeft, top: scrollTop }),
    scrollTo: (left: number) => { scrollLeft = left; },
    restore: () => { HTMLElement.prototype.getBoundingClientRect = kept; }
  };
}

test("a task opened in the drawer stays in sight on the board: once as it opens and as the board narrows, never against the User's scrolling", async () => {
  assert.equal((globalThis as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM, true, "run with scripts/renderer-jsdom-setup.mjs");
  const observers: Array<() => void> = [];
  const KeptObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) { observers.push(callback); }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  const tasks = [
    summary("backlog-1"),
    summary("done-1", { column: "done", labels: { column: "Done", columnKind: "done", type: "Bug" } })
  ];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let layout: ReturnType<typeof laidOut> | undefined;
  const render = (openTaskId?: string, list: TaskSummary[] = tasks): Promise<void> => act(async () => {
    root.render(<BoardColumns board={board} tasks={list} doneTotals={{ done: 1 }} live={() => undefined} chatTitle={() => undefined}
      openTaskId={openTaskId} onOpenTask={noop} onShowMore={noop} />);
  });
  try {
    await render();
    const scroller = host.querySelector<HTMLElement>("[data-testid=tasks-board-columns]")!;
    scroller.style.padding = "14px 16px 16px";
    // The Done column past the board's right edge once the drawer took its room.
    layout = laidOut(scroller, { width: 600, height: 400 }, (element) => element.dataset.taskId === "done-1", { left: 700, top: 60, width: 214, height: 40 });
    await render("done-1");
    assert.deepEqual(layout.scroll(), { left: 700 + 214 + 16 - 600, top: 0 }, "scrolled just enough to show it whole, with the board's own margin");
    // The drawer dragged wider: the board follows the card.
    layout.view.width = 500;
    for (const observer of observers) observer();
    assert.equal(layout.scroll().left, 700 + 214 + 16 - 500);
    // The User scrolls the board back; the board read again, or another
    // render, leaves her scrolling alone.
    layout.scrollTo(0);
    await render("done-1", tasks.map((task) => ({ ...task })));
    assert.equal(layout.scroll().left, 0, "a re-read does not scroll");
    // Closed: the board no longer follows anything.
    await render(undefined);
    for (const observer of observers) observer();
    assert.equal(layout.scroll().left, 0);
    // A task the board has not read yet (opened from a chat): it comes into sight once its card shows.
    await render("done-1", [tasks[0]!]);
    assert.equal(layout.scroll().left, 0);
    await render("done-1");
    assert.equal(layout.scroll().left, 700 + 214 + 16 - 500);
  } finally {
    layout?.restore();
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.ResizeObserver = KeptObserver;
  }
});

test("revealing scrolls the least: back to a card left of the board, and a card wider than the board shows its start", () => {
  const scroller = document.createElement("div");
  const item = document.createElement("div");
  scroller.append(item);
  document.body.append(scroller);
  const layout = laidOut(scroller, { width: 600, height: 400 }, (element) => element === item, { left: 40, top: 500, width: 214, height: 40 });
  try {
    layout.scrollTo(200);
    revealInScroller(scroller, item);
    assert.deepEqual(layout.scroll(), { left: 40, top: 140 }, "left edge to the board's start; the bottom row up into sight");
  } finally {
    layout.restore();
  }
  const wide = laidOut(scroller, { width: 100, height: 400 }, (element) => element === item, { left: 300, top: 0, width: 214, height: 40 });
  try {
    revealInScroller(scroller, item);
    assert.equal(wide.scroll().left, 300, "its start, not its end");
    revealInScroller(scroller, item);
    assert.equal(wide.scroll().left, 300, "in sight already: no scroll");
  } finally {
    wide.restore();
    scroller.remove();
  }
});
