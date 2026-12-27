import assert from "node:assert/strict";
import test from "node:test";

import { TASK_WAITS_NOTE, memberLiveKey, partAtWork, taskAtWork, teamTaskLive, waitingOnTask } from "./taskLive";
import { chatTaskGroups, taskAge, taskDayLabel, taskFieldChipText, taskLinkPlace, taskMemberStatus, taskMembersLabel, taskStatus } from "./taskView";
import { TASK_APP_ACTOR, appMoveColumn, boardColumn, defaultTaskBoard, lostColumnKind, migratedColumns, workColumn, type TaskLive, type TaskSummary } from "./tasks";

const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * 3_600_000).toISOString();

function task(patch: Partial<TaskSummary> = {}): Pick<TaskSummary, "labels" | "assignee" | "columnAt" | "progress"> & Partial<Pick<TaskSummary, "column" | "columnNote">> {
  return { labels: { column: "In progress", columnKind: "working" }, assignee: { participantId: "p", handle: "nora" }, columnAt: at(30), ...patch };
}

test("a task's status: purple only while its agent's turn works, yellow while it waits for her, neutral for background work alone, grey otherwise; never \"Not running\"", () => {
  const live = (state: TaskLive["state"], extra: Partial<TaskLive> = {}): TaskLive => ({ state, since: at(2), ...extra });
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log" }), NOW, "panel"), { tone: "run", label: "In progress", state: "Running", detail: "Reading the log" });
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log" }), NOW, "board"), { tone: "run", label: "Running", detail: "Reading the log" });
  // A turn and its CLI's background tasks beside it (Claude Code's words).
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log", backgroundTasks: 2 }), NOW, "board"),
    { tone: "run", label: "Running", detail: "Reading the log · 2 background tasks" });
  assert.deepEqual(taskStatus(task(), live("running", { backgroundTasks: 1 }), NOW, "panel"), { tone: "run", label: "In progress", state: "Running", detail: "1 background task" });
  // Background tasks alone (the User, 2026-12-02): their own state, not Running.
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background", { backgroundTasks: 2 }), NOW, "board"), { tone: "background", label: "Background", detail: "2 tasks" });
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background", { backgroundTasks: 1 }), NOW, "panel"), { tone: "background", label: "In progress", state: "1 background task" });
  // In any column its work belongs to: the project's own "Auto review" with
  // a watcher in the background, or Paused (@main, 2026-12-02).
  assert.deepEqual(taskStatus(task({ column: "auto-review", labels: { column: "Auto review", columnKind: "other" } }), live("background", { backgroundTasks: 1 }), NOW, "board"),
    { tone: "background", label: "Background", detail: "1 task" });
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "Paused", columnKind: "paused" } }), live("background", { backgroundTasks: 1 }), NOW, "board"),
    { tone: "background", label: "Background", detail: "1 task" });
  assert.deepEqual(taskStatus(task(), live("waiting"), NOW, "panel"), { tone: "wait", label: "In progress", state: "Waits for answer", detail: "2h" });
  // Its background work stopped without finishing: amber, since when; not Paused.
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background-stopped", { backgroundLabels: ["npm run soak"] }), NOW, "board"),
    { tone: "stopped", label: "Background stopped", detail: "2h" });
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background-stopped"), NOW, "panel"), { tone: "stopped", label: "In progress", state: "Background stopped", detail: "2h" });
  assert.deepEqual(taskStatus(task({ column: "auto-review", labels: { column: "Auto review", columnKind: "other" } }), live("background-stopped"), NOW, "board"),
    { tone: "stopped", label: "Background stopped", detail: "2h" });
  // Its turn ended waiting on members it asked: whom (it moves the task to Blocked).
  const blocked = { column: "Blocked", columnKind: "blocked" as const };
  assert.deepEqual(taskStatus(task({ labels: blocked }), live("idle", { waitsFor: ["drew", "main"] }), NOW, "board"), { tone: "quiet", label: "Waits for @drew, @main" });
  assert.deepEqual(taskStatus(task({ labels: blocked }), live("idle", { waitsFor: ["drew"] }), NOW, "panel"), { tone: "quiet", label: "Blocked", state: "Waits for @drew" });
  // The reason its member gave for Blocked (taskReasons), under a state with no detail of its own.
  assert.deepEqual(taskStatus(task({ labels: blocked, columnNote: "Needs the AWS key" }), live("idle", { waitsFor: ["main"] }), NOW, "panel"),
    { tone: "quiet", label: "Blocked", state: "Waits for @main", detail: "Needs the AWS key" });
  // The work column with nobody at it: no amber "Not running" any more; the
  // column is the truth, and its assignee and the main session are reminded.
  const work = { column: "In progress", columnKind: "working" as const, work: true };
  assert.deepEqual(taskStatus(task({ labels: work, progress: { done: 3, total: 5 } }), live("idle"), NOW, "board"), { tone: "quiet", label: "Since yesterday" });
  assert.deepEqual(taskStatus(task({ labels: work }), undefined, NOW, "panel"), { tone: "quiet", label: "In progress", detail: "since yesterday" });
  assert.deepEqual(taskStatus(task({ labels: { column: "Waiting for delivery", columnKind: "other" } }), live("idle"), NOW, "board"), { tone: "quiet", label: "Since yesterday" });
  // Moved by the app, its assignee unable to: why, since when.
  assert.deepEqual(taskStatus(task({ labels: blocked, columnNote: "Usage limit until 3pm", columnAt: at(2) }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Usage limit until 3pm", detail: "2h" });
  assert.deepEqual(taskStatus(task({ labels: blocked, columnNote: "CLI error" }), live("idle"), NOW, "panel"), { tone: "quiet", label: "Blocked", detail: "CLI error" });
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "Paused", columnKind: "paused" }, columnNote: "Stopped by you", columnAt: at(3) }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Stopped by you", detail: "3h" });
  // Its assignee gone with the chat: why, not only that it has none.
  assert.deepEqual(taskStatus(task({ labels: blocked, assignee: undefined, columnNote: "Chat archived", columnAt: at(2) }), undefined, NOW, "board"),
    { tone: "quiet", label: "Chat archived", detail: "2h" });
  // Paused: how long it waits there.
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "Paused", columnKind: "paused" }, progress: { done: 5, total: 9 } }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Paused 1d" });
  assert.deepEqual(taskStatus(task(), live("removed"), NOW, "panel"), { tone: "quiet", label: "In progress", state: "Assignee removed" });
  assert.deepEqual(taskStatus(task(), live("archived"), NOW, "panel"), { tone: "quiet", label: "In progress", state: "Chat archived" });
  assert.deepEqual(taskStatus(task({ labels: { column: "Backlog", columnKind: "backlog" }, assignee: undefined }), undefined, NOW, "board"), { tone: "quiet", label: "Not started" });
  // A task given and not taken up yet waits in the backlog.
  assert.deepEqual(taskStatus(task({ labels: { column: "Backlog", columnKind: "backlog" } }), live("idle"), NOW, "board"), { tone: "quiet", label: "Not started" });
  assert.deepEqual(taskStatus(task({ labels: { column: "Done", columnKind: "done" }, columnAt: at(1) }), live("running"), NOW, "panel"), { tone: "quiet", label: "Done", detail: "Today" });
});

