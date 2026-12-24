import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { TaskChecklistItem } from "../../../shared/taskChecklist";
import { defaultTaskBoard, type TaskRecord, type TaskSummary } from "../../../shared/tasks";
import { BoardColumns } from "./board/board-columns";
import { boardLanes } from "./board/board-lanes";
import { joinProjectLists } from "./board/board-projects";
import { DEFAULT_VIEW } from "./board/board-view";
import { useTaskRecord, type TaskChange, type TaskRecordState } from "./use-tasks";
import { TaskView } from "./task-view";

/**
 * A task's checklist in the task view and on its card (mockup v7, 10 and 11;
 * the User, 2026-12-03): she ticks, rewords, removes and adds items, and Done
 * cannot be picked while one is open.
 */

const board = defaultTaskBoard("/repo");
const since = "2026-12-03T10:00:00.000Z";
const items: TaskChecklistItem[] = [
  { id: "c1", text: "Review and e2e QA", done: true },
  { id: "c2", text: "Move the Jira ticket to Done", done: false },
  { id: "c3", text: "Remove the worktree", done: false }
];

function task(patch: Partial<TaskRecord> = {}): TaskRecord {
  const checklist = patch.checklist ?? items;
  return {
    id: "task-1", project: "/repo", title: "Board filters", column: "in-progress", fields: {}, conversationId: "chat-1", links: [], version: 4,
    createdAt: since, updatedAt: since, createdBy: "@filters", updatedBy: "@filters", columnAt: since, columnSeq: 1, movedBy: "@filters",
    labels: { column: "In progress", columnKind: "working", type: "Feature" }, assignee: { participantId: "p-1", handle: "filters" },
    progress: { done: 1, total: 4 }, notes: "", history: [], checklist,
    ...(checklist.length ? { checklistProgress: { done: checklist.filter((item) => item.done).length, total: checklist.length } } : {}),
    ...patch
  };
}

