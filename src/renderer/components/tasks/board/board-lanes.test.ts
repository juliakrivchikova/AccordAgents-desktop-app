import assert from "node:assert/strict";
import test from "node:test";

import { defaultTaskBoard, type TaskBoard, type TaskLive, type TaskSummary } from "../../../../shared/tasks";
import { boardLanes, boardMove, withMoves } from "./board-lanes";
import { joinProjectLists } from "./board-projects";
import { DEFAULT_VIEW, keptView, type BoardOrder, type BoardView } from "./board-view";
import { cardBeside, type CardStep } from "./card-motion";

/** What the board decides without drawing it: the order of a column's cards,
 *  where a dropped card may go, and the view as kept. */

const board = defaultTaskBoard("/work/app");

function task(id: string, patch: Partial<TaskSummary> = {}): TaskSummary {
  const at = "2026-12-20T09:00:00.000Z";
  return {
    id, project: "/work/app", title: id, column: "in-progress", fields: {}, links: [], version: 1, createdAt: at, updatedAt: at, createdBy: "User", updatedBy: "User",
    columnAt: at, columnSeq: 1, movedBy: "User", labels: { column: "In progress", columnKind: "working" }, assignee: { participantId: "p", handle: "nora" }, ...patch
  };
}

const live = (state: TaskLive["state"]): { live: TaskLive } => ({ live: { state, since: "2026-12-20T09:00:00.000Z" } });
const updated = (hour: number): { updatedAt: string } => ({ updatedAt: `2026-12-20T${hour}:00:00.000Z` });

const byName = (own: TaskBoard, name: string) => own.columns.find((column) => column.name === name)!;
const moved = (to: TaskBoard["columns"][number]): Partial<TaskSummary> => ({ column: to.id, labels: { column: to.name, columnKind: to.kind } });

const column = [
  task("none", { ...updated(15) }),
  task("trivial-waits", { priority: "trivial", ...updated(10), ...live("waiting") }),
  task("major-idle", { priority: "major", ...updated(14) }),
  task("major-runs", { priority: "major", ...updated(11), ...live("running") }),
  task("major-waits", { priority: "major", ...updated(12), ...live("waiting") }),
  task("blocker", { priority: "blocker", ...updated(13) })
];

function shown(view: BoardView, on: TaskBoard = board): string[] {
  const joined = joinProjectLists([{ project: on.project, value: { board: on, tasks: column, doneTotals: {} } }]);
  const lanes = boardLanes({ joined, tasks: joined.tasks, columns: on.columns, summaries: new Map(), view, doneLimit: 9, now: Date.now() });
  return lanes.find((lane) => lane.column.id === "in-progress")!.cards.map((card) => card.task.id);
}

test("a column's cards go by priority unless another order is chosen", () => {
  const orders: Record<BoardOrder, string[]> = {
    // Of one priority, what waits for the User, then what is at work.
    priority: ["blocker", "major-waits", "major-runs", "major-idle", "trivial-waits", "none"],
    activity: ["major-waits", "trivial-waits", "major-runs", "none", "major-idle", "blocker"],
    updated: ["none", "major-idle", "blocker", "major-waits", "major-runs", "trivial-waits"]
  };
  for (const [order, expected] of Object.entries(orders)) assert.deepEqual(shown({ ...DEFAULT_VIEW, order: order as BoardOrder }), expected, order);
  assert.deepEqual(shown(DEFAULT_VIEW), orders.priority, "by default");
  assert.deepEqual(shown(DEFAULT_VIEW, { ...board, priorities: [...board.priorities].reverse() }),
    ["trivial-waits", "major-waits", "major-runs", "major-idle", "blocker", "none"], "as the board lists its priorities, a task without one last");
});

test("a dropped card goes to its own project's column, or is refused with why", () => {
  const site: TaskBoard = { ...defaultTaskBoard("/work/site"), columns: [{ id: "todo", name: "Backlog", kind: "backlog" }, { id: "closed", name: "Done", kind: "done" }] };
  const joined = joinProjectLists([board, site].map((own) => ({ project: own.project, value: { board: own, tasks: [], doneTotals: {} } })));
  const open = { checklistProgress: { done: 1, total: 3 } };
  const cases: Array<[why: string, task: TaskSummary, to: string, expected: { target?: string; refusal?: string }]> = [
    ["the server is asked for the project's own column", task("a", { project: "/work/site" }), "name:done", { target: "closed" }],
    ["open items hold it out of a done column", task("b", open), "name:done", { target: "done", refusal: "Cannot move to Done: 2 checklist items are open" }],
    ["and of no other", task("c", open), "name:blocked", { target: "blocked" }],
    ["every item ticked", task("d", { checklistProgress: { done: 3, total: 3 } }), "name:done", { target: "done" }],
    ["a column only another project has", task("e", { project: "/work/site" }), "name:blocked", { refusal: "site has no Blocked column" }]
  ];
  for (const [why, dropped, to, expected] of cases) {
    const { target, refusal } = boardMove(joined, dropped, to);
    assert.deepEqual({ ...(target ? { target: target.id } : {}), ...(refusal ? { refusal } : {}) }, expected, why);
  }
});

