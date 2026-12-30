import assert from "node:assert/strict";
import { test } from "node:test";

import { documentWords } from "./documentWords";
import { lockablePlace, lockedTextChange, lockedTextIn, lockedTextKept } from "./lockedText";

const DOCUMENT = `# Export

Saved in **one action**: messages, pictures and [the plan](https://a.b/1).

## Format

People share the file. So it must open without the app.

- first step
- second step

## Where

It stands in the menu. No new button.`;

/** The lock on `words`, `part` characters into their first place after `past`. */
function lock(words: string, past = "", content = DOCUMENT) {
  const { text } = documentWords(content);
  const from = text.indexOf(words, text.indexOf(past));
  return lockablePlace(content, from, from + words.length)!;
}
const kept = (words: string, change: (content: string) => string, past = ""): string | undefined => {
  const after = documentWords(change(DOCUMENT));
  const place = lockedTextIn(documentWords(DOCUMENT), lock(words, past), after);
  return place && after.text.slice(place.from, place.to);
};

test("a word is locked whole, and blanks are nothing to lock", () => {
  assert.equal(lock("ne actio").quote, "one action");
  assert.equal(lockablePlace(DOCUMENT, documentWords(DOCUMENT).text.indexOf("Export") + 6, documentWords(DOCUMENT).text.indexOf("Saved")), undefined);
});

test("everything around locked text may change", () => {
  assert.equal(kept("one action", (content) => content.replace("Saved in", "It is written at once, in").replace("messages, pictures", "words")), "one action");
  assert.equal(kept("must open without the app", (content) => `Intro.\n\n${content.replace("People share the file. ", "")}\n\nMore.`), "must open without the app");
  assert.equal(kept("first step", (content) => content.replace("- first step", "- a new one\n- first step")), "first step");
  // Its section renamed, or moved whole.
  assert.equal(kept("must open without the app", (content) => content.replace("## Format", "## Kind of file")), "must open without the app");
  const [head, format, where] = DOCUMENT.split(/(?=^## )/m);
  assert.equal(kept("must open without the app", () => `${head}${where}\n\n${format}`), "must open without the app");
  // A whole section with its heading.
  const section = "Format\n\nPeople share the file. So it must open without the app.";
  assert.equal(kept(section, (content) => content.replace("## Where", "## Place")), section);
});

test("locked text changed, drawn otherwise, taken out or moved to another section is not kept", () => {
  assert.equal(kept("must open without the app", (content) => content.replace("must open", "should open")), undefined);
  assert.equal(kept("one action", (content) => content.replace("**one action**", "one action")), undefined);
  assert.equal(kept("the plan", (content) => content.replace("a.b/1", "a.b/2")), undefined);
  assert.equal(kept("No new button.", (content) => content.replace(" No new button.", "")), undefined);
  assert.equal(kept("must open without the app", (content) => content.replace(" So it must open without the app.", "").replace("It stands", "So it must open without the app. It stands")), undefined);
  assert.equal(kept("Format\n\nPeople share", (content) => content.replace("## Format", "### Format")), undefined);
  assert.equal(kept("first step\nsecond step", (content) => content.replace("- second", "- one more\n- second")), undefined);
});

test("of the same words in several places, the locked ones are told by their neighbours", () => {
  const content = "Ask first: yes. Then save: yes. At the end: yes.";
  const second = lock("yes", "save", content);
  const after = (changed: string) => lockedTextIn(documentWords(content), second, documentWords(changed))?.from;
  assert.equal(after("Ask first: yes. Then save: no. At the end: yes."), undefined);
  assert.equal(after("Ask first: no. Then save: yes. At the end: yes."), "Ask first: no. Then save: ".length);
  assert.equal(after("Greet: yes. Ask first: yes. Then save: yes. At the end: yes."), "Greet: yes. Ask first: yes. Then save: ".length);
});

test("a number is one word", () => {
  assert.equal(lockedTextIn(documentWords("Up to 3 days."), lock("3", "", "Up to 3 days."), documentWords("Up to 3.5 days.")), undefined);
});

test("text agreed before is held by a later lock over it, not by one beside it", () => {
  const agreed = documentWords(DOCUMENT);
  assert.equal(lockedTextKept(agreed, lock("one action"), agreed, [lock("Saved in one action")]), true);
  assert.equal(lockedTextKept(agreed, lock("one action"), agreed, [lock("messages")]), false);
  assert.equal(lockedTextKept(agreed, lock("one action"), agreed, []), false);
  const moved = DOCUMENT.replace("# Export", "# Export\n\nNew text.");
  assert.equal(lockedTextKept(agreed, lock("one action"), documentWords(moved), [lock("one action", "", moved)]), true);
});

test("what became of locked text is shown as its words with the change in them", () => {
  const now = documentWords(DOCUMENT.replace("without the app", "in the app"));
  assert.deepEqual(lockedTextChange(documentWords(DOCUMENT), lock("it must open without the app"), now),
    [{ text: "it must open " }, { kind: "removed", text: "without" }, { kind: "added", text: "in" }, { text: " the app" }]);
  const longer = documentWords(DOCUMENT.replace("without the app", "only in the app"));
  assert.deepEqual(lockedTextChange(documentWords(DOCUMENT), lock("it must open without the app"), longer),
    [{ text: "it must open " }, { kind: "removed", text: "without" }, { kind: "added", text: "only in" }, { text: " the app" }]);
  assert.deepEqual(lockedTextChange(documentWords(DOCUMENT), lock("No new button."), documentWords(DOCUMENT.replace(" No new button.", ""))), [{ kind: "removed", text: "No new button." }]);
});