test("ages and days read as the side panel says them", () => {
  assert.equal(taskAge(90_000), "1m");
  assert.equal(taskAge(2 * 3_600_000), "2h");
  assert.equal(taskAge(8.1 * 3_600_000), "8h", "whole hours, as the mockup says them");
  assert.equal(taskAge(6 * 86_400_000 + 5), "6d");
  assert.equal(taskDayLabel(at(1), NOW), "Today");
  assert.equal(taskDayLabel(at(24), NOW), "Yesterday");
  assert.equal(taskDayLabel(new Date(2026, 10, 29, 12).toISOString(), NOW), "Sun");
  assert.equal(taskDayLabel(new Date(2026, 10, 22, 12).toISOString(), NOW), "Nov 22");
  assert.equal(taskDayLabel(new Date(2025, 10, 22, 12).toISOString(), NOW), "Nov 22, 2025");
  assert.equal(taskDayLabel("not a date", NOW), "");
});

test("a chat's tasks: waiting first, then at work, then by the board's columns, newest first; closed newest first", () => {
  const board = defaultTaskBoard("");
  const row = (id: string, column: string, kind: "working" | "other" | "blocked" | "done", updatedAt: string, columnAt = updatedAt) =>
    ({ id, column, updatedAt, columnAt, labels: { column, columnKind: kind } });
  const tones: Record<string, "run" | "wait" | "stopped" | "background" | "quiet"> = { a: "quiet", b: "run", c: "wait", d: "background", e: "quiet", f: "quiet", g: "stopped" };
  const { open, closed } = chatTaskGroups([
    row("a", "waiting-to-deploy", "other", at(1)), row("b", "in-review", "other", at(5)), row("c", "blocked", "blocked", at(9)),
    row("d", "in-progress", "working", at(3)), row("e", "done", "done", at(4), at(4)), row("f", "done", "done", at(8), at(2)),
    row("g", "waiting-to-deploy", "other", at(6))
  ], board, (item) => tones[item.id]);
  // Background work that stopped needs her with the waits; background work
  // alone comes after work going on, before the rest.
  assert.deepEqual(open.map((item) => item.id), ["c", "g", "b", "d", "a"]);
  assert.deepEqual(closed.map((item) => item.id), ["f", "e"]);
});

