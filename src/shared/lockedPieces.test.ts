import assert from "node:assert/strict";
import { test } from "node:test";

import { documentWords } from "./documentWords";
import { passageOf } from "./documentText";
import { approvedText, lockedWithin, locksReworded, withLock, withoutLockOn } from "./lockedPieces";
import { lockablePlace, locksIn } from "./lockedText";
import type { ArtifactLock } from "./types";

const CONTENT = "# Plan\n\nFirst step. Second step. Third step.\n\nIt stands in the menu.";
const textOf = (content = CONTENT): string => documentWords(content).text;
const rangeOf = (words: string, content = CONTENT): [from: number, to: number] => [textOf(content).indexOf(words), textOf(content).indexOf(words) + words.length];

let count = 0;
const lockOn = (words: string, content = CONTENT): ArtifactLock => ({ id: `lock-${++count}`, setAt: "2027-01-01T00:00:00.000Z", passage: lockablePlace(content, ...rangeOf(words, content))! });
const lock = (locks: readonly ArtifactLock[], words: string, waits?: (one: ArtifactLock) => boolean): ArtifactLock[] => withLock(CONTENT, locks, lockOn(words), waits);
const unlock = (locks: readonly ArtifactLock[], words: string): ArtifactLock[] => withoutLockOn(CONTENT, locks, ...rangeOf(words), () => `piece-${++count}`);
const textsOf = (locks: readonly ArtifactLock[]): string[] => locks.map(({ passage }) => textOf().slice(passage.from, passage.to)).sort((one, other) => textOf().indexOf(one) - textOf().indexOf(other));

const WHOLE = textOf();

test("a part of locked text is unlocked and the rest stays locked; locked again it is one lock", () => {
  const whole = lock([], WHOLE);
  const open = unlock(whole, "Second step.");
  assert.deepEqual(textsOf(open), ["Plan\n\nFirst step.", "Third step.\n\nIt stands in the menu."]);
  assert.deepEqual(textsOf(lock(open, "Second step.")), [WHOLE]);
  assert.deepEqual(textsOf(lock(lock(open, "Second"), "step. Third")), [WHOLE], "in two goes");
  assert.deepEqual(textsOf(unlock(whole, "Plan")), [WHOLE.slice("Plan\n\n".length)]);
  assert.deepEqual(textsOf(unlock(whole, "the menu")), [WHOLE.slice(0, WHOLE.indexOf(" the menu"))], "its full stop alone is no locked text");
  assert.deepEqual(unlock(whole, WHOLE), []);
  assert.equal(unlock(open, "Second")[0], open[0], "a lock it does not meet is as it was");
});

test("text that was approved apart stays a lock of its own, and nothing is added to one that is asked about", () => {
  const apart = lock(lock([], "First step."), "Second step.");
  assert.deepEqual(textsOf(apart), ["First step.", "Second step."]);
  const open = unlock(lock([], "First step. Second step. Third step."), "Second step.");
  assert.deepEqual(textsOf(lock(open, "It stands in the menu.")), ["First step.", "Third step.", "It stands in the menu."]);
  assert.deepEqual(textsOf(lock(open, "Second step.", ({ id }) => id === open[1].id)), ["First step. Second step.", "Third step."]);
  // Locked apart while text between them was open, each stays its own, in whatever order they are locked.
  const tail = unlock(lock([], "First step. Second step."), "Second step.");
  const menu = lock(tail, "It stands in the menu.");
  assert.deepEqual(textsOf(lock(menu, "Third step.")), ["First step.", "Third step.", "It stands in the menu."]);
  assert.deepEqual(textsOf(lock(lock(menu, "Third step."), "Second step.")), ["First step. Second step.", "Third step.", "It stands in the menu."]);
  // Unlocked in two goes, and locked in two from its far end.
  const open2 = unlock(unlock(lock([], "First step. Second step. Third step."), "Third step."), "Second step.");
  assert.deepEqual(textsOf(open2), ["First step."]);
  assert.deepEqual(textsOf(lock(lock(open2, "Third step."), "Second step.")), ["First step. Second step. Third step."]);
});

