import assert from "node:assert/strict";
import { test } from "node:test";

import { documentWords } from "./documentWords";
import { askedWordings } from "./lockedChange";
import { lockablePlace, locksInPlace, lockedTextChange, lockedTextIn, lockedTextKept, lockedTextOf, locksIn, wordingChange } from "./lockedText";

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

test("a lock set while papers showed the stars of emphasis stands on the same words", () => {
  const content = "An *old idea*, and *one more*.";
  const quote = "and *one more*";
  const ask = { id: "q", from: "*one more*", to: "two", by: "main", at: "", passage: { from: 19, to: 29, quote: "*one more*", before: "An *old idea*, and ", after: "." } };
  const kept = { id: "a", setAt: "", passage: { from: 15, to: 29, quote, before: "An *old idea*, ", after: "." }, asks: [ask] };
  const document = documentWords(content);
  const [{ passage, asks }] = locksInPlace(document, [kept]) as [typeof kept];
  assert.deepEqual([passage, asks[0]!.passage].map(({ from, to, quote: words }) => [document.text.slice(from, to), words]), [["and one more", "and one more"], ["one more", "one more"]]);
  assert.equal(lockedTextOf(document, kept.passage), "and one more");
  assert.deepEqual(locksIn(content, [kept], content.replace("old", "new"), undefined).touched, []);
  assert.deepEqual(locksIn(content, [kept], content.replace("*one more*", "one more"), undefined).touched, ["and one more"], "how it is drawn is locked too");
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

/** What the locks of `words` read in a version made with `change`, when `to` was allowed; undefined when it is refused. */
const allowed = (words: string, to: string, change: (content: string) => string): string | undefined => {
  const after = change(DOCUMENT);
  const [locked, other] = [lock(words), lock("It stands")].map((passage, index) => ({ id: String(index), setAt: "", passage }));
  const { kept, changed, touched } = locksIn(DOCUMENT, [locked, other], after, new Map([["0", to]]));
  if (touched.length > 0) return undefined;
  assert.deepEqual(changed, ["0"]);
  return lockedTextOf(documentWords(after), kept[0].passage);
};

test("a change of locked text that is allowed goes through as it was worded, and only there", () => {
  const swap = (from: string, to: string) => (content: string) => content.replace(from, to);
  assert.equal(allowed("must open", "should open", swap("must open", "should open")), "should open");
  assert.equal(allowed("must open", "must always open at once", swap("must open", "must always open at once")), "must always open at once", "the new text holds the old");
  assert.equal(allowed("must open without the app", "must open", swap("must open without the app", "must open")), "must open", "the old text holds the new");
  // The blocks it stands in are the version's to draw.
  assert.equal(allowed("Format", "Kind", swap("## Format", "## Kind")), "Kind");
  assert.equal(allowed("first step\nsecond step", "- first step\n- last step", swap("second step", "last step")), "first step\nlast step");
  // Everything around it may change with it.
  assert.equal(allowed("must open", "should open", (content) => `Intro.\n\n${content.replace("People share the file. So it must", "It should")}`), "should open");
  // Another wording, another address, the other lock, another section.
  assert.equal(allowed("must open", "should open", swap("must open", "could open")), undefined);
  assert.equal(allowed("the plan", "[the plan](https://a.b/2)", swap("a.b/1", "a.b/3")), undefined);
  assert.equal(allowed("the plan", "[the plan](https://a.b/2)", swap("a.b/1", "a.b/2")), "the plan");
  assert.equal(allowed("must open", "should open", (content) => content.replace("must open", "should open").replace("It stands", "It is")), undefined);
  assert.equal(allowed("must open", "should open", (content) => content.replace("must open", "opens").replace("It stands", "It should open. It stands")), undefined);
});

test("a wording against the text it would replace", () => {
  assert.deepEqual(wordingChange(DOCUMENT, lock("must open without the app"), "must open without the app and the network"),
    [{ text: "must open without the app" }, { kind: "added", text: " and the network" }]);
});

test("a change asked for as two texts: each reads as it would alone", () => {
  const content = "The chat is saved to the computer.";
  const asked = (to: string) => askedWordings(content, { id: "l1", setAt: "", passage: { from: 0, to: content.length, quote: content, before: "", after: "" }, asked: { id: "a1", by: "drew", at: "", to } });
  assert.deepEqual(asked("The chat is saved to the computer as one file."), { now: content, next: "The chat is saved to the computer as one file." });
  assert.deepEqual(asked("The chat is saved."), { now: content, next: "The chat is saved." });
});