test("a column joined by name lists its open tasks in the order chosen, then its closed ones, the newest first and only so many", () => {
  // Closed in one project, open in the other.
  const site: TaskBoard = { ...defaultTaskBoard("/work/site"), columns: defaultTaskBoard("/work/site").columns.map((own) => own.name === "Done" ? { ...own, name: "Shipped" } : own.kind === "blocked" ? { ...own, name: "Done" } : own) };
  const [closed, open] = [moved(byName(board, "Done")), moved(byName(site, "Done"))];
  const joined = joinProjectLists([
    { project: board.project, value: { board, tasks: ["10", "12", "11"].map((at) => task(`closed-${at}`, { ...closed, priority: "blocker", columnAt: `2026-12-20T${at}:00:00.000Z` })), doneTotals: { done: 7 } } },
    { project: site.project, value: { board: site, tasks: [task("open-minor", { ...open, project: "/work/site", priority: "minor" }), task("open-major", { ...open, project: "/work/site", priority: "major" })], doneTotals: {} } }
  ]);
  const lane = boardLanes({ joined, tasks: joined.tasks, columns: joined.board.columns, summaries: new Map(), view: DEFAULT_VIEW, doneLimit: 2, now: Date.now() })
    .find((shownLane) => shownLane.column.name === "Done")!;
  assert.deepEqual(lane.cards.map((card) => card.task.id), ["open-major", "open-minor", "closed-12", "closed-11"]);
  assert.equal(lane.count, 9, "every closed one is counted");
});

test("a dropped card stays where it was dropped, and is counted there, until the list has that very move", () => {
  const at = (from: string, to: string, version: number, answered?: number): [column: string, closed: number] => {
    const target = byName(board, to);
    const joined = joinProjectLists([{ project: board.project, value: { board, tasks: [task("a", { ...moved(byName(board, from)), version })], doneTotals: { done: 5 } } }]);
    const next = withMoves(joined, new Map([["a", { column: target.id, target, at: "2026-12-24T12:00:00.000Z", ...(answered === undefined ? {} : { version: answered }) }]]));
    return [next.tasks[0]!.labels.column, next.doneTotals.done!];
  };
  // Dropped twice in a row: the list read between the two has the first move only.
  assert.deepEqual([[1], [2], [2, 3], [3, 3], [4, 3]].map(([version, answered]) => at("In progress", "Blocked", version!, answered)[0]),
    ["Blocked", "Blocked", "Blocked", "In progress", "In progress"]);
  assert.deepEqual([at("In progress", "Done", 1), at("Done", "Blocked", 1), at("In progress", "Done", 2, 2)], [["Done", 6], ["Blocked", 4], ["In progress", 5]]);
});

test("the arrow keys go along a column, and across to the next one that has cards", () => {
  const joined = joinProjectLists([{ project: board.project, value: { board, tasks: [
    ...["a1", "a2", "a3"].map((id) => task(id, moved(byName(board, "Backlog")))), task("b1", moved(byName(board, "Blocked")))
  ], doneTotals: {} } }]);
  const lanes = boardLanes({ joined, tasks: joined.tasks, columns: board.columns, summaries: new Map(), view: DEFAULT_VIEW, doneLimit: 9, now: Date.now() });
  const [first, second, third] = lanes[0]!.cards.map((card) => card.task.id);
  const cases: Array<[from: string | undefined, step: CardStep, to: string | undefined]> = [
    [undefined, "ArrowDown", first], ["gone", "ArrowUp", first], [first, "ArrowDown", second], [first, "ArrowUp", first], [third, "ArrowDown", third],
    [third, "ArrowRight", "b1"], ["b1", "ArrowLeft", first], ["b1", "ArrowRight", undefined], [second, "ArrowLeft", undefined]
  ];
  for (const [from, step, to] of cases) assert.equal(cardBeside(lanes, from, step), to, `${from} ${step}`);
});

test("a view kept by an older app, or damaged, reads as a view", () => {
  const cases: Array<[stored: unknown, expected: BoardView]> = [
    [null, DEFAULT_VIEW],
    ["junk", DEFAULT_VIEW],
    [{ compact: true, show: { type: false } }, { ...DEFAULT_VIEW, compact: true, show: { ...DEFAULT_VIEW.show, type: false } }],
    [{ order: "toString", compact: "yes", showEmpty: null, show: { chat: false, plan: "no", gone: true }, hiddenFields: ["size", 3] },
      { ...DEFAULT_VIEW, show: { ...DEFAULT_VIEW.show, chat: false }, hiddenFields: ["size"] }],
    [{ order: "updated", showEmpty: false, show: [], hiddenFields: "size" }, { ...DEFAULT_VIEW, order: "updated", showEmpty: false }]
  ];
  for (const [stored, expected] of cases) assert.deepEqual(keptView(stored), expected, JSON.stringify(stored));
  // Kept before a chat's name was on the cards at first: its "chat: false" was nobody's choice.
  assert.deepEqual(keptView({ compact: true, show: { type: false, chat: false } }, true),
    { ...DEFAULT_VIEW, compact: true, show: { ...DEFAULT_VIEW.show, type: false, chat: true } });
});
