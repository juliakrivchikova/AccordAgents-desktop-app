import assert from "node:assert/strict";
import test from "node:test";
import { INPUT_MODIFIER } from "../../../shared/pageView";
import { drawnPlace, editCommandOf, keyInput, mouseInput, optionGroups, pagePoint } from "./machine-page-input";

const key = (code: string, value: string, held: Partial<Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", true>> = {}) => ({
  altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held, code, key: value, keyCode: 0, location: 0, repeat: false
});
const click = (held: Parameters<typeof key>[2] = {}) => ({ ...key("", "", held), button: 0, buttons: 1, detail: 1 });

test("a Mac's shortcut is the machine's own, in any layout, and types nothing", () => {
  const { ctrl, shift } = INPUT_MODIFIER;
  for (const typed of ["b", "и"]) {
    const input = keyInput(key("KeyB", typed, { metaKey: true }), true, true);
    assert.deepEqual([input.key, input.modifiers, input.text], ["b", ctrl, undefined]);
  }
  assert.deepEqual([keyInput(key("KeyB", "И", { metaKey: true, shiftKey: true }), true, true)].map(({ key, modifiers }) => [key, modifiers]), [["B", ctrl | shift]]);
  assert.equal(keyInput(key("MetaLeft", "Meta", { metaKey: true }), true, true).key, "Control");
});

test("a character is typed as it came, also one made with Option", () => {
  assert.equal(keyInput(key("KeyB", "и"), true, true).text, "и");
  assert.equal(keyInput(key("KeyB", "и"), false, true).text, undefined);
  const made = keyInput(key("Digit3", "#", { altKey: true }), true, true);
  assert.deepEqual([made.text, made.modifiers], ["#", 0]);
  // Elsewhere Alt is a shortcut.
  assert.equal(keyInput(key("KeyB", "b", { altKey: true }), true, false).modifiers, INPUT_MODIFIER.alt);
  assert.equal(keyInput(key("Enter", "Enter"), true, true).text, "\r");
  assert.equal(keyInput(key("Tab", "Tab"), true, true).text, undefined);
});

test("keys that move in a text do what they do on this computer", () => {
  assert.deepEqual(keyInput(key("ArrowLeft", "ArrowLeft", { metaKey: true, shiftKey: true }), true, true).commands, ["MoveToBeginningOfLineAndModifySelection"]);
  assert.equal(keyInput(key("ArrowLeft", "ArrowLeft", { ctrlKey: true }), true, false).commands, undefined);
});

test("copy and paste are this computer's keys only", () => {
  assert.equal(editCommandOf(key("KeyV", "м", { metaKey: true }), true), "paste");
  assert.equal(editCommandOf(key("KeyV", "v", { ctrlKey: true }), true), undefined);
  assert.equal(editCommandOf(key("KeyV", "v", { ctrlKey: true }), false), "paste");
  // Paste without its looks is the page's own.
  assert.equal(editCommandOf(key("KeyV", "V", { metaKey: true, shiftKey: true }), true), undefined);
});

test("a click with Ctrl is a Mac's right click", () => {
  const right = mouseInput(click({ ctrlKey: true }), "down", { x: 1, y: 2 }, true);
  assert.deepEqual([right.button, right.buttons, right.modifiers], [2, 2, 0]);
  const link = mouseInput(click({ metaKey: true }), "down", { x: 1, y: 2 }, true);
  assert.deepEqual([link.button, link.modifiers], [0, INPUT_MODIFIER.ctrl]);
  assert.equal(mouseInput(click({ ctrlKey: true }), "down", { x: 1, y: 2 }, false).button, 0);
});

test("a point of the panel is found in a page drawn at another size, and back", () => {
  const page = { width: 1200, height: 800, drawnWidth: 600, drawnHeight: 400 };
  const { x, y } = pagePoint({ clientX: 110, clientY: 70 }, { left: 10, top: 20 }, page);
  assert.deepEqual([x, y], [200, 100]);
  assert.deepEqual(drawnPlace({ x, y, width: 80, height: 40 }, page), { x: 100, y: 50, width: 40, height: 20 });
});

test("a list keeps its groups in order, and each option its own number", () => {
  assert.deepEqual(optionGroups([{ text: "All" }, { text: "Kyiv", group: "Ukraine" }, { text: "Lviv", group: "Ukraine", disabled: true }, { text: "Other" }]), [
    { label: undefined, options: [{ text: "All", index: 0, disabled: undefined }] },
    { label: "Ukraine", options: [{ text: "Kyiv", index: 1, disabled: undefined }, { text: "Lviv", index: 2, disabled: true }] },
    { label: undefined, options: [{ text: "Other", index: 3, disabled: undefined }] }
  ]);
});
