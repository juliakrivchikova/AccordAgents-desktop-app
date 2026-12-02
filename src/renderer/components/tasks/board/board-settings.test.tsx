import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { BoardSettingsDialog } from "./board-settings";
import { removedTypes, sentReplacements } from "./board-settings-types";
import { NewTaskDialog } from "./new-task-dialog";
import { TasksBoardApp } from "./tasks-board-app";

const noop = (): void => undefined;
// The kit's tabs and switches animate with it.
globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback): number => setTimeout(() => callback(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame ??= (handle: number): void => clearTimeout(handle);
const board = { ...defaultTaskBoard("/work/app"), fields: [{ id: "size", name: "Size", kind: "list" as const, values: ["S", "M"], onCards: true }] };

async function mounted(node: JSX.Element): Promise<{ host: HTMLDivElement; root: Root; done: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<TooltipProvider>{node}</TooltipProvider>);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return { host, root, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

function typeInto(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function asked(): { requests: HubTasksRequest[] } {
  const requests: HubTasksRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      requests.push(request);
      return { ok: true, value: { ...board, id: "t-1", title: "x", labels: {} } };
    }
  };
  return { requests };
}

test("board settings: the fields as a table with Priority built in; New field adds one, saved with the rest", async () => {
  const { requests } = asked();
  const view = await mounted(<BoardSettingsDialog board={board} onClose={noop} onSaved={noop} />);
  try {
    const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-board-settings]")!;
    assert.match(dialog.textContent ?? "", /Board settings · app/);
    const tabs = [...dialog.querySelectorAll<HTMLElement>("[role=tab]")].map((tab) => tab.textContent);
    assert.deepEqual(tabs, ["Columns", "Types", "Fields"], "Priority is a field, not a tab of its own (mockup v5, 07)");
    await act(async () => {
      dialog.querySelectorAll<HTMLElement>("[role=tab]")[2].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const priority = dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-priority-row]")!;
    assert.match(priority.textContent ?? "", /PriorityList · Blocker, Critical, Major, Minor, Trivial.*built in/);
    assert.match(dialog.querySelector("[data-testid=tasks-settings-field-row]")?.textContent ?? "", /SizeList · S, M/);
    const form = dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-new-field]")!;
    await act(async () => {
      typeInto(form.querySelector<HTMLInputElement>("input[aria-label='New field name']")!, "Risk");
      typeInto(form.querySelector<HTMLInputElement>("input[aria-label='New field values']")!, "Low, High");
    });
    await act(async () => { form.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-add-field]")!.click(); });
    assert.equal(dialog.querySelectorAll("[data-testid=tasks-settings-field-row]").length, 2);
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-save]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const saved = requests.find((request) => request.action === "board-update") as Extract<HubTasksRequest, { action: "board-update" }>;
    assert.deepEqual(saved.fields?.map((field) => [field.name, field.kind, field.values, field.onCards]), [["Size", "list", ["S", "M"], true], ["Risk", "list", ["Low", "High"], true]]);
    assert.deepEqual(requests.map((request) => request.action), ["board", "board-update"], "a save that removes no type counts nothing again");
    assert.deepEqual(saved.priorities?.map((entry) => entry.name), ["Blocker", "Critical", "Major", "Minor", "Trivial"]);
  } finally {
    await view.done();
  }
});

/** Opens a kit select and picks the option with this text, as the keyboard does. */
async function choose(trigger: HTMLElement, label: string): Promise<void> {
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((item) => item.textContent?.trim() === label);
  assert.ok(option, `"${label}" is offered`);
  await act(async () => { option.focus(); option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

test("a board keeps its Backlog, Working and Done columns: removing the only Done one is refused, saying why; another column goes", async () => {
  const { requests } = asked();
  const view = await mounted(<BoardSettingsDialog board={board} onClose={noop} onSaved={noop} />);
  try {
    const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-board-settings]")!;
    const rows = () => [...dialog.querySelectorAll<HTMLElement>("[data-testid=tasks-settings-columns] .tasks-settings-row")];
    const names = () => rows().map((row) => row.querySelector<HTMLInputElement>("input[aria-label='Column name']")!.value);
    const remove = async (name: string) => act(async () => {
      rows().find((row) => row.querySelector<HTMLInputElement>("input")!.value === name)!.querySelector<HTMLButtonElement>("button[aria-label=Remove]")!.click();
    });
    await remove("Done");
    assert.equal(dialog.querySelector("[role=alert]")?.textContent, "A board keeps a Done column (finished tasks are there): keep one, or give another column that kind.");
    assert.ok(names().includes("Done"), "it stays");
    await remove("In progress");
    assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /^A board keeps a Working column/);
    await remove("On hold");
    assert.equal(dialog.querySelector("[role=alert]"), null, "a column of another kind goes, and the refusal with it");
    assert.deepEqual(names(), ["Backlog", "In progress", "In review", "Blocked", "Waiting to deploy", "Done"]);
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-save]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const saved = requests.find((request) => request.action === "board-update") as Extract<HubTasksRequest, { action: "board-update" }>;
    assert.deepEqual(saved.columns?.map((column) => column.kind), ["backlog", "working", "other", "blocked", "other", "done"]);
  } finally {
    await view.done();
  }
});

test("removing a type tasks have asks which type they move to, as Jira does; one with no tasks just goes", async () => {
  const requests: HubTasksRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      requests.push(request);
      return { ok: true, value: request.action === "board" ? { ...board, typeUse: { bug: 3, feature: 1 } } : board };
    }
  };
  const view = await mounted(<BoardSettingsDialog board={board} onClose={noop} onSaved={noop} />);
  try {
    const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-board-settings]")!;
    assert.deepEqual(requests.map((request) => request.action), ["board"], "the counts are read fresh");
    await act(async () => {
      dialog.querySelectorAll<HTMLElement>("[role=tab]")[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const types = () => [...dialog.querySelectorAll<HTMLInputElement>("[data-testid=tasks-settings-types] input[aria-label='Type name']")].map((input) => input.value);
    const removeAt = async (index: number) => {
      await act(async () => { dialog.querySelectorAll<HTMLButtonElement>("[data-testid=tasks-settings-types] button[aria-label=Remove]")[index].click(); });
    };
    // Analysis has no tasks: it just goes.
    await removeAt(2);
    assert.deepEqual(types(), ["Bug", "Feature"]);
    // Bug has 3: its row asks where they go, and Remove waits for a type.
    await removeAt(0);
    const prompt = dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-remove]")!;
    assert.match(prompt.textContent ?? "", /“Bug” is the type of 3 tasks\. Move them to/);
    assert.equal(dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-type-remove-confirm]")!.disabled, true);
    await choose(dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-target]")!, "Feature");
    await act(async () => { dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-type-remove-confirm]")!.click(); });
    assert.deepEqual(types(), ["Feature"]);
    assert.equal(dialog.querySelector("[data-testid=tasks-settings-type-move]")?.textContent, "3 tasks of Bug move to Feature on Save.");
    // Feature now stands for 4; removing it too needs another saved type, which there is none of.
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-types] .task-add")!.click();
    });
    await act(async () => { typeInto(dialog.querySelectorAll<HTMLInputElement>("[data-testid=tasks-settings-types] input[aria-label='Type name']")[1], "Chore"); });
    await removeAt(0);
    assert.match(dialog.querySelector("[data-testid=tasks-settings-type-remove]")?.textContent ?? "",
      /“Feature” is the type of 4 tasks, and there is no other saved type to move them to\./);
    assert.equal(dialog.querySelector("[data-testid=tasks-settings-type-remove-confirm]"), null);
    await act(async () => { [...dialog.querySelectorAll<HTMLButtonElement>("[data-testid=tasks-settings-type-remove] button")].find((button) => button.textContent === "Cancel")!.click(); });
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-save]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const saved = requests.find((request) => request.action === "board-update") as Extract<HubTasksRequest, { action: "board-update" }>;
    assert.deepEqual(saved.types?.map((type) => type.id ?? type.name), ["feature", "Chore"]);
    assert.deepEqual(saved.typeReplacements, { bug: "feature" });
  } finally {
    await view.done();
  }
});