/** A view whose changes wait until the test answers them. */
async function mounted(record: TaskRecord) {
  const sent: TaskChange[] = [];
  const answers: Array<(refused?: string) => void> = [];
  const update = (change: TaskChange): Promise<string | undefined> => {
    sent.push(change);
    return new Promise((resolve) => answers.push(resolve));
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: TaskRecord) => act(async () => {
    root.render(<TooltipProvider><TaskView task={next} board={board} update={update} rewrite={async () => undefined} reload={() => undefined} /></TooltipProvider>);
  });
  await render(record);
  const answer = (refused?: string) => act(async () => {
    answers.shift()?.(refused);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    host, sent, answer, render,
    rows: () => [...host.querySelectorAll<HTMLElement>("[data-testid=task-checklist-item]")],
    count: () => host.querySelector("[data-testid=task-checklist] .task-section-count")?.textContent,
    done: async () => { await act(async () => root.unmount()); host.remove(); }
  };
}

const press = (element: Element | null | undefined) => act(async () => {
  assert.ok(element, "the element is there");
  (element as HTMLElement).click();
});

async function type(input: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const key = (element: Element, name: string) => act(async () => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
});

test("a tick shows at once and is sent by the item's id; a refused one goes back", async () => {
  const view = await mounted(task());
  try {
    assert.equal(view.count(), "1/3");
    assert.equal(view.host.querySelector("[data-testid=task-assignee]")?.nextElementSibling?.getAttribute("data-testid"), "task-checklist", "under its assignee");
    await press(view.rows()[1].querySelector("input[type=checkbox]"));
    assert.deepEqual(view.sent, [{ checklist: { check: ["c2"] } }]);
    assert.equal(view.rows()[1].dataset.done, "true", "ticked before the server answers");
    assert.equal(view.count(), "2/3");
    await view.answer("The checklist has no item “Move the Jira ticket to Done”.");
    assert.equal(view.rows()[1].dataset.done, "false", "refused: unticked again");
    await press(view.rows()[0].querySelector("input[type=checkbox]"));
    assert.deepEqual(view.sent.at(-1), { checklist: { uncheck: ["c1"] } });
  } finally {
    await view.done();
  }
});

test("an item is reworded with Enter (the blur after it sends nothing more) or left with Escape, and removed from its button", async () => {
  const view = await mounted(task());
  try {
    await press(view.rows()[2].querySelector("[aria-label='Rename item']"));
    const input = view.rows()[2].querySelector<HTMLInputElement>("input[aria-label=Item]")!;
    await type(input, "Remove the worktree and its branch");
    await key(input, "Enter");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    assert.deepEqual(view.sent, [{ checklist: { rename: [{ item: "c3", text: "Remove the worktree and its branch" }] } }]);
    assert.equal(view.rows()[2].textContent, "Remove the worktree and its branch", "the new text at once");
    await view.answer();
    await press(view.rows()[1].querySelector("[aria-label='Rename item']"));
    const other = view.rows()[1].querySelector<HTMLInputElement>("input[aria-label=Item]")!;
    await type(other, "Something else");
    await key(other, "Escape");
    assert.equal(view.sent.length, 1, "Escape sends nothing");
    await press(view.rows()[0].querySelector("[aria-label='Remove item']"));
    assert.deepEqual(view.sent.at(-1), { checklist: { remove: ["c1"] } });
    assert.equal(view.rows().length, 2, "gone at once");
  } finally {
    await view.done();
  }
});

test("Add item: Enter adds it and leaves the line open for the next, a text the list has is not sent, Escape closes it", async () => {
  const view = await mounted(task({ checklist: [] }));
  try {
    assert.equal(view.count(), undefined, "no items: no count");
    await press(view.host.querySelector("[data-testid=task-checklist-add]"));
    const input = view.host.querySelector<HTMLInputElement>("input[aria-label='New item']")!;
    await type(input, "  Stop the   local services ");
    await key(input, "Enter");
    assert.deepEqual(view.sent, [{ checklist: { add: ["Stop the local services"] } }]);
    await view.answer();
    await view.render(task({ checklist: [{ id: "c9", text: "Stop the local services", done: false }] }));
    const again = view.host.querySelector<HTMLInputElement>("input[aria-label='New item']")!;
    assert.equal(again.value, "", "open and empty for the next one");
    await type(again, "stop the local services");
    await key(again, "Enter");
    assert.equal(view.sent.length, 1, "on the list already: not sent");
    assert.match(view.host.querySelector("[data-testid=task-checklist] [role=alert]")?.textContent ?? "", /already/);
    await key(again, "Escape");
    assert.equal(view.host.querySelector("input[aria-label='New item']"), null);
    // A text the server refuses is not sent again when the line is left (review 2026-12-03).
    await press(view.host.querySelector("[data-testid=task-checklist-add]"));
    const refusedLine = view.host.querySelector<HTMLInputElement>("input[aria-label='New item']")!;
    await type(refusedLine, "One too many");
    await key(refusedLine, "Enter");
    await view.answer("A task's checklist keeps at most 50 items.");
    assert.equal(view.sent.length, 2);
    await act(async () => {
      refusedLine.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    assert.equal(view.sent.length, 2, "left after a refusal: not sent again");
    assert.equal(view.host.querySelector("input[aria-label='New item']"), null, "and the line closes");
  } finally {
    await view.done();
  }
});

test("quick presses on one item show the last of them until all are answered; a full list closes the line being written", async () => {
  const view = await mounted(task());
  try {
    const box = () => view.rows()[1].querySelector("input[type=checkbox]");
    await press(box());
    await press(box());
    await press(box());
    assert.deepEqual(view.sent.map((change) => change.checklist), [{ check: ["c2"] }, { uncheck: ["c2"] }, { check: ["c2"] }]);
    await view.answer();
    assert.equal(view.rows()[1].dataset.done, "true", "the first answer does not undo the presses after it");
    await view.answer();
    await view.answer();
    // Rewording into a text the list has, then leaving: closed, nothing sent.
    await press(view.rows()[2].querySelector("[aria-label='Rename item']"));
    const input = view.rows()[2].querySelector<HTMLInputElement>("input[aria-label=Item]")!;
    await type(input, "review AND e2e qa");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    assert.equal(view.rows()[2].querySelector("input[aria-label=Item]"), null, "closed");
    assert.equal(view.rows()[2].textContent, "Remove the worktree");
    assert.equal(view.sent.length, 3);
    // Filled up by someone else while she writes one: the line closes and stays closed.
    const many = (count: number) => Array.from({ length: count }, (_, at) => ({ id: `m${at}`, text: `Item ${at}`, done: false }));
    await view.render(task({ checklist: many(49) }));
    await press(view.host.querySelector("[data-testid=task-checklist-add]"));
    assert.ok(view.host.querySelector("input[aria-label='New item']"));
    await view.render(task({ checklist: many(50) }));
    assert.equal(view.host.querySelector("input[aria-label='New item']"), null);
    assert.equal(view.host.querySelector("[data-testid=task-checklist-add]"), null, "full: nothing to add");
    await view.render(task({ checklist: many(49) }));
    assert.equal(view.host.querySelector("input[aria-label='New item']"), null, "does not open again by itself");
    assert.ok(view.host.querySelector("[data-testid=task-checklist-add]"));
  } finally {
    await view.done();
  }
});

test("answers to quick changes come in any order: a task older than the one shown is not shown over it", async () => {
  const bridge = window as unknown as { consensus: unknown };
  const before = bridge.consensus;
  const answers: Array<(value: unknown) => void> = [];
  bridge.consensus = {
    tasksRequest: (request: { action: string }) => request.action === "read"
      ? Promise.resolve({ ok: true, value: task({ version: 4 }) })
      : new Promise((resolve) => answers.push(resolve))
  };
  let state: TaskRecordState | undefined;
  const Probe = (): null => {
    state = useTaskRecord("task-1");
    return null;
  };
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Probe />));
    assert.equal(state?.value?.version, 4);
    const first = state!.update({ checklist: { check: ["c2"] } });
    const second = state!.update({ checklist: { check: ["c3"] } });
    await act(async () => {
      answers[1]({ ok: true, value: task({ version: 6 }) });
      await second;
    });
    await act(async () => {
      answers[0]({ ok: true, value: task({ version: 5 }) });
      await first;
    });
    assert.equal(state?.value?.version, 6);
  } finally {
    await act(async () => root.unmount());
    bridge.consensus = before;
  }
});

