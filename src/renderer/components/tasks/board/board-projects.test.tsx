import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskBoard, type TaskListValue, type TaskSummary } from "../../../../shared/tasks";
import { NO_FILTERS } from "./board-filters-state";
import { joinBoards, joinProjectLists, projectFilterQuery, projectsScope } from "./board-projects";
import { TasksBoardApp } from "./tasks-board-app";

/** Several projects on one board (the User, 2026-12-19): their columns,
 *  types, priorities and list fields joined by name. */

globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback): number => setTimeout(() => callback(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (handle: number): void => clearTimeout(handle);

const app: TaskBoard = {
  ...defaultTaskBoard("/work/app"),
  columns: [{ id: "todo", name: "To do", kind: "backlog" }, { id: "doing", name: "Doing", kind: "working" }, { id: "done", name: "Done", kind: "done" }],
  types: [{ id: "bug", name: "Bug" }],
  fields: [{ id: "size", name: "Size", kind: "list", values: ["S"], onCards: true }]
};
const site: TaskBoard = {
  ...defaultTaskBoard("/work/site"),
  // Its "doing" is another name: the same id on another column.
  columns: [{ id: "doing", name: "Review", kind: "other" }, { id: "work", name: " doing", kind: "working" }, { id: "closed", name: "Done", kind: "done" }],
  types: [{ id: "defect", name: "bug" }, { id: "feature", name: "Feature" }],
  fields: [{ id: "estimate", name: "size", kind: "list", values: ["M"], onCards: false }]
};

function task(id: string, project: string, patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id, project, title: id, column: "todo", fields: {}, links: [], version: 1, createdAt: "2026-12-19T09:00:00.000Z", updatedAt: "2026-12-19T09:00:00.000Z",
    createdBy: "User", updatedBy: "User", columnAt: "2026-12-19T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "To do", columnKind: "backlog" }, ...patch
  };
}

const appTasks = [task("app-doing", "/work/app", { column: "doing", type: "bug", fields: { size: "S" } })];
const siteTasks = [
  task("site-review", "/work/site", { column: "doing", type: "feature" }),
  task("site-work", "/work/site", { column: "work", type: "defect", fields: { estimate: "M" } })
];
const list = (board: TaskBoard, tasks: TaskSummary[], doneTotals: Record<string, number>): TaskListValue => ({ board, tasks, doneTotals });

test("projects' boards join by name, a project's new entry next to its neighbour; one project's board stays as it is", () => {
  const { board, ids } = joinBoards([app, site]);
  // Named by their names: filters kept for several projects mean the same whatever projects come and go.
  assert.deepEqual(board.columns.map((column) => [column.id, column.name]), [["name:to do", "To do"], ["name:review", "Review"], ["name:doing", "Doing"], ["name:done", "Done"]]);
  assert.deepEqual(board.types.map((type) => type.id), ["name:bug", "name:feature"]);
  assert.deepEqual(board.fields.map((field) => [field.id, field.values]), [["name:size", ["S", "M"]]]);
  assert.deepEqual([...ids.columns.get("/work/site")!], [["doing", "name:review"], ["work", "name:doing"], ["closed", "name:done"]]);
  assert.deepEqual(joinBoards([site]).board.columns, site.columns, "one project: no join by name");

  const joined = joinProjectLists([
    { project: "/work/app", value: list(app, appTasks, { done: 2 }) },
    { project: "/work/site", value: list(site, siteTasks, { closed: 3 }) }
  ]);
  assert.deepEqual(joined.tasks.map((item) => [item.id, item.column, item.type, item.fields]),
    [["app-doing", "name:doing", "name:bug", { "name:size": "S" }], ["site-review", "name:review", "name:feature", {}], ["site-work", "name:doing", "name:bug", { "name:size": "M" }]]);
  assert.deepEqual(joined.doneTotals, { "name:done": 5 });
  assert.equal(joined.boards.get("/work/site"), site, "a project's own board for its task, New task and settings");
  const excluded = joinProjectLists([
    { project: "/work/app", value: list(app, appTasks, { done: 2 }) },
    { project: "/work/site", value: list(site, siteTasks, { closed: 3 }), excluded: true }
  ]);
  assert.deepEqual([excluded.tasks.map((item) => item.id), excluded.doneTotals, excluded.board.columns.length], [["app-doing"], { "name:done": 2 }, 4],
    "a project the filters leave nothing of: its columns, none of its tasks");
});

test("each project is asked for the filters in its own ids; one with nothing chosen of its own gives no tasks", () => {
  const joined = { ...joinBoards([app, site]), boards: new Map([["/work/app", app], ["/work/site", site]]) };
  const kept = { ...NO_FILTERS, columns: ["name:doing"], types: ["name:bug"], fields: { "name:size": ["M"] } };
  assert.deepEqual(projectFilterQuery(kept, ["chat-1"], "/work/site", joined),
    { query: { chat: "chat-1", columns: ["work"], types: ["defect"], fieldValues: { estimate: ["M"] } }, excluded: false });
  assert.equal(projectFilterQuery(kept, [], "/work/app", joined).excluded, true, "its Size has no M");
  assert.equal(projectFilterQuery({ ...NO_FILTERS, columns: ["name:review"] }, [], "/work/app", joined).excluded, true, "it has no Review column");
  const textSize: TaskBoard = { ...site, fields: [{ id: "estimate", name: "Size", kind: "text", onCards: false }] };
  const withText = { ...joinBoards([app, textSize]), boards: new Map([["/work/app", app], ["/work/site", textSize]]) };
  assert.equal(projectFilterQuery({ ...NO_FILTERS, fields: { "name:size": ["S"] } }, [], "/work/site", withText).excluded, true,
    "its Size is text: the server would filter nothing, so it gives no tasks");
  assert.deepEqual(projectFilterQuery({ ...NO_FILTERS, columns: ["gone"] }, [], "/work/app", joined), { query: {}, excluded: false },
    "a value gone from every board filters nothing");
  assert.deepEqual([projectsScope(["/work/app"]), projectsScope(["/work/site", "/work/app"]), projectsScope([])],
    ["/work/app", "[\"/work/app\",\"/work/site\"]", "[]"], "one project's filters are kept where they were");
});

test("the board shows every project when none is chosen, its cards marked with their project; New task asks which project", async () => {
  localStorage.setItem("accordagents.tasks.boardProjects.v2", "[]");
  const asked: string[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      if (request.action === "projects") return { ok: true, value: { projects: [{ project: "/work/app", open: 1, waiting: 0 }, { project: "/work/site", open: 2, waiting: 0 }] } };
      const project = (request as { project?: string }).project;
      const board = project === "/work/site" ? site : app;
      asked.push(`${request.action} ${project}`);
      if (request.action === "board") return { ok: true, value: board };
      if (request.action === "list") return { ok: true, value: list(board, project === "/work/site" ? siteTasks : appTasks, project === "/work/site" ? { closed: 3 } : { done: 2 }) };
      return { ok: false, error: { code: "invalid", message: "not here" } };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => () => undefined,
    onTasksBoardTarget: () => () => undefined,
    listConversations: async () => []
  };
  window.history.replaceState(null, "", "#tasks");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  await act(async () => { root.render(<TooltipProvider><TasksBoardApp /></TooltipProvider>); });
  await settle();
  try {
    assert.equal(host.querySelector("[data-testid=tasks-board-project]")?.textContent, "All projects");
    assert.deepEqual(asked.filter((call) => call.startsWith("list")).sort(), ["list /work/app", "list /work/site"]);
    const columns = [...host.querySelectorAll<HTMLElement>("[data-testid=tasks-board-column]")];
    assert.deepEqual(columns.map((column) => column.dataset.columnId), ["name:to do", "name:review", "name:doing", "name:done"]);
    const doing = host.querySelector("[data-column-id='name:doing']")!;
    assert.deepEqual([...doing.querySelectorAll("[data-testid=tasks-board-card]")].map((card) => card.getAttribute("data-task-id")), ["app-doing", "site-work"]);
    assert.deepEqual([...doing.querySelectorAll("[data-testid=tasks-board-card-project]")].map((chip) => chip.textContent), ["app", "site"]);
    assert.match(host.querySelector("[data-column-id='name:done']")?.textContent ?? "", /Done5/);
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-testid=tasks-board-new]")!.click(); });
    await settle();
    assert.ok(document.querySelector("[data-testid=tasks-new-task-project]"), "several projects: New task asks which");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
