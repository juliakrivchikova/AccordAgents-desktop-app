import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { defaultTaskBoard, type HubTasksRequest, type TaskListValue, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import { BoardSettingsDialog } from "./board-settings";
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
async function typesTab(use: () => Record<string, number> | undefined) {
  const requests: HubTasksRequest[] = [];
  (window as unknown as { consensus: unknown }).consensus = {
    tasksRequest: async (request: HubTasksRequest) => {
      requests.push(request);
      return { ok: true, value: request.action === "board" ? { ...board, ...(use() ? { typeUse: use() } : {}) } : board };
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
  } finally {
    await again.view.done();
  }
});

test("a type that got tasks after it was removed comes back on Save, to be removed with a type for them; a server not updated yet removes no saved type", async () => {
  let use: Record<string, number> | undefined = { feature: 1 };
  const tab = await typesTab(() => use);
  try {
    await tab.removeAt(2);
    assert.deepEqual(tab.types(), ["Bug", "Feature"], "Analysis had no tasks: it just went");
    use = { feature: 1, analysis: 2 };
    assert.deepEqual(await tab.save(), [], "nothing is saved");
    assert.deepEqual(tab.types(), ["Bug", "Feature", "Analysis"]);
    assert.equal(tab.dialog.querySelector("[role=alert]")?.textContent, "“Analysis” has tasks now: remove it again to choose where they move.");
    await tab.removeAt(2, "Bug");
    assert.deepEqual((await tab.save()).at(-1)?.typeReplacements, { analysis: "bug" });
  } finally {
    await tab.view.done();
  }
  const old = await typesTab(() => undefined);
  try {
    await old.removeAt(2);
    assert.match(old.dialog.querySelector("[data-testid=tasks-settings-type-remove]")?.textContent ?? "", /Your server has not updated yet: removing “Analysis” now would leave its tasks without a type/);
    assert.equal(old.dialog.querySelector("[data-testid=tasks-settings-type-remove-confirm]"), null);
    await act(async () => { [...old.dialog.querySelectorAll<HTMLButtonElement>("[data-testid=tasks-settings-type-remove] button")].find((button) => button.textContent === "Cancel")!.click(); });
    assert.deepEqual(old.types(), ["Bug", "Feature", "Analysis"]);
  } finally {
    await old.view.done();
  }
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
    columnAt: "2026-12-02T09:00:00.000Z", columnSeq: 1, movedBy: "User", labels: { column: "In progress", columnKind: "open", type: "Bug" }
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