test("what is asked about a piece stays with the part that holds it; what was made is known in both, and once where they are one again", () => {
  const ask = (words: string) => ({ id: words, from: words, to: "x", by: "drew", at: "", passage: lockablePlace(CONTENT, ...rangeOf(words))! });
  const made = [{ id: "made", from: "a", to: "b", start: 0, version: 2, at: "", messageId: "m" }];
  const [whole] = lock([], "First step. Second step. Third step.");
  const asked = { ...whole, asks: ["First", "Second step", "Third"].map(ask), made, asked: { ...ask("First"), id: "whole" } };
  const open = unlock([asked], "step. Second");
  assert.deepEqual(open.map(({ asks, asked: all, made: done }) => [asks?.map(({ id }) => id), all, done]), [[["First"], undefined, made], [["Third"], undefined, made]]);
  const again = lock(open, "step. Second");
  assert.deepEqual(again.map(({ asks, made: done }) => [asks?.map(({ id }) => id), done]), [[["First", "Third"], made]]);
});

test("one selection across two locks and open text: each keeps what is outside it", () => {
  const two = lock(lock([], "First step."), "Third step.");
  assert.deepEqual(lockedWithin(CONTENT, two, ...rangeOf("step. Second step. Third")), { locked: true, unlocked: true });
  assert.deepEqual(textsOf(unlock(two, "step. Second step. Third")), ["First", "step."]);
  assert.deepEqual(lockedWithin(CONTENT, two, ...rangeOf("First")), { locked: true, unlocked: false });
  assert.deepEqual(lockedWithin(CONTENT, two, ...rangeOf("Second")), { locked: false, unlocked: true });
});

test("a picture is locked as text is: alone, with the text beside it, and out of a lock again", () => {
  const paper = "## Look\n\nAs you turned it on:\n\n![Search](a.png)\n![Undo](b.png)\n\n## Next\n\nText.\n\n![…](c.png)";
  const on = (locks: readonly ArtifactLock[], words: string) => withLock(paper, locks, lockOn(words, paper));
  const held = (locks: readonly ArtifactLock[]) => locks.map(({ passage }) => textOf(paper).slice(passage.from, passage.to));
  const line = on([], "As you turned it on:");
  for (const alone of ["Search", "…"]) assert.deepEqual(lockedWithin(paper, line, ...rangeOf(alone, paper)), { locked: false, unlocked: true }, "whatever its caption");
  assert.deepEqual(lockedWithin(paper, line, ...rangeOf("turned it on:\n\nSearch", paper)), { locked: true, unlocked: true });
  const both = on(line, "turned it on:\n\nSearch");
  assert.deepEqual(held(both), ["As you turned it on:\n\nSearch"]);
  assert.deepEqual(lockedWithin(paper, both, ...rangeOf("on:\n\nSearch", paper)), { locked: true, unlocked: false });
  assert.deepEqual(held(withoutLockOn(paper, both, ...rangeOf("As you turned it on:", paper), () => "left")), ["Search"], "what is left of a lock is the picture");
  assert.deepEqual(held(on(on(both, "Next"), "Search\nUndo\n\nNext")), ["As you turned it on:\n\nSearch\nUndo\n\nNext"], "between two locks");
  const touched = (next: string) => locksIn(paper, both, next).touched.length;
  assert.deepEqual([paper.replace("![Undo](b.png)", "New"), paper.replace("![Search](a.png)\n", ""), paper.replace("a.png", "c.png"), paper.replace("![Search](a.png)\n![Undo](b.png)", "![Undo](b.png)\n![Search](a.png)")].map(touched), [0, 1, 1, 1], "taken out, replaced, moved");
  assert.equal(approvedText(paper, on([], "Search")), undefined, "its caption is no text of the paper");
});

