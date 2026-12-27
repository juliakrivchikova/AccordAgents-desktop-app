import assert from "node:assert/strict";
import test from "node:test";

import type { MachinePageAsk, PagePicker } from "../../../shared/pageView";
import { hearKeys } from "./machine-page-keys";

test("a suggestion she picks is sent as one, a key as a key, and the list stays while nothing in it changes", () => {
  const field = document.createElement("input");
  document.body.append(field);
  let shown = 0;
  Object.defineProperties(field, { offsetParent: { value: document.body }, showPicker: { value: () => { shown += 1; } } });
  const sent: MachinePageAsk[] = [];
  const keys = hearKeys(field, (ask) => sent.push(ask));
  const place = { x: 1, y: 2, width: 3, height: 4 };
  const suggest = (id: number, value: string, ...texts: string[]): void => keys.suggest({ id, kind: "suggestions", value, options: texts.map((text) => ({ text })), place, fontSize: 12, rtl: false } satisfies PagePicker, place);
  const list = (): string[] => [...field.list?.options ?? []].map(({ value }) => value);

  field.focus();
  suggest(1, "", "Apple", "Apricot");
  assert.deepEqual([list(), shown], [["Apple", "Apricot"], 1]);
  const { list: open } = field;
  suggest(2, "", "Apple", "Apricot");
  assert.deepEqual([shown, field.list?.firstChild], [1, open!.firstChild]);
  // As the browser itself does it once one is taken.
  field.value = "Apple";
  field.dispatchEvent(new Event("keydown"));
  field.dispatchEvent(new Event("input"));
  assert.deepEqual(sent, [{ type: "picked", id: 2, value: "Apple" }]);
  assert.deepEqual([field.value, list()], ["", []]);

  // She closed them with Escape: the arrow opens the same ones again.
  suggest(3, "Ap", "Apple");
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown" }));
  assert.deepEqual([list(), sent.at(-1)?.type], [[], "input"]);
  suggest(3, "Ap", "Apple");
  assert.deepEqual([field.value, list()], ["Ap", ["Apple"]]);
  // The app's own dictation writes into the field.
  field.value = "Ap hello";
  field.dispatchEvent(new InputEvent("input", { data: " hello" }));
  assert.deepEqual([sent.at(-1), field.value], [{ type: "input", input: { type: "text", text: " hello" } }, ""]);
  keys.stop();
  assert.equal(document.querySelector("datalist"), null);
});
