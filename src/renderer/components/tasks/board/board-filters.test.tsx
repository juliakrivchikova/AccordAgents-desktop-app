import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { setActiveLocale } from "../../../../shared/i18n";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { multiSelectLabel, multiSelectToggled } from "../../primitives";
import { NOT_ASSIGNED, boardAssignees, filteredBoardTasks, keptFilters, liveFilters, NO_FILTERS } from "./board-filters-state";
import { boardProjectLabel, projectFilterQuery } from "./board-projects";
import { TasksBoardApp } from "./tasks-board-app";

/**
 * The board's filters (the User, 2026-12-03): several values of each field,
 * none meaning all, remembered per project on this computer but the chat's,
 * which follows where the board was opened.
 */

globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback): number => setTimeout(() => callback(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (handle: number): void => clearTimeout(handle);

const board = { ...defaultTaskBoard("/work/app"), fields: [{ id: "size", name: "Size", kind: "list" as const, values: ["S", "M"], onCards: true }] };
const KEY = "accordagents.tasks.boardFilters.v1";

test("project filters keep different folder names distinct in Chinese", () => {
  try {
    setActiveLocale("zh-CN");
    const paths = ["/work/Settings", "/work/设置"];
    const options = paths.map((value) => ({ value, label: boardProjectLabel(value) }));
    assert.equal(multiSelectLabel(paths, options), "Settings, 设置");
    assert.equal(multiSelectLabel(["1m"], []), "1m");
  } finally {
    setActiveLocale("en");
  }
});

function task(id: string, patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id, project: "/work/app", title: id, type: "bug", priority: "major", column: "in-progress", fields: {}, links: [], version: 1, conversationId: "chat-1",
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "User", updatedBy: "User",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "In progress", columnKind: "working", type: "Bug" }, ...patch
  };
}

const tasks = [
  task("bug-drew", { assignee: { participantId: "p-d", handle: "drew" }, fields: { size: "S" } }),
  task("feature-nora", { type: "feature", priority: "minor", assignee: { participantId: "p-n", handle: "nora" }, conversationId: "chat-2" }),
  task("split", { type: "feature", assignee: { participantId: "p-m", handle: "main" },
    members: [{ participantId: "p-t", handle: "taylor", column: "in-progress" }], fields: { size: "M" } }),
  task("nobody", { column: "backlog" })
];
const ids = (list: readonly TaskSummary[]): string[] => list.map((item) => item.id);

test("filters let through tasks with any value chosen of each field, every field at once; none chosen is all", () => {
  assert.deepEqual(ids(filteredBoardTasks(tasks, NO_FILTERS, [])), ["bug-drew", "feature-nora", "split", "nobody"]);
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, types: ["feature"] }, [])), ["feature-nora", "split"]);
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, types: ["feature", "bug"], priorities: ["minor"] }, [])), ["feature-nora"]);
  // A split task is its members' too; "Not assigned" is a value of its own.
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, assignees: ["taylor"] }, [])), ["split"]);
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, assignees: ["drew", NOT_ASSIGNED] }, [])), ["bug-drew", "nobody"]);
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, assignees: ["Drew"] }, [])), ["bug-drew"], "whatever the case, as the server");
  assert.deepEqual(ids(filteredBoardTasks(tasks, { ...NO_FILTERS, fields: { size: ["M", "S"] } }, [])), ["bug-drew", "split"]);
  assert.deepEqual(ids(filteredBoardTasks(tasks, NO_FILTERS, ["chat-2"])), ["feature-nora"]);
  assert.deepEqual(boardAssignees(tasks, ["zed", NOT_ASSIGNED]), ["drew", "main", "nora", "taylor", "zed"]);
  // The server's list of who works in the chats shown, when it gives one: not narrowed by the filters.
  assert.deepEqual(boardAssignees([], ["zed"], ["drew", "nora"]), ["drew", "nora", "zed"]);
});

test("the board asks the server for its filters and chats; one chat goes as chat, which a server of before them knows", () => {
  const listFilterQuery = (filters: typeof NO_FILTERS, chats: string[]) => projectFilterQuery(filters, chats, "/work/app", undefined).query;
  assert.deepEqual(listFilterQuery(NO_FILTERS, []), {});
  assert.deepEqual(listFilterQuery(NO_FILTERS, ["chat-1"]), { chat: "chat-1" });
  assert.deepEqual(listFilterQuery({ types: ["bug"], priorities: [], assignees: [NOT_ASSIGNED], columns: ["done"], fields: { size: ["S"], empty: [] } }, ["chat-1", "chat-2"]),
    { chats: ["chat-1", "chat-2"], columns: ["done"], types: ["bug"], assignees: [NOT_ASSIGNED], fieldValues: { size: ["S"] } });
});