/** The Types tab of an open settings dialog, with the board's reads and saves recorded. */
async function typesTab(use: () => Record<string, number> | undefined | "unreachable", refuse?: () => string | undefined) {
  const requests: HubTasksRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      requests.push(request);
      const refusal = request.action === "board-update" ? refuse?.() : undefined;
      if (refusal) return { ok: false, error: { code: "invalid_request", message: refusal } };
      const counts = request.action === "board" ? use() : undefined;
      if (counts === "unreachable") return { ok: false, error: { code: "server_unavailable", message: "The server cannot be reached." } };
      return { ok: true, value: request.action === "board" ? { ...board, ...(counts ? { typeUse: counts } : {}) } : board };
    }
  };
  const view = await mounted(<BoardSettingsDialog board={board} onClose={noop} onSaved={noop} />);
  const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-board-settings]")!;
  await act(async () => {
    dialog.querySelectorAll<HTMLElement>("[role=tab]")[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  const inputs = () => [...dialog.querySelectorAll<HTMLInputElement>("[data-testid=tasks-settings-types] input[aria-label='Type name']")];
  return {
    view, dialog, requests,
    types: () => inputs().map((input) => input.value),
    rename: async (index: number, name: string) => { await act(async () => { typeInto(inputs()[index], name); }); },
    add: async (name: string) => {
      await act(async () => { dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-types] .task-add")!.click(); });
      await act(async () => { typeInto(inputs().at(-1)!, name); });
    },
    removeAt: async (index: number, to?: string) => {
      await act(async () => { dialog.querySelectorAll<HTMLButtonElement>("[data-testid=tasks-settings-types] button[aria-label=Remove]")[index].click(); });
      if (!to) return;
      await choose(dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-target]")!, to);
      await act(async () => { dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-type-remove-confirm]")!.click(); });
    },
    save: async () => {
      await act(async () => {
        dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-save]")!.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      return requests.filter((request) => request.action === "board-update") as Array<Extract<HubTasksRequest, { action: "board-update" }>>;
    }
  };
}

test("a type removed and its name kept: renamed onto by a kept type it still goes with its move; added again it keeps its tasks", async () => {
  // Feature renamed to "Bug" keeps its own id: Bug is still removed, its tasks still move.
  const renamed = await typesTab(() => ({ bug: 3, feature: 1 }));
  try {
    await renamed.removeAt(0, "Feature");
    await renamed.rename(0, "Bug");
    assert.deepEqual((await renamed.save()).at(-1)?.typeReplacements, { bug: "feature" });
  } finally {
    await renamed.view.done();
  }
  // A new type named Bug takes Bug's id back on the server: nothing moves, nothing is said to.
  const again = await typesTab(() => ({ bug: 3, feature: 1 }));
  try {
    await again.removeAt(0, "Feature");
    assert.equal(again.dialog.querySelectorAll("[data-testid=tasks-settings-type-move]").length, 1);
    await again.add("Bug");
    assert.equal(again.dialog.querySelectorAll("[data-testid=tasks-settings-type-move]").length, 0);
    await again.removeAt(0);
    assert.match(again.dialog.querySelector("[data-testid=tasks-settings-type-remove]")?.textContent ?? "", /“Feature” is the type of 1 task\. Move it to/,
      "Bug's tasks are not counted as Feature's");
    await choose(again.dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-target]")!, "Analysis");
    await act(async () => { again.dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-settings-type-remove-confirm]")!.click(); });
    assert.equal(again.dialog.querySelector("[data-testid=tasks-settings-type-move]")?.textContent, "1 task of Feature moves to Analysis on Save.");
  } finally {
    await again.view.done();
  }
});

test("a type that got tasks after it was removed asks on Save where they move, in its place in Types; a server not updated yet saves no removal", async () => {
  let use: Record<string, number> | undefined = { feature: 1 };
  const tab = await typesTab(() => use);
  try {
    await tab.removeAt(2);
    assert.deepEqual(tab.types(), ["Bug", "Feature"], "Analysis had no tasks: it just went");
    use = { feature: 1, analysis: 2 };
    assert.deepEqual(await tab.save(), [], "nothing is saved");
    assert.equal(tab.dialog.querySelector("[role=alert]")?.textContent, "A removed type has tasks now: choose in Types where they move.");
    assert.deepEqual(tab.types(), ["Bug", "Feature"], "no row comes back: the order and names stay hers");
    assert.match(tab.dialog.querySelector("[data-testid=tasks-settings-type-unplaced]")?.textContent ?? "", /“Analysis” is the type of 2 tasks now\. Move them to/);
    await choose(tab.dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-unplaced-target]")!, "Bug");
    assert.equal(tab.dialog.querySelector("[data-testid=tasks-settings-type-unplaced]"), null);
    assert.equal(tab.dialog.querySelector("[role=alert]"), null, "the ask goes once she has answered it");
    assert.equal(tab.dialog.querySelector("[data-testid=tasks-settings-type-move]")?.textContent, "2 tasks of Analysis move to Bug on Save.");
    assert.deepEqual((await tab.save()).at(-1)?.typeReplacements, { analysis: "bug" });
  } finally {
    await tab.view.done();
  }
  // The counts came while the server was current; at Save it answers without them.
  use = { feature: 1 };
  const old = await typesTab(() => use);
  try {
    await old.removeAt(2);
    use = undefined;
    assert.deepEqual(await old.save(), [], "the removal is not sent to a server that would clear the type");
    assert.match(old.dialog.querySelector("[role=alert]")?.textContent ?? "", /^Your server has not updated yet/);
    // And from then on Remove on a saved type says so instead of offering a move.
    await old.removeAt(0);
    assert.match(old.dialog.querySelector("[data-testid=tasks-settings-type-remove]")?.textContent ?? "", /Your server has not updated yet: removing “Bug” now would leave its tasks without a type/);
    assert.equal(old.dialog.querySelector("[data-testid=tasks-settings-type-remove-confirm]"), null);
  } finally {
    await old.view.done();
  }
});

test("a count read that fails at Save falls back on the last one, and with none sends no removal", async () => {
  let use: Record<string, number> | "unreachable" = { feature: 1 };
  const known = await typesTab(() => use);
  try {
    await known.removeAt(2);
    use = "unreachable";
    assert.deepEqual((await known.save()).at(-1)?.types?.map((type) => type.id), ["bug", "feature"], "Analysis had no tasks by the last count");
  } finally {
    await known.view.done();
  }
  use = "unreachable";
  const unknown = await typesTab(() => use);
  try {
    await unknown.removeAt(2, "Bug");
    assert.deepEqual(await unknown.save(), []);
    assert.equal(unknown.dialog.querySelector("[role=alert]")?.textContent, "Could not check which types have tasks. Try Save again.");
    use = { analysis: 1 };
    assert.deepEqual((await unknown.save()).at(-1)?.typeReplacements, { analysis: "bug" });
  } finally {
    await unknown.view.done();
  }
});

test("a save the server refuses for a type that got tasks asks where they go, not in the tool's words; the ask goes once answered", async () => {
  const reads: Array<Record<string, number> | "unreachable"> = [{ bug: 1, feature: 1 }, "unreachable", { analysis: 2, bug: 1, feature: 1 }];
  let refusal: string | undefined = 'Type "Analysis" is used by 2 tasks. Name the type they move to in typeReplacements, e.g. {"Analysis": "Bug"}.';
  const tab = await typesTab(() => reads.length > 1 ? reads.shift()! : reads[0], () => refusal);
  try {
    await tab.removeAt(2);
    await tab.removeAt(0, "Feature");
    assert.equal((await tab.save()).length, 1, "sent on the last counts, refused by the server");
    assert.equal(tab.dialog.querySelector("[role=alert]")?.textContent, "A removed type has tasks now: choose in Types where they move.");
    assert.match(tab.dialog.querySelector("[data-testid=tasks-settings-type-unplaced]")?.textContent ?? "", /“Analysis” is the type of 2 tasks now/);
    refusal = undefined;
    await choose(tab.dialog.querySelector<HTMLElement>("[data-testid=tasks-settings-type-unplaced-target]")!, "Feature");
    assert.equal(tab.dialog.querySelector("[role=alert]"), null);
    assert.deepEqual((await tab.save()).at(-1)?.typeReplacements, { bug: "feature", analysis: "feature" });
  } finally {
    await tab.view.done();
  }
});

test("a type is removed as the server tells it: a new type of the same name, spaces and case aside, takes it back", () => {
  const saved = [{ id: "bug-report", name: "Bug report" }, { id: "feature", name: "Feature" }];
  assert.deepEqual(removedTypes([{ id: "feature", name: "Feature" }, { name: "  bug   REPORT " }], saved), []);
  assert.deepEqual(removedTypes([{ id: "feature", name: "Bug report" }], saved).map((type) => type.id), ["bug-report"], "a kept type renamed onto it does not");
  assert.deepEqual(sentReplacements([{ id: "feature", name: "Feature" }], { "bug-report": "feature", feature: "x" }, saved), { "bug-report": "feature" });
});

test("New task starts with the board's first type and Major; every task has a type", async () => {
  const { requests } = asked();
  const view = await mounted(<NewTaskDialog board={board} onClose={noop} onCreated={noop} />);
  try {
    const dialog = document.querySelector<HTMLElement>("[data-testid=tasks-new-task]")!;
    assert.equal(dialog.querySelector("[data-testid=tasks-new-task-type]")?.textContent, "Bug");
    assert.equal(dialog.querySelector("[data-testid=tasks-new-task-priority]")?.textContent, "Major");
    await act(async () => { typeInto(dialog.querySelector<HTMLInputElement>("input[aria-label=Title]")!, "Board on the phone"); });
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>("[data-testid=tasks-new-task-create]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const create = requests.find((request) => request.action === "create") as Extract<HubTasksRequest, { action: "create" }>;
    assert.deepEqual([create.type, create.priority], ["bug", "major"]);
  } finally {
    await view.done();
  }
});

test("a board filtered to a chat says so in a chip; its × shows every chat again", async () => {
  const lists: Array<string | undefined> = [];
  const task: TaskSummary = {
    id: "t-1", project: "/work/app", title: "Fix it", type: "bug", column: "in-progress", fields: {}, links: [], version: 1, conversationId: "chat-1",
    createdAt: "2026-12-02T09:00:00.000Z", updatedAt: "2026-12-02T09:00:00.000Z", createdBy: "User", updatedBy: "User",
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "In progress", columnKind: "working", type: "Bug" }
  };
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      if (request.action === "projects") return { ok: true, value: { projects: [{ project: "/work/app", open: 1, waiting: 0 }] } };
      if (request.action === "list") {
        lists.push((request as { chat?: string }).chat);
        return { ok: true, value: { board, tasks: [task], doneTotals: {} } satisfies TaskListValue };
      }
      return { ok: true, value: { ...task, notes: "", history: [] } satisfies TaskRecord };
    },
    watchTasks: async () => undefined,
    onTasksUpdated: () => noop,
    onTasksBoardTarget: () => noop,
    listConversations: async () => [{ id: "chat-1", title: "Задачи и доска" }]
  };
  window.history.replaceState(null, "", "#tasks?project=%2Fwork%2Fapp&chat=chat-1");
  const view = await mounted(<TasksBoardApp />);
  try {
    const chip = view.host.querySelector<HTMLElement>("[data-testid=tasks-board-chat-chip]")!;
    assert.equal(chip.textContent, "Chat: Задачи и доска");
    assert.equal(view.host.querySelector("[data-testid=tasks-board-chat]"), null, "no picker while a chat is chosen");
    await act(async () => {
      chip.querySelector<HTMLButtonElement>("[data-testid=tasks-board-chat-clear]")!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.equal(view.host.querySelector("[data-testid=tasks-board-chat-chip]"), null);
    assert.ok(view.host.querySelector("[data-testid=tasks-board-chat]"), "the picker is back, at All");
    assert.equal(lists.at(-1), undefined, "the list asks for every chat");
    assert.equal(view.host.querySelector("[data-column-id=backlog] .tasks-board-column-empty")?.textContent, "—", "an empty column says so");
  } finally {
    await view.done();
  }
});
