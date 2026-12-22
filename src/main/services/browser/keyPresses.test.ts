import assert from "node:assert/strict";
import test from "node:test";
import { clickModifiers, keyPresses } from "./keyPresses";

const down = (keys: string, mac = true) => keyPresses(keys, mac).map(({ down: { key, code, modifiers, text, commands } }) =>
  ({ key, code, modifiers, ...(text ? { text } : {}), ...(commands ? { commands } : {}) }));

test("key names become the events a page gets for them", () => {
  const presses: Array<[string, ReturnType<typeof down>]> = [
    ["Enter", [{ key: "Enter", code: "Enter", modifiers: 0, text: "\r" }]],
    ["Down down", [{ key: "ArrowDown", code: "ArrowDown", modifiers: 0 }, { key: "ArrowDown", code: "ArrowDown", modifiers: 0 }]],
    ["a", [{ key: "a", code: "KeyA", modifiers: 0, text: "a" }]],
    ["shift+a", [{ key: "A", code: "KeyA", modifiers: 8, text: "A" }]],
    ["7", [{ key: "7", code: "Digit7", modifiers: 0, text: "7" }]],
    ["+", [{ key: "+", code: "", modifiers: 0, text: "+" }]],
    ["ctrl++", [{ key: "+", code: "", modifiers: 2 }]],
    ["ctrl+Plus", [{ key: "+", code: "", modifiers: 2 }]],
    ["F5", [{ key: "F5", code: "F5", modifiers: 0 }]],
    ["ctrl+Enter", [{ key: "Enter", code: "Enter", modifiers: 2 }]],
    ["cmd+a", [{ key: "a", code: "KeyA", modifiers: 4, commands: ["selectAll"] }]],
    ["cmd+shift+z", [{ key: "Z", code: "KeyZ", modifiers: 12, commands: ["redo"] }]],
    ["cmd+shift+v", [{ key: "V", code: "KeyV", modifiers: 12, commands: ["pasteAndMatchStyle"] }]],
    // Another shortcut of the page's own, not "select all".
    ["cmd+shift+a", [{ key: "A", code: "KeyA", modifiers: 12 }]],
    ["ctrl+a", [{ key: "a", code: "KeyA", modifiers: 2 }]]
  ];
  for (const [keys, events] of presses) assert.deepEqual(down(keys), events, keys);
  assert.deepEqual(down("cmd+a", false), [{ key: "a", code: "KeyA", modifiers: 4 }]);
  assert.equal(clickModifiers("cmd+shift"), 12);
  for (const none of [undefined, "", " "]) assert.equal(clickModifiers(none), 0);
});

test("a key there is none of is refused", () => {
  for (const keys of ["", "Entr", "hyper+a", "F13"]) assert.throws(() => keyPresses(keys, true), Error, keys);
  assert.throws(() => clickModifiers("enter"), /not a modifier/);
});