test("Done in the column list cannot be picked while items are open and says how many; once all are ticked it can", async () => {
  const doneOption = async (record: TaskRecord) => {
    const view = await mounted(record);
    const trigger = view.host.querySelector<HTMLElement>("[data-testid=task-column]")!;
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((item) => item.textContent?.startsWith("Done"));
    const found = { disabled: option?.getAttribute("aria-disabled") === "true", text: option?.textContent };
    await key(document.activeElement ?? document.body, "Escape");
    await view.done();
    return found;
  };
  assert.deepEqual(await doneOption(task()), { disabled: true, text: "Done2 checklist items are open" });
  assert.deepEqual(await doneOption(task({ checklist: items.map((item) => ({ ...item, done: true })) })), { disabled: false, text: "Done" });
  // A server from before checklists: no checklist, nothing held.
  const old = task();
  delete old.checklist;
  delete old.checklistProgress;
  assert.deepEqual(await doneOption(old), { disabled: false, text: "Done" });
});

test("a task not started yet has its checklist under its assignee too, below its Start", async () => {
  const view = await mounted(task({ column: "backlog", labels: { column: "Backlog", columnKind: "backlog", type: "Feature" }, assignee: undefined }));
  try {
    assert.equal(view.host.querySelector("[data-testid=task-assignee]")?.nextElementSibling?.getAttribute("data-testid"), "task-checklist");
  } finally {
    await view.done();
  }
});

