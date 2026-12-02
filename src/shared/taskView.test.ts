import assert from "node:assert/strict";
import test from "node:test";

import { chatTaskGroups, taskAge, taskDayLabel, taskFieldChipText, taskLinkPlace, taskStatus } from "./taskView";
import { appMoveColumn, defaultTaskBoard, lostColumnKind, migratedColumns, workColumn, type TaskLive, type TaskSummary } from "./tasks";

const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * 3_600_000).toISOString();

function task(patch: Partial<TaskSummary> = {}): Pick<TaskSummary, "labels" | "assignee" | "columnAt" | "progress"> & Partial<Pick<TaskSummary, "column" | "columnNote">> {
  return { labels: { column: "In progress", columnKind: "working" }, assignee: { participantId: "p", handle: "nora" }, columnAt: at(30), ...patch };
}

test("a task's status: purple only while its agent's turn works, yellow while it waits for her, neutral for background work alone, grey otherwise; never \"Not running\"", () => {
  const live = (state: TaskLive["state"], extra: Partial<TaskLive> = {}): TaskLive => ({ state, since: at(2), ...extra });
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log" }), NOW, "panel"), { tone: "run", label: "In progress", detail: "Reading the log" });
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log" }), NOW, "board"), { tone: "run", label: "Running", detail: "Reading the log" });
  // A turn and its CLI's background tasks beside it (Claude Code's words).
  assert.deepEqual(taskStatus(task(), live("running", { step: "Reading the log", backgroundTasks: 2 }), NOW, "board"),
    { tone: "run", label: "Running", detail: "Reading the log · 2 background tasks" });
  assert.deepEqual(taskStatus(task(), live("running", { backgroundTasks: 1 }), NOW, "panel"), { tone: "run", label: "In progress", detail: "1 background task" });
  // Background tasks alone (the User, 2026-12-02): their own state, not Running.
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background", { backgroundTasks: 2 }), NOW, "board"), { tone: "background", label: "Background", detail: "2 tasks" });
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background", { backgroundTasks: 1 }), NOW, "panel"), { tone: "background", label: "Background", detail: "1 task" });
  // In any column its work belongs to: the project's own "Auto review" with
  // a watcher in the background, or Paused (@main, 2026-12-02).
  assert.deepEqual(taskStatus(task({ column: "auto-review", labels: { column: "Auto review", columnKind: "other" } }), live("background", { backgroundTasks: 1 }), NOW, "board"),
    { tone: "background", label: "Background", detail: "1 task" });
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "On hold", columnKind: "paused" } }), live("background", { backgroundTasks: 1 }), NOW, "board"),
    { tone: "background", label: "Background", detail: "1 task" });
  assert.deepEqual(taskStatus(task(), live("waiting"), NOW, "panel"), { tone: "wait", label: "Waits for your answer", detail: "2h" });
  // Its background work stopped without finishing: amber, since when; not On hold.
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background-stopped", { backgroundLabels: ["npm run soak"] }), NOW, "board"),
    { tone: "stopped", label: "Background stopped", detail: "2h" });
  assert.deepEqual(taskStatus(task({ column: "in-progress" }), live("background-stopped"), NOW, "panel"), { tone: "stopped", label: "Background stopped", detail: "2h" });
  assert.deepEqual(taskStatus(task({ column: "auto-review", labels: { column: "Auto review", columnKind: "other" } }), live("background-stopped"), NOW, "board"),
    { tone: "stopped", label: "Background stopped", detail: "2h" });
  // Its turn ended waiting on members it asked: whom (it moves the task to Blocked).
  const blocked = { column: "Blocked", columnKind: "blocked" as const };
  assert.deepEqual(taskStatus(task({ labels: blocked }), live("idle", { waitsFor: ["drew", "main"] }), NOW, "board"), { tone: "quiet", label: "Waits for @drew, @main" });
  assert.deepEqual(taskStatus(task({ labels: blocked }), live("idle", { waitsFor: ["drew"] }), NOW, "panel"), { tone: "quiet", label: "Blocked", detail: "Waits for @drew" });
  // The work column with nobody at it: no amber "Not running" any more; the
  // column is the truth, and its assignee and the main session are reminded.
  const work = { column: "In progress", columnKind: "working" as const, work: true };
  assert.deepEqual(taskStatus(task({ labels: work, progress: { done: 3, total: 5 } }), live("idle"), NOW, "board"), { tone: "quiet", label: "Since yesterday" });
  assert.deepEqual(taskStatus(task({ labels: work }), undefined, NOW, "panel"), { tone: "quiet", label: "In progress", detail: "since yesterday" });
  assert.deepEqual(taskStatus(task({ labels: { column: "Waiting to deploy", columnKind: "other" } }), live("idle"), NOW, "board"), { tone: "quiet", label: "Since yesterday" });
  // Moved by the app, its assignee unable to: why, since when.
  assert.deepEqual(taskStatus(task({ labels: blocked, columnNote: "Usage limit until 3pm", columnAt: at(2) }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Usage limit until 3pm", detail: "2h" });
  assert.deepEqual(taskStatus(task({ labels: blocked, columnNote: "CLI error" }), live("idle"), NOW, "panel"), { tone: "quiet", label: "Blocked", detail: "CLI error" });
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "On hold", columnKind: "paused" }, columnNote: "Stopped by you", columnAt: at(3) }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Stopped by you", detail: "3h" });
  // On hold: how long it waits there.
  assert.deepEqual(taskStatus(task({ column: "on-hold", labels: { column: "On hold", columnKind: "paused" }, progress: { done: 5, total: 9 } }), live("idle"), NOW, "board"),
    { tone: "quiet", label: "Paused 1d" });
  assert.deepEqual(taskStatus(task(), live("removed"), NOW, "panel"), { tone: "quiet", label: "Assignee removed" });
  assert.deepEqual(taskStatus(task(), live("archived"), NOW, "panel"), { tone: "quiet", label: "Chat archived" });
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
  const board = defaultTaskBoard("");
  assert.equal(workColumn(board)?.id, "in-progress");
  assert.equal(appMoveColumn(board, "paused")?.id, "on-hold");
  assert.equal(appMoveColumn({ columns: board.columns.filter((column) => column.kind !== "paused") }, "paused"), undefined, "none: the task stays");
});