test("kept filters drop what is gone from the board, and whatever was stored reads as filters", () => {
  const kept = { types: ["bug", "epic"], priorities: ["gone"], assignees: ["drew"], columns: ["in-progress", "old"], fields: { size: ["XL", "S"], gone: ["x"] } };
  assert.deepEqual(liveFilters(kept, board), { types: ["bug"], priorities: [], assignees: ["drew"], columns: ["in-progress"], fields: { size: ["S"] } });
  assert.deepEqual(keptFilters({ types: ["bug", 3, "bug", ""], fields: { size: "S", other: ["M"] } }),
    { types: ["bug"], priorities: [], assignees: [], columns: [], fields: { other: ["M"] } });
  assert.deepEqual(keptFilters("junk"), NO_FILTERS);
  assert.deepEqual(keptFilters({ assignees: ["Drew", "drew", NOT_ASSIGNED] }).assignees, ["drew", NOT_ASSIGNED]);
  assert.deepEqual([multiSelectLabel([], []), multiSelectLabel(["bug"], [{ value: "bug", label: "Bug" }]),
    multiSelectLabel(["a", "b"], [{ value: "a", label: "A" }, { value: "b", label: "B" }]), multiSelectLabel(["a", "b", "c"], [])], ["All", "Bug", "A, B", "3 selected"]);
  // Checked in the options' order; a value chosen but no longer offered stays when another is picked.
  const offered = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
  assert.deepEqual([multiSelectToggled(["b"], offered, "a", true), multiSelectToggled(["gone", "b"], offered, "a", true), multiSelectToggled(["gone", "b"], offered, "b", false)],
    [["a", "b"], ["a", "b", "gone"], ["gone"]]);
});

async function openBoard(hash: string, listed: TaskSummary[], lists: Array<string | undefined>): Promise<{ host: HTMLDivElement; done: () => Promise<void> }> {
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      if (request.action === "projects") return { ok: true, value: { projects: [{ project: "/work/app", open: 1, waiting: 0 }] } };
      if (request.action === "list") {
        const chat = (request as { chat?: string }).chat;
        lists.push(chat);
        return { ok: true, value: { board, tasks: listed.filter((item) => !chat || item.conversationId === chat), doneTotals: {} } satisfies TaskListValue };
      }
      return { ok: true, value: { ...listed[0]!, notes: "", history: [] } satisfies TaskRecord };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => () => undefined,
    onTasksBoardTarget: () => () => undefined,
    listConversations: async () => [
      { id: "chat-1", title: "Задачи и доска", kind: "chat", repoPath: "/work/app" },
      { id: "chat-2", title: "Другой чат", kind: "chat", repoPath: "/work/app" },
      { id: "chat-3", title: "Чужой проект", kind: "chat", repoPath: "/work/other" }
    ]
  };
  window.history.replaceState(null, "", hash);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<TooltipProvider><TasksBoardApp /></TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return { host, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}