test("the percent counts the letters of the text, not pictures and questions, and is 100 only when all of it is locked", () => {
  const paper = ["Half one.", "![a long name of a picture](shot.png)", "```decision\nid: a\nquestion: Which of them?\noption: One\noption: Two\n```", "Half two."].join("\n\n");
  assert.equal(approvedText(paper, []), undefined);
  assert.deepEqual(approvedText(paper, [lockOn("Half one.", paper)]), { percent: 50, places: 1 });
  assert.deepEqual(approvedText(paper, [lockOn("Half one.", paper), lockOn("Half two", paper)]), { percent: 100, places: 0 });
  const long = `${"word ".repeat(999)}end`;
  assert.deepEqual(approvedText(long, [lockOn("end", long)]), { percent: 1, places: 1 });
  assert.deepEqual(approvedText(long, [lockOn("word ".repeat(999), long)]), { percent: 99, places: 1 });
});

test("text the User changed herself stays locked as it reads now: a lock whose words stayed is as it was, one with nothing left goes, two put into one are one", () => {
  const content = "# Plan\n\nLeave at nine in the morning, with tea and bread.\n\n- First\n- Second\n\nThe end.";
  const { text } = documentWords(content);
  const lock = (id: string, words: string, ...asks: string[]): ArtifactLock => {
    const passageOfWords = (piece: string) => passageOf(text, text.indexOf(piece), text.indexOf(piece) + piece.length)!;
    return { id, setAt: "", passage: passageOfWords(words), ...(asks.length ? { asks: asks.map((from) => ({ id: `${id} ${from}`, from, to: "x", by: "ann", at: "", passage: passageOfWords(from) })) } : {}) };
  };
  const locks = [lock("day", "at nine in the morning", "nine", "morning"), lock("food", "tea"), lock("bread", "bread"), lock("list", "First")];
  const after = (...changes: [string, string][]) => locksReworded(content, locks, changes.reduce((changed, [from, to]) => changed.replace(from, to), content))
    .map(({ id, passage, asks }) => [id, passage.quote, ...(asks ?? []).map(({ from }) => from)]);
  assert.deepEqual(after(["nine", "half past ten"], ["# Plan", "# Trip"]), [["day", "at half past ten in the morning", "morning"], ["food", "tea"], ["bread", "bread"], ["list", "First"]]);
  assert.deepEqual(after(["- First\n", ""], ["tea and bread", "a picnic"]), [["day", "at nine in the morning", "nine", "morning"], ["food", "a picnic"]]);
  // A new paragraph beside it was not locked.
  assert.deepEqual(after(["Leave at nine", "New words here.\n\nLeave at ten"], ["with tea", "with coffee"]).slice(0, 2), [["day", "at ten in the morning", "morning"], ["food", "coffee"]]);
  // Nor were the open words beside it that she changed with it, or the sentence after it.
  assert.deepEqual(after(["nine in the morning, with", "ten in the morning. Bring"])[0], ["day", "at ten in the morning", "morning"]);
  // She moved it: it is locked where it stands now, with all that is asked about it.
  assert.deepEqual(after(["Leave at nine in the morning", "Leave"], ["- First\n", "- First\n\nWe go at nine in the morning.\n"])[0], ["day", "at nine in the morning", "nine", "morning"]);
  // Taken out, it does not go over to words beside it that begin as it did; changed, it stays.
  const pays = "Pay 5 euro. Pay 6 euro. Pay 6 euro more.";
  const onPays = (next: string) => locksReworded(pays, [lockOn("Pay 5 euro.", pays), lockOn("Pay 6 euro.", pays)], next).map(({ passage }) => [passage.quote, passage.from]);
  assert.deepEqual(onPays("Pay 6 euro. Pay 6 euro more."), [["Pay 6 euro.", 0]]);
  assert.deepEqual(onPays("Pay 5. Pay 6 euro. Pay 6 euro more."), [["Pay 5.", 0], ["Pay 6 euro.", 7]]);
  assert.deepEqual(onPays("Pay 7 dollars. Pay 6 euro. Pay 6 euro more."), [["Pay 7 dollars.", 0], ["Pay 6 euro.", 15]]);
});