test("a card's field chip: story points with their unit, other fields as they are (mockup v5, 03)", () => {
  assert.equal(taskFieldChipText({ name: "Story points" }, "8"), "8 pts");
  assert.equal(taskFieldChipText({ name: "Story points" }, "1"), "1 pt");
  assert.equal(taskFieldChipText({ name: " points " }, 13), "13 pts");
  assert.equal(taskFieldChipText({ name: "Story points" }, "?"), "?", "not a number: as it is");
  assert.equal(taskFieldChipText({ name: "Size" }, "L"), "L");
  assert.equal(taskFieldChipText({ name: "Estimate" }, "8"), "8");
});

test("a link says where it points as the mockup does: repository and branch, Jira, a Sentry issue", () => {
  assert.equal(taskLinkPlace("https://github.com/accordagents/AccordAgents/tree/nora/sentry-sqlite-xterm"), "AccordAgents · nora/sentry-sqlite-xterm");
  assert.equal(taskLinkPlace("https://github.com/accordagents/accord-hub/pull/88"), "accord-hub");
  assert.equal(taskLinkPlace("https://github.com/accordagents/AccordAgents/commit/4de04bd6f00d"), "AccordAgents · 4de04bd");
  assert.equal(taskLinkPlace("https://accordagents.atlassian.net/browse/ACC-231"), "Jira");
  assert.equal(taskLinkPlace("https://linear.app/acme/issue/ENG-12/title"), "Linear");
  assert.equal(taskLinkPlace("https://accordagents.sentry.io/issues/ACCORDAGENTS-DESKTOP-D/"), "ACCORDAGENTS-DESKTOP-D");
  assert.equal(taskLinkPlace("https://sentry.io/organizations/acme/issues/4242/"), "4242");
  assert.equal(taskLinkPlace("https://example.com/docs/a"), "example.com/docs/a");
  assert.equal(taskLinkPlace("https://example.com/"), "example.com");
  assert.equal(taskLinkPlace("mailto:qa@example.com"), "qa@example.com");
  assert.equal(taskLinkPlace("not a url"), "not a url");
});

