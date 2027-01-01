import assert from "node:assert/strict";
import { test } from "node:test";

import { documentText, locatePassage, passageOf } from "./documentText";

test("a document's text is its words: no marks, a link by its label, a cell and an item each on its own line", () => {
  const { text, blocks } = documentText("# One **two**\n\nSee [the *plan*](https://x.y/a) and `a|b`.\n\n- first\n- second\n\n| A | B |\n|---|---|\n| 1<br>2 | c \\| d |\n\n> quoted **words**\n\n```ts\nconst a = 1;\n```");
  assert.equal(text, "One two\n\nSee the *plan* and a|b.\n\nfirst\nsecond\n\nA\nB\n1\n2\nc | d\n\nquoted words\n\nconst a = 1;");
  for (const { at, end, starts } of blocks) assert.ok(at <= end && starts.every((start) => start >= at && start <= end));
  assert.equal(text.slice(blocks[2]!.starts[1]), text.slice(text.indexOf("second")));
});

const at = (text: string, words: string, from = 0) => {
  const start = text.indexOf(words, from);
  return passageOf(text, start, start + words.length)!;
};

test("a passage is found again in a later version by its words and what stands around them", () => {
  const first = "Saving takes one press. The file opens anywhere.\n\nLater: one press more, and that is all there is to it.";
  const passage = at(first, "one press");
  const later = `One more paragraph about one press of a button.\n\n${first.replace("The file", "It")}`;
  const { from, to, found } = locatePassage(later, passage);
  assert.deepEqual([later.slice(from, to), from, found], ["one press", later.indexOf("takes one press") + 6, true]);
  const second = at(first, "one press", 30);
  assert.equal(locatePassage(later, second).from, later.lastIndexOf("one press"));
});

test("a passage whose words are gone stands where they were, and a short word elsewhere is not taken for it", () => {
  const text = "The chat is saved in a few seconds, with its pictures and documents beside it.\n\nNo other yes here.";
  const passage = at(text, "a few");
  const rewritten = text.replace("a few seconds", "no time");
  const gone = locatePassage(rewritten, passage);
  assert.deepEqual([gone.found, gone.from], [false, rewritten.indexOf("no time")]);
  const word = at("Ask first? yes or whatever else the reader wants.", "yes");
  assert.equal(locatePassage("Something quite different now, though yes in it.", word).found, false);
});

test("a selection keeps no blank ends, and only blanks are no selection", () => {
  assert.deepEqual([passageOf("one  two ", 3, 9)?.quote, passageOf("one  two", 3, 5)], ["two", undefined]);
});

test("a backslash takes a mark's meaning away, and a place taken before papers read it so is found still", () => {
  const { text } = documentText("\\*\\*two\\*\\* and **bo\\*\\*ld** \\[a](https://x.y) C:\\new \\\\*\n\n1\\. one\n\n\\- two\n\n`a\\*b`");
  assert.equal(text, "**two** and bo**ld [a](https://x.y) C:\\new \\*\n\n1. one\n\n- two\n\na\\*b");
  const passage = { from: 10, to: 25, quote: "all \\*.ts files", before: "Checks of ", after: " stay." };
  const now = "Checks of all *.ts files stay.";
  const { from, to, found } = locatePassage(now, passage);
  assert.deepEqual([now.slice(from, to), found], ["all *.ts files", true]);
});

test("a place taken while a paper still showed the stars of emphasis is found by its words", () => {
  const shown = "👋 Of *an old idea*: (*as agreed*) yes, *and* no.";
  const { text } = documentText(shown);
  const found = (words: string, kept = words.length): string => {
    const from = shown.indexOf(words);
    const to = from + words.length;
    const place = locatePassage(text, { from, to, quote: words.slice(0, kept), before: shown.slice(0, from), after: shown.slice(to) });
    return place.found ? text.slice(place.from, place.to) : "";
  };
  assert.deepEqual([found("*an old idea*"), found("yes"), found("old idea*: (*as agreed*)", 17)], ["an old idea", "yes", "old idea: (as agreed)"]);
});
