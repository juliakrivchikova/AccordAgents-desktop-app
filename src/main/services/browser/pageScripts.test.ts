import assert from "node:assert/strict";
import test from "node:test";
import { pageScript } from "./pageScripts";

// It has no types of its own.
const { JSDOM } = require("jsdom") as { JSDOM: new (html: string, options: object) => { window: { eval: typeof eval; Element: { prototype: { checkVisibility?: () => boolean } } } } };

test("a field is known by its label, in the list of elements and in a search", () => {
  const { window } = new JSDOM(`<label for="a">Billing city</label><input id="a">
    <label>Country <select><option>Peru</option><option>Chile</option></select></label>`, { runScripts: "outside-only" });
  // jsdom draws nothing, so nothing in it counts as shown.
  window.Element.prototype.checkVisibility = () => true;
  const tree = window.eval(pageScript("tree", 1, { interactiveOnly: true })) as string;
  assert.match(tree, /textbox "Billing city"/);
  assert.match(tree, /combobox "Country"/, "without the choices inside it");
  const found = window.eval(pageScript("find", 1, { query: "billing", limit: 5 })) as { lines: string[] };
  assert.ok(found.lines.some((line) => line.includes("textbox")));
});
