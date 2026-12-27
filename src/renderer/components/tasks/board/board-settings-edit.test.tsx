import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";

import type { TaskColumnKind } from "../../../../shared/tasks";
import { board, openSettings, typeInto } from "./board-settings-harness.test";

/** Editing the board's lists in place: moving, adding, and what a save sends. */

test("a column is moved with the arrow keys on its handle, which keeps the focus; back in its place, there is nothing to save", async () => {
  const view = await openSettings(board, 0);
  const names = (): string[] => [...view.dialog.querySelectorAll<HTMLInputElement>("input[aria-label='Column name']")].map((input) => input.value);
  const focused = (): string | undefined => document.activeElement?.closest("li")?.querySelector<HTMLInputElement>("input")?.value;
  const before = names();
  try {
    view.dialog.querySelector<HTMLElement>("[data-entry-handle]")!.focus();
    await view.press("ArrowUp");
    assert.equal(view.saveButton.disabled, true, "the first one has nowhere to go up");
    await view.press("ArrowDown");
    await view.press("ArrowDown");
    assert.deepEqual([names().indexOf(before[0]!), focused()], [2, before[0]]);
    assert.equal(view.saveButton.disabled, false);
    await view.press("ArrowUp");
    await view.press("ArrowUp");
    assert.deepEqual(names(), before);
    assert.equal(view.saveButton.disabled, true);
    await act(async () => view.dialog.querySelector<HTMLButtonElement>(".task-add")!.click());
    assert.ok(document.activeElement === [...view.dialog.querySelectorAll("input[aria-label='Column name']")].at(-1), "a new one is named at once");
  } finally {
    await view.done();
  }
});

test("Save sends a field left typed in the last row, keeps values that have commas, and the priorities as edited", async () => {
  const view = await openSettings({ ...board, fields: [{ id: "office", name: "Office", kind: "list", values: ["Austin, TX", "Boston"], onCards: false }] }, 2);
  try {
    const values = view.dialog.querySelector<HTMLInputElement>("input[aria-label=Values]")!;
    await act(async () => typeInto(values, `${values.value}, 5" desk, "Washington, DC" area, "1,5"kg, "Rome, Oslo, "Portland, OR"-North`));
    await act(async () => typeInto(view.dialog.querySelector<HTMLInputElement>("input[aria-label='New field name']")!, "Risk"));
    await act(async () => typeInto(view.dialog.querySelector<HTMLInputElement>("input[aria-label='New field values']")!, "Low, High"));
    await act(async () => view.dialog.querySelector<HTMLButtonElement>("[aria-label='Edit priorities']")!.click());
    await act(async () => typeInto(view.dialog.querySelector<HTMLInputElement>("input[aria-label='Priority name']")!, "Now"));
    const saved = await view.save();
    assert.deepEqual(saved.fields?.map((field) => [field.name, field.values]), [["Office", ["Austin, TX", "Boston", '5" desk', "Washington, DC area", "1,5kg", '"Rome', "Oslo", "Portland, OR-North"]], ["Risk", ["Low", "High"]]]);
    assert.deepEqual([saved.priorities?.[0]?.id, saved.priorities?.[0]?.name], [board.priorities[0]!.id, "Now"]);
  } finally {
    await view.done();
  }
});

test("a column of a kind this app does not know is still shown", async () => {
  const view = await openSettings({ ...board, columns: [...board.columns, { id: "open", name: "Open", kind: "open" as TaskColumnKind }] }, 0);
  try {
    assert.equal(view.dialog.querySelectorAll("[data-testid=tasks-settings-columns] li").length, board.columns.length + 1);
  } finally {
    await view.done();
  }
});