test("a board's column kinds are the contract: a stored board of before them reads In progress as Working, On hold as Paused, every other open column Other; the app moves only by kind", () => {
  const stored = [
    { id: "backlog", name: "Backlog", kind: "backlog" }, { id: "in-progress", name: "In progress", kind: "open" }, { id: "in-review", name: "In review", kind: "open" },
    { id: "blocked", name: "Blocked", kind: "blocked" }, { id: "hold", name: "On hold", kind: "open" }, { id: "auto", name: "Auto review", kind: "open" },
    { id: "done", name: "Done", kind: "done" }, { id: "x", name: "Broken", kind: "nonsense" }
  ];
  assert.deepEqual(migratedColumns(stored).map((column) => `${column.id}: ${column.kind}`),
    ["backlog: backlog", "in-progress: working", "in-review: other", "blocked: blocked", "hold: paused", "auto: other", "done: done"]);
  // The default In progress by id (renamed), then by name, whatever its place; a second is no second Working column.
  assert.deepEqual(migratedColumns([{ id: "a", name: "In progress", kind: "open" }, { id: "in-progress", name: "Doing", kind: "open" }]).map((column) => column.kind), ["other", "working"]);
  assert.deepEqual(migratedColumns([{ id: "r", name: "In review", kind: "open" }, { id: "p", name: "In progress", kind: "open" }]).map((column) => column.kind), ["other", "working"]);
  // Without one, the work column was the first open one, whatever its name;
  // a board with a Working column takes no second.
  assert.deepEqual(migratedColumns([{ id: "backlog", name: "Backlog", kind: "backlog" }, { id: "doing", name: "Doing", kind: "open" },
    { id: "later", name: "On hold", kind: "open" }, { id: "done", name: "Done", kind: "done" }]).map((column) => column.kind), ["backlog", "working", "paused", "done"]);
  assert.deepEqual(migratedColumns([{ id: "w", name: "Work", kind: "working" }, { id: "in-progress", name: "In progress", kind: "open" }]).map((column) => column.kind), ["working", "other"]);
  // Its last Backlog, Working or Done column stays; a board stored without
  // one is taken as it is.
  assert.match(lostColumnKind(["backlog", "working", "done"], ["backlog", "working", "other"]) ?? "", /keeps a Done column/);
  assert.equal(lostColumnKind(["backlog", "working", "other"], ["backlog", "working", "blocked"]), undefined);
  // The default columns renamed: a board that kept the old default names reads the new ones; one renamed by its owner keeps hers.
  assert.deepEqual(migratedColumns([{ id: "on-hold", name: "On hold", kind: "paused" }, { id: "waiting-to-deploy", name: "Waiting to deploy", kind: "other" },
    { id: "hold", name: "On hold", kind: "paused" }]).map((column) => column.name), ["Paused", "Waiting for delivery", "On hold"]);
  const board = defaultTaskBoard("");
  assert.equal(workColumn(board)?.id, "in-progress");
  assert.equal(appMoveColumn(board, "paused")?.id, "on-hold");
  assert.equal(appMoveColumn({ columns: board.columns.filter((column) => column.kind !== "paused") }, "paused"), undefined, "none: the task stays");
});

test("a split task's member says how its part stands: its part's column, then its session's state on it", () => {
  const live = (state: TaskLive["state"], extra: Partial<TaskLive> = {}): TaskLive => ({ state, since: at(1), ...extra });
  const part = (columnKind: TaskSummary["labels"]["columnKind"], columnName: string, progress?: TaskSummary["progress"]) => ({ columnKind, columnName, progress });
  const working = part("working", "In progress", { done: 1, total: 4, current: "Store members" });
  assert.deepEqual(taskMemberStatus(working, live("running", { step: "Writing hubTasks", backgroundTasks: 1 }), NOW), { tone: "run", label: "In progress", state: "Running", detail: "Writing hubTasks · 1 background task" });
  // No step yet: its plan's current one.
  assert.deepEqual(taskMemberStatus(working, live("running"), NOW), { tone: "run", label: "In progress", state: "Running", detail: "Store members" });
  assert.equal(taskMemberStatus(working, live("waiting"), NOW).state, "Waits for answer");
  assert.equal(taskMemberStatus(working, live("waiting"), NOW).tone, "wait");
  assert.deepEqual(taskMemberStatus(working, live("idle", { waitsFor: ["drew"] }), NOW), { tone: "wait", label: "In progress", state: "Waits for @drew" });
  assert.deepEqual(taskMemberStatus(working, live("background", { backgroundTasks: 2 }), NOW), { tone: "background", label: "In progress", state: "2 background tasks" });
  assert.equal(taskMemberStatus(working, live("background-stopped"), NOW).tone, "stopped");
  // Done stays done whatever its session does; out of the chat says so.
  assert.deepEqual(taskMemberStatus(part("done", "Done"), live("running"), NOW), { tone: "quiet", label: "Done" });
  assert.deepEqual(taskMemberStatus(working, live("removed"), NOW), { tone: "quiet", label: "In progress", state: "Removed from the chat" });
  assert.deepEqual(taskMemberStatus(working, live("archived"), NOW), { tone: "quiet", label: "In progress", state: "Chat archived" });
  // Idle: where its part stands.
  assert.deepEqual(taskMemberStatus(part("backlog", "Backlog"), undefined, NOW), { tone: "quiet", label: "Backlog" });
  assert.deepEqual(taskMemberStatus(part("blocked", "Blocked"), live("idle"), NOW), { tone: "wait", label: "Blocked" });
  assert.deepEqual(taskMemberStatus({ ...part("blocked", "Blocked"), columnNote: "Waits for @taylor's schema" }, live("idle"), NOW),
    { tone: "wait", label: "Blocked", detail: "Waits for @taylor's schema" });
  assert.deepEqual(taskMemberStatus(part("other", "In review"), live("idle"), NOW), { tone: "quiet", label: "In review" });
  assert.deepEqual([taskMembersLabel(1), taskMembersLabel(3)], ["1 member", "3 members"]);
});

