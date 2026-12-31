import assert from "node:assert/strict";
import { test } from "node:test";

import { documentChanges } from "./documentChanges";
import { documentWords } from "./documentWords";

/** The new text with its changes in it: [-taken out-]{+put in+}. */
function marked(before: string, after: string): string {
  const now = documentWords(after);
  const cuts = documentChanges(documentWords(before), now).flatMap(({ from, to, removed }) => [
    ...(removed ? [{ at: removed.at, text: removed.apart ? `\n[-${removed.text}-]` : `[-${removed.text}-]` }] : []),
    ...(to > from ? [{ at: from, text: "{+" }, { at: to, text: "+}" }] : [])
  ]);
  return cuts.reduceRight((text, { at, text: put }) => text.slice(0, at) + put + text.slice(at), now.text);
}

test("a change is what a reader sees changed: words, not letters, and one phrase for another as one change", () => {
  assert.equal(marked("Экспорт встаёт в него без новой кнопки.", "Экспорт встаёт в него последней строкой, под «Fork to new chat»."),
    "Экспорт встаёт в него[-без новой кнопки-] {+последней строкой, под «Fork to new chat»+}.");
  assert.equal(marked("Messages and replies always.", "Messages and finished replies always."), "Messages and {+finished+} replies always.");
  assert.equal(marked("Three days. No more.", "Three days."), "Three days.[-No more.-]");
  assert.equal(marked("No more. Three days.", "Three days."), "[-No more.-]Three days.");
  assert.equal(marked("Same.", "Same."), "Same.");
});

test("an address or bold that changed is a change though the words are the same", () => {
  assert.equal(documentChanges(documentWords("See [the plan](https://a.b/1)."), documentWords("See [the plan](https://a.b/2).")).length, 1);
  assert.equal(documentChanges(documentWords("Not **now**."), documentWords("Not now.")).length, 1);
  assert.equal(documentChanges(documentWords("- one\n- two"), documentWords("* one\n* two")).length, 0);
});

test("paragraphs and items taken out or put in stand by themselves", () => {
  assert.equal(marked("One here.\n\nTwo there.\n\nThree.", "One here.\n\nThree."), "One here.\n[-Two there.-]\n\nThree.");
  assert.equal(marked("One here.\n\nTwo there.", "One here."), "One here.\n[-Two there.-]");
  assert.equal(marked("- a b\n- c d", "- a b\n- x y\n- c d"), "a b\n{+x y+}\nc d");
  assert.equal(marked("Gone whole.\n\nStays.", "Stays."), "\n[-Gone whole.-]Stays.");
  assert.equal(marked("", "New."), "{+New.+}");
});

test("a reworded end of a paragraph and the new or gone paragraph after it are two changes", () => {
  const changes = (before: string, after: string): number => documentChanges(documentWords(before), documentWords(after)).length;
  assert.equal(marked("Wait 42.\n\nLast.", "Wait 43 more.\n\nNew one.\n\nLast."), "Wait[-42-] {+43 more+}.\n\n{+New one.+}\n\nLast.");
  assert.equal(marked("Run 42\n\nLast.", "Run 43\n\nNew one.\n\nLast."), "Run[-42-] {+43+}\n\n{+New one.+}\n\nLast.");
  assert.equal(changes("Run 42\n\nLast.", "Run 43\n\nNew one.\n\nLast."), 2);
  assert.equal(marked("Run 42\n\nGone one.\n\nLast.", "Run 43\n\nLast."), "Run[-42-] {+43+}\n[-Gone one.-]\n\nLast.");
  assert.equal(changes("First.\n\nOld way to run", "First.\n\nNew one.\n\nBest way to run"), 2);
});

test("a script without spaces is compared character by character", () => {
  assert.equal(marked("导出聊天到文件", "导出聊天到文件夹"), "导出聊天到文件{+夹+}");
});