test("a server from before checklists shows no checklist; the board's card shows the count after the plan's", async () => {
  const old = task();
  delete old.checklist;
  const view = await mounted(old);
  try {
    assert.equal(view.host.querySelector("[data-testid=task-checklist]"), null);
  } finally {
    await view.done();
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  /** What the task's card counts, in the card's order. */
  const counts = async (tasks: TaskSummary[]) => {
    const joined = joinProjectLists([{ project: board.project, value: { board, tasks, doneTotals: {} } }]);
    const lanes = boardLanes({ joined, tasks, columns: board.columns, summaries: new Map(), view: DEFAULT_VIEW, doneLimit: 9, now: Date.now() });
    await act(async () => root.render(<BoardColumns lanes={lanes} view={DEFAULT_VIEW} onOpenTask={() => undefined} onShowMore={() => undefined}
      moveTo={() => ({})} onMove={() => undefined} />));
    return [...host.querySelectorAll("[data-testid=tasks-board-card] [aria-label]")].map((mark) => [mark.getAttribute("aria-label"), mark.textContent]);
  };
  const checklist = ["Checklist: 1 of 3 items done", "1/3"];
  try {
    assert.deepEqual(await counts([task()]), [["Plan: 1 of 4 steps done", "1/4"], checklist]);
    assert.ok(host.querySelector("[data-testid=tasks-board-card-checklist]"));
    // Split among members: how many in place of the plan's count, then the checklist's (mockup v7, 13).
    const parts = [{ participantId: "p-1", handle: "taylor", column: "in-progress" }, { participantId: "p-2", handle: "drew", column: "backlog" }];
    assert.deepEqual(await counts([task({ members: parts })]), [["2 members: @taylor, @drew", "2"], checklist]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("an item's link shows its text and opens in the browser without ticking the item; its box is named by what it shows", async () => {
  const opened: string[] = [];
  const page = window as unknown as { consensus?: unknown };
  const bridge = page.consensus;
  page.consensus = { openExternal: async (url: string) => { opened.push(url); } };
  const view = await mounted(task({ checklist: [{ id: "c1", text: "Review [Cobra #42](https://github.com/example/cobra/pull/42) — Artur", done: false }] }));
  try {
    const link = view.rows()[0].querySelector<HTMLAnchorElement>("a[href]");
    assert.equal(link?.textContent, "Cobra #42");
    assert.equal(view.rows()[0].querySelector("input[type=checkbox]")?.getAttribute("aria-label"), "Review Cobra #42 — Artur");
    await press(link);
    assert.deepEqual(opened, ["https://github.com/example/cobra/pull/42"]);
    assert.deepEqual(view.sent, [], "the item is not ticked");
  } finally {
    page.consensus = bridge;
    await view.done();
  }
});

test("an item that would show more than it may is not sent: its line stays open with why, left or not, and keeps what she wrote", async () => {
  const view = await mounted(task());
  try {
    await press(view.rows()[2].querySelector("[aria-label='Rename item']"));
    const input = view.rows()[2].querySelector<HTMLInputElement>("input[aria-label=Item]")!;
    await type(input, "x".repeat(201));
    await key(input, "Enter");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    assert.deepEqual(view.sent, []);
    assert.equal(view.rows()[2].querySelector<HTMLInputElement>("input[aria-label=Item]")?.value.length, 201);
    assert.match(view.rows()[2].querySelector("[role=alert]")?.textContent ?? "", /shows at most 200 characters/);
  } finally {
    await view.done();
  }
});

test("an item moves with the arrow keys on its handle: at once, by the item it lands next to, the focus stays on it, and a refused move goes back", async () => {
  const view = await mounted(task());
  try {
    const handle = () => view.rows()[0].querySelector<HTMLElement>("[aria-label='Move item']")!;
    await act(async () => handle().focus());
    await key(handle(), "ArrowDown");
    assert.deepEqual(view.sent, [{ checklist: { move: [{ item: "c1", before: "c3" }] } }]);
    assert.deepEqual(view.rows().map((row) => row.dataset.itemId), ["c2", "c1", "c3"], "moved before the server answers");
    assert.equal(document.activeElement, view.rows()[1].querySelector("[aria-label='Move item']"), "the focus follows the item");
    await view.answer("The checklist has no item “Remove the worktree”.");
    assert.deepEqual(view.rows().map((row) => row.dataset.itemId), ["c1", "c2", "c3"], "refused: back in its place");
    // The top item goes no higher; the bottom one no lower.
    await key(handle(), "ArrowUp");
    assert.equal(view.sent.length, 1);
    await key(view.rows()[2].querySelector("[aria-label='Move item']")!, "ArrowDown");
    assert.equal(view.sent.length, 1);
  } finally {
    await view.done();
  }
});

test("two quick moves both show until both are answered", async () => {
  const view = await mounted(task());
  try {
    await key(view.rows()[0].querySelector("[aria-label='Move item']")!, "ArrowDown");
    await key(view.rows()[1].querySelector("[aria-label='Move item']")!, "ArrowDown");
    assert.deepEqual(view.rows().map((row) => row.dataset.itemId), ["c2", "c3", "c1"]);
    assert.equal(view.sent.length, 2);
    await view.answer();
    assert.deepEqual(view.rows().map((row) => row.dataset.itemId), ["c2", "c3", "c1"], "the first answer does not undo the second");
    await view.answer();
  } finally {
    await view.done();
  }
});