test("a split task's own live state is its members': her answer first, then work, then waits, then background", () => {
  const live = (state: TaskLive["state"], hoursAgo: number, extra: Partial<TaskLive> = {}): TaskLive => ({ state, since: at(hoursAgo), ...extra });
  assert.equal(teamTaskLive([]), undefined);
  assert.equal(teamTaskLive([undefined, live("removed", 1)]), undefined);
  assert.deepEqual(teamTaskLive([live("running", 2), live("waiting", 1), live("waiting", 3)]), { state: "waiting", since: at(3) });
  assert.deepEqual(teamTaskLive([live("idle", 1), live("running", 2), live("running", 4)]), { state: "running", since: at(4) });
  assert.deepEqual(teamTaskLive([live("idle", 1, { waitsFor: ["main"] }), live("idle", 2, { waitsFor: ["drew", "main"] })]),
    { state: "idle", waitsFor: ["main", "drew"], since: at(1) });
  assert.deepEqual(teamTaskLive([live("background", 2, { backgroundTasks: 1 }), live("background", 3, { backgroundTasks: 2 }), live("idle", 1)]),
    { state: "background", backgroundTasks: 3, since: at(3) });
  assert.deepEqual(teamTaskLive([live("background-stopped", 2), live("idle", 1)]), { state: "background-stopped", since: at(2) });
  assert.deepEqual(teamTaskLive([live("archived", 2), live("archived", 1)]), { state: "archived", since: at(1) });
  assert.deepEqual(teamTaskLive([live("archived", 2), live("idle", 3)]), { state: "idle", since: at(2) });
  assert.notEqual(memberLiveKey("t", "a"), memberLiveKey("t", "b"));
  assert.notEqual(memberLiveKey("t", "a"), "t");
});

test("a task in Blocked is at work only while the app holds it there for an answer, not when a member gave the same words as its reason", () => {
  const blocked = { labels: { column: "Blocked", columnKind: "blocked" as const }, columnNote: TASK_WAITS_NOTE };
  assert.equal(taskAtWork({ ...blocked, movedBy: TASK_APP_ACTOR }), true);
  assert.equal(taskAtWork({ ...blocked, movedBy: "@taylor" }), false);
  assert.equal(taskAtWork({ labels: { column: "In progress", columnKind: "working" }, movedBy: "@taylor" }), true);
});

test("a default column renamed answers to its old name as well; a name the board never had answers to nothing", () => {
  const columns = defaultTaskBoard("/p").columns;
  assert.deepEqual([boardColumn(columns, "On hold")?.name, boardColumn(columns, "waiting to deploy")?.name, boardColumn(columns, "paused")?.id],
    ["Paused", "Waiting for delivery", "on-hold"]);
  assert.equal(boardColumn(columns, "Shipped"), undefined);
});

test("a card of no task holds up only the task its member has at work; a part is at work while the app holds it for an answer, not when its member blocked it", () => {
  const work = { working: new Map(), waiting: new Map([["p", [{ at: "2026-12-03T09:00:00.000Z", taskIds: [] }]]]) };
  assert.equal(waitingOnTask(work, "p", "task-1", true), "2026-12-03T09:00:00.000Z");
  assert.equal(waitingOnTask(work, "p", "task-2", false), undefined);
  const named = { working: new Map(), waiting: new Map([["p", [{ at: "2026-12-03T09:00:00.000Z", taskIds: ["task-2"] }]]]) };
  assert.equal(waitingOnTask(named, "p", "task-2", false), "2026-12-03T09:00:00.000Z", "a card of the task, whatever its column");
  assert.equal(partAtWork({ columnKind: "blocked", heldForAnswer: true }), true);
  assert.equal(partAtWork({ columnKind: "blocked" }), false);
  assert.equal(partAtWork({ columnKind: "working" }), true);
});

test("a default column keeps its old name when the board already has a column of the new one", () => {
  const stored = [{ id: "on-hold", name: "On hold", kind: "paused" }, { id: "mine", name: "Paused", kind: "other" }, { id: "waiting-to-deploy", name: "Waiting to deploy", kind: "other" }];
  assert.deepEqual(migratedColumns(stored).map((column) => column.name), ["On hold", "Paused", "Waiting for delivery"]);
});
