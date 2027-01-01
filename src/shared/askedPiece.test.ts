import assert from "node:assert/strict";
import test from "node:test";
import { pieceChange, pieceOfLock, withPieceMade, withPiecesMade } from "./askedPiece";
import { documentWords } from "./documentWords";
import { touchedWords } from "./touchedWords";
import type { ArtifactLock, Passage } from "./types";

const CONTENT = "# Plan\n\nIntro here.\n\n- **first** item costs 5 euro\n- second item\n- third item stays\n\n| a | b |\n|---|---|\n| one | two |\n\nThe end is near.\n";

function passageOf(content: string, first: string, last: string): Passage {
  const { text } = documentWords(content);
  const [from, to] = [text.indexOf(first), text.indexOf(last) + last.length];
  return { from, to, quote: text.slice(from, to), before: text.slice(Math.max(0, from - 40), from), after: text.slice(to, to + 40) };
}
const lockOf = (passage: Passage, rest: Partial<ArtifactLock> = {}): ArtifactLock => ({ id: "L", setAt: "t", passage, ...rest });
const list = lockOf(passageOf(CONTENT, "first", "two"));
const end = lockOf(passageOf(CONTENT, "The end", "near."), { id: "E" });

test("a piece of locked text is found by its words; what is not a piece of it is refused with the reason", () => {
  const ask = (oldText: string, newText: string) => pieceOfLock(CONTENT, [list, end], { oldText, newText });
  const asked = (oldText: string, newText: string): unknown => { const found = ask(oldText, newText); return "problem" in found ? found.problem : [found.lock.id, found.passage.quote]; };
  assert.deepEqual(asked("costs 5 euro", "costs 7 euro"), ["L", "costs 5 euro"]);
  assert.deepEqual(asked("- second item", "- second item\n- one more"), ["L", "second item"]);
  assert.deepEqual(asked("- second item\n", ""), ["L", "second item"], "taken out");
  assert.deepEqual(asked("| one | two |", "| one | three |"), ["L", "one\ntwo"]);
  assert.deepEqual(asked("**first**", "first"), ["L", "first"], "drawn differently");
  assert.match(String(asked("Intro", "Other")), /is not locked: change it yourself/);
  assert.match(String(asked("here.\n\n- **first**", "here.\n\n- **1st**")), /locked only in part/);
  assert.match(String(asked("item", "thing")), /stands in the text 3 times/);
  assert.match(String(asked("fourth", "x")), /fourth/);
  assert.match(String(asked("costs 5 euro", "costs 5  euro")), /reads the same/);
  assert.match(String(asked("The end is near.", "")), /Nothing would be left/);
  assert.match(String(asked("costs 5 euro", "```decision\nid: a\nquestion: b\n```")), /question to User/);
});

test("a question beside a locked text never goes with a piece of it", () => {
  const question = "```decision\nid: q\nquestion: Q?\noption: A\noption: B\n```";
  const content = `Locked words stay here.\n\n${question}\n\nThe end.`;
  const locks = [lockOf(passageOf(content, "Locked", "here."))];
  for (const oldText of [`stay here.\n\n${question}`, "stay here.\n\n```decision\nid: q"]) {
    const found = pieceOfLock(content, locks, { oldText, newText: "remain here." });
    assert.match("problem" in found ? found.problem : "", /question to User is no part of locked text/);
  }
});

test("what she is asked about can be made, also when its piece ends with a line break of a cell", () => {
  const content = "| a | b |\n|---|---|\n| one<br>two | three |\n";
  const locks = [lockOf(passageOf(content, "one", "two"))];
  const found = pieceOfLock(content, locks, { oldText: "one<br>", newText: "uno<br>" });
  assert.ok("passage" in found);
  const asks = [{ id: "a", from: "one<br>", to: "uno<br>", by: "gera", at: "t", passage: found.passage }];
  assert.equal(withPieceMade(content, [{ ...locks[0]!, asks }], "a", { version: 2, at: "now", messageId: "m" })?.content, content.replace("one", "uno"));
});