const cards = (host: HTMLElement): string[] => [...host.querySelectorAll("[data-testid=tasks-board-card]")].map((card) => card.getAttribute("data-task-id")!);
const click = async (element: Element | null): Promise<void> => {
  assert.ok(element, "the element is there");
  await act(async () => {
    (element as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};

test("a board opened from a chat shows that chat in a chip; its × shows every chat; the chat is never remembered", async () => {
  localStorage.removeItem(KEY);
  const lists: Array<string | undefined> = [];
  const view = await openBoard("#tasks?project=%2Fwork%2Fapp&chat=chat-1", tasks, lists);
  try {
    const chat = view.host.querySelector("[data-testid=tasks-board-chat]")!;
    assert.equal(chat.textContent, "Chat:Задачи и доска");
    assert.equal(lists.at(-1), "chat-1", "one chat is asked of the server");
    assert.deepEqual(cards(view.host), ["nobody", "bug-drew", "split"]);
    assert.ok(view.host.querySelector("[data-testid=tasks-board-filters-reset]"), "Reset is offered");
    await click(view.host.querySelector("[data-testid=tasks-board-chat-clear]"));
    assert.equal(view.host.querySelector("[data-testid=tasks-board-chat]"), null, "only the filters in force have a chip");
    assert.equal(lists.at(-1), undefined, "the list asks for every chat");
    assert.deepEqual(cards(view.host), ["nobody", "bug-drew", "split", "feature-nora"]);
    assert.equal(view.host.querySelector("[data-testid=tasks-board-filters-reset]"), null, "nothing to reset");
    assert.equal(localStorage.getItem(KEY), null, "the chat is not kept");
  } finally {
    await view.done();
  }
});

test("the project's filters are remembered on this computer and come back with the board; Reset takes them all off", async () => {
  localStorage.setItem(KEY, JSON.stringify({ "/work/app": { types: ["feature"], columns: ["backlog", "in-progress"] }, "/work/other": { types: ["bug"] } }));
  const lists: Array<string | undefined> = [];
  let view = await openBoard("#tasks?project=%2Fwork%2Fapp", tasks, lists);
  try {
    assert.equal(view.host.querySelector("[data-testid=tasks-board-type]")?.textContent, "Type:Feature");
    assert.deepEqual(cards(view.host), ["split", "feature-nora"]);
    // Only the columns chosen.
    assert.deepEqual([...view.host.querySelectorAll("[data-testid=tasks-board-column]")].map((column) => column.getAttribute("data-column-id")), ["backlog", "in-progress"]);
    await click(view.host.querySelector("[data-testid=tasks-board-type-clear]"));
    assert.deepEqual(cards(view.host), ["nobody", "bug-drew", "split", "feature-nora"]);
    assert.deepEqual(JSON.parse(localStorage.getItem(KEY)!)["/work/app"].types, [], "kept without the type");
  } finally {
    await view.done();
  }
  view = await openBoard("#tasks?project=%2Fwork%2Fapp", tasks, lists);
  try {
    assert.equal(view.host.querySelector("[data-testid=tasks-board-type]"), null, "the type stays off");
    assert.equal(view.host.querySelector("[data-testid=tasks-board-column]")?.getAttribute("data-column-id"), "backlog", "the columns still chosen");
    await click(view.host.querySelector("[data-testid=tasks-board-filters-reset]"));
    assert.equal(view.host.querySelectorAll("[data-testid=tasks-board-column]").length, board.columns.length);
    assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem(KEY)!)), ["/work/other"], "another project's stay");
  } finally {
    await view.done();
  }
});

test("a filter's list takes several values and stays open while they are picked; the chat list offers the project's chats", async () => {
  localStorage.removeItem(KEY);
  const lists: Array<string | undefined> = [];
  const view = await openBoard("#tasks?project=%2Fwork%2Fapp&chat=chat-1", tasks, lists);
  try {
    const open = async (testId: string): Promise<HTMLElement[]> => {
      await act(async () => {
        view.host.querySelector(`[data-testid=${testId}]`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      return [...document.querySelectorAll<HTMLElement>("[data-slot=dropdown-menu-checkbox-item]")];
    };
    // One chat shown still offers the project's others, not another project's.
    const chatItems = await open("tasks-board-chat");
    assert.deepEqual(chatItems.map((item) => item.textContent), ["All", "Задачи и доска", "Другой чат"]);
    await click(chatItems[2]!);
    assert.equal(view.host.querySelector("[data-testid=tasks-board-chat]")?.textContent, "Chat:Задачи и доска, Другой чат");
    assert.equal(lists.at(-1), undefined, "several chats: every chat asked, filtered here");
    assert.ok(document.querySelector("[data-slot=dropdown-menu-content]"), "the list stays open");
    const escape = (): Promise<void> => act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await escape();
    // One with no value yet is chosen in the Filter menu.
    await click(view.host.querySelector("[data-testid=tasks-board-filter]"));
    const inMenu = (selector: string, text: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>(`[role=dialog][aria-label=Filter] ${selector}`)].find((item) => item.textContent === text);
    await act(async () => { inMenu("[role=tab]", "Type")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
    await click(inMenu("label", "Feature")!);
    await click(inMenu("label", "Bug")!);
    assert.equal(view.host.querySelector("[data-testid=tasks-board-type]")?.textContent, "Type:Bug, Feature", "in the board's order");
    assert.deepEqual(JSON.parse(localStorage.getItem(KEY)!)["/work/app"].types, ["bug", "feature"]);
    await escape();
    await click((await open("tasks-board-type")).find((item) => item.textContent === "All")!);
    await escape();
    assert.equal(view.host.querySelector("[data-testid=tasks-board-type]"), null, "All: no longer a filter in force");
    assert.deepEqual(JSON.parse(localStorage.getItem(KEY)!), {}, "and not kept");
  } finally {
    await view.done();
  }
});
