import assert from "node:assert/strict";
import { test } from "node:test";

import { documentText } from "./documentText";
import { lockedParts, shownPieces, viewsWith, type PieceViews, type ShownPiece } from "./foldedPieces";
import { lockablePlace } from "./lockedText";
import type { ArtifactLock } from "./types";

const CONTENT = "# Team **meeting**\n\nWe meet once a quarter.\n\nThe agenda comes a week before.\n\n## Topics\n\n- Done\n- Not done\n\n> Nothing else.\n\nLast words.";
const DOCUMENT = documentText(CONTENT);
const lock = (id: string, first: string, last: string, content = CONTENT): ArtifactLock => {
  const { text } = documentText(content);
  return { id, setAt: "2027-01-01T00:00:00.000Z", passage: lockablePlace(content, text.indexOf(first), text.indexOf(last) + last.length)! };
};
const drawn = (...locks: ArtifactLock[]) => {
  const { pieces, words } = lockedParts(DOCUMENT, locks);
  const textOf = ({ from, to }: { from: number; to: number }): string => DOCUMENT.text.slice(from, to).replace(/\n+/g, "|");
  return { pieces: pieces.map((piece) => [piece.begins, piece.paragraphs, textOf(piece)]), words: words.map((one) => [textOf(one), one.ends]) };
};

test("whole blocks fold to how they begin and how many paragraphs they have; a part of a paragraph does not fold", () => {
  assert.deepEqual(drawn(lock("a", "Team", "before.")), { pieces: [["Team meeting", 2, "Team meeting|We meet once a quarter.|The agenda comes a week before."]], words: [] });
  assert.deepEqual(drawn(lock("a", "Done", "Nothing else.")).pieces, [["Done Not done", 3, "Done|Not done|Nothing else."]], "each item of a list is one");
  assert.deepEqual(drawn(lock("a", "Topics", "Topics")).pieces, [["Topics", 0, "Topics"]], "a heading alone hides nothing");
  assert.deepEqual(drawn(lock("a", "once", "quarter.")), { pieces: [], words: [["once a quarter.", true]] });
  assert.deepEqual(drawn(lock("a", "Not done", "Not done")), { pieces: [], words: [["Not done", true]] });
});

test("a lock that begins and ends within a paragraph folds the whole ones between", () => {
  assert.deepEqual(drawn(lock("a", "once", "Last")), {
    pieces: [["The agenda comes a week before.", 4, "The agenda comes a week before.|Topics|Done|Not done|Nothing else."]],
    words: [["once a quarter.|", false], ["|Last", false]]
  });
  assert.deepEqual(drawn(lock("a", "a week", "Done")).pieces, [], "with a heading alone between them it stays in its lines");
});

test("the questions of a piece are those between its blocks, not one that stands before or after it", () => {
  const card = (id: string) => `\`\`\`decision\nid: ${id}\nquestion: ${id}?\noption: Yes\noption: No\n\`\`\``;
  const content = [card("before"), "One", card("inside"), "Two", card("after"), "Three"].join("\n\n");
  const [piece] = lockedParts(documentText(content), [lock("a", "One", "Two", content)]).pieces;
  assert.deepEqual(piece!.cards.map(({ id }) => id), ["inside"]);
});

test("a piece stays as the User left it until there is something in it to look at", () => {
  const never = () => false;
  const show = (locks: ArtifactLock[], views: PieceViews, isHeld: (id: string) => boolean = never, before?: readonly ShownPiece[], content = CONTENT): ShownPiece[] =>
    shownPieces(lockedParts(documentText(content), locks).pieces, views, ({ id }) => isHeld(id), before);
  const isOpen = (pieces: readonly ShownPiece[]): boolean[] => pieces.map((piece) => piece.isOpen);
  const [intro, topics] = [lock("intro", "Team", "before."), lock("topics", "Topics", "Nothing else.")];

  const first = show([intro, topics], {});
  assert.deepEqual(isOpen(first), [false, false], "locked just now or long ago, it is folded");
  let views = viewsWith({}, first);
  assert.equal(viewsWith(views, first), views, "nothing new is kept twice");

  views = viewsWith(views, [{ ...first[0]!, isOpen: true }]);
  const second = show([intro, topics], views, never, first);
  assert.deepEqual(second.map((piece) => [piece.isOpen, piece.hasOpened]), [[true, true], [false, false]]);
  assert.deepEqual(show([intro, topics], views).map((piece) => piece.hasOpened), [false, false], "as the paper opens, nothing has just opened");
  assert.deepEqual(isOpen(show([intro], views, never, undefined, CONTENT.replace("Last words.", "Other words."))), [true], "another version keeps it");

  const asked = show([intro, topics], views, (id) => id === "topics", second);
  assert.deepEqual(asked.map((piece) => [piece.isOpen, piece.isHeld]), [[true, false], [true, true]]);
  assert.deepEqual(isOpen(show([intro, topics], viewsWith(views, asked), never, asked)), [true, true], "answered, it does not fold by itself");

  const reworded = CONTENT.replace("Not done", "Not yet done");
  const changed = show([intro, lock("topics", "Topics", "Nothing else.", reworded)], views, never, undefined, reworded);
  assert.deepEqual(isOpen(changed), [true, true], "its text is another one");
  const known = viewsWith(views, changed);
  assert.equal(viewsWith(known, first.map((piece) => ({ ...piece, isOpen: true }))), known, "two windows on different versions do not write over each other for ever");
  const seen = viewsWith(known, changed.map((piece) => ({ ...piece, isOpen: false })));
  assert.deepEqual(isOpen(show([lock("topics", "Topics", "Nothing else.", reworded)], seen, never, changed, reworded)), [false], "once she has seen it, she folds it");

  const [head, tail] = [lock("head", "Team", "quarter."), lock("tail", "The agenda", "before.")];
  assert.deepEqual(isOpen(show([head, tail, topics], views, never, second)), [true, true, false], "what is left of an open piece stays open");
  assert.deepEqual(isOpen(show([lock("all", "Team", "Nothing else.")], views, never, second)), [false], "locked anew with more, it folds");
});