test("a change is followed from the agreed text also when the same words were written another way by then", () => {
  const [agreed, then] = ["# Steps\n\n1. Start\n2. Foo bar\n", "# Steps\n\n1. Start\n2. New one\n3. Foo bar\n"];
  const made = [{ from: "3. Foo bar", to: "3. Foo baz", start: 0, version: 3 }];
  const passage = passageOf(agreed, "Foo", "bar");
  assert.equal(withPiecesMade(agreed, passage, made).content, agreed);
  assert.equal(withPiecesMade(agreed, passage, made, new Map([["v2", then]])).passage.quote, "Foo baz");
  assert.equal(withPiecesMade(agreed, passage, made, new Map([["v2", then.replace("Foo bar", "Foo bat")]])).content, agreed, "other words are no agreed text");
});

test("an allowed change goes into its place alone; the other requests and locks follow, and the same changes can be followed from the text before", () => {
  const asks = ([["a", "costs 5 euro", "costs 7 whole euro"], ["b", "| one | two |", "| one | three |"]] as const).map(([id, from, to]) => {
    const found = pieceOfLock(CONTENT, [list], { oldText: from, newText: to });
    assert.ok("passage" in found);
    return { id, from, to, by: "gera", at: "t", passage: found.passage };
  });
  const locks = [{ ...list, asks }, end];
  const given = { version: 2, at: "now", messageId: "m" };
  const first = withPieceMade(CONTENT, locks, "a", given)!;
  assert.equal(first.content, CONTENT.replace("5 euro", "7 whole euro"));
  assert.deepEqual(first.locks.map(({ passage }) => passage.quote.slice(-7)), ["one\ntwo", "s near."]);
  assert.deepEqual(first.locks[0]!.asks?.map(({ passage }) => passage.quote), ["one\ntwo"]);
  const second = withPieceMade(first.content, first.locks, "b", given)!;
  assert.equal(second.content, first.content.replace("two", "three"));
  assert.equal(second.locks[0]!.asks, undefined);
  assert.deepEqual(second.locks[0]!.made?.map(({ id, version }) => [id, version]), [["a", 2], ["b", 2]]);
  assert.equal(withPieceMade(second.content, second.locks, "b", given), undefined, "a second time there is nothing to make");
  assert.deepEqual(withPiecesMade(CONTENT, list.passage, second.locks[0]!.made!), { content: second.content, passage: second.locks[0]!.passage });
  assert.equal(withPieceMade(CONTENT.replace("5 euro", "6 euro"), locks, "a", given), undefined, "written differently now");
});

test("a change is shown with the whole line it is in", () => {
  const passage = passageOf(CONTENT, "costs 5 euro", "costs 5 euro");
  assert.deepEqual(pieceChange(CONTENT, { from: "costs 5 euro", to: "costs 7 euro", passage }),
    [{ text: "first item costs " }, { kind: "removed", text: "5" }, { kind: "added", text: "7" }, { text: " euro" }]);
  const paragraphs = "The first para of the text\n\nThe second para of the text\n\nThird";
  assert.deepEqual(pieceChange(paragraphs, { from: "The first para of the text\n\n", to: "", passage: passageOf(paragraphs, "The first", "text") }),
    [{ kind: "removed", text: "The first para of the text" }], "a paragraph that goes is not compared with the one after it");
});

test("a refusal says which locked words a version touched, and how", () => {
  const touched = (next: string) => touchedWords(documentWords(CONTENT), list.passage, documentWords(next));
  const [price, third, ...rest] = touched(CONTENT.replace("5 euro", "9 euro").replace("third item stays", "item stays"));
  assert.match(price!, /^"5" became "9", in "/);
  assert.match(third!, /^"third" was taken out, in "/);
  assert.deepEqual(rest, []);
  assert.match(touched(CONTENT.replace("**first**", "first"))[0]!, /^"first" reads the same but is drawn differently/);
});
