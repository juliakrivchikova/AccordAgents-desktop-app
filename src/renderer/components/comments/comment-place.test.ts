import assert from "node:assert/strict";
import test from "node:test";

import { nearestRun, rowOfComment, type DrawnLine } from "./comment-place";

test("lines are found where their text moved to, the nearest copy of it", () => {
  const find = (lines: string[], texts: string[], near: number) => nearestRun(lines.length, (index) => lines[index]!, texts, near);
  assert.equal(find(["a", "b", "c"], ["b", "c"], 1), 1, "where they were");
  assert.equal(find(["new", "new", "a", "b", "c"], ["b", "c"], 1), 3, "moved down");
  assert.equal(find(["}", "x", "x", "}", "x"], ["}"], 4), 3, "the nearest of two that read the same");
  assert.equal(find(["a", "b"], ["b", "c"], 1), undefined, "changed since");
  assert.equal(find(["a"], ["a"], 40), 0, "the file is shorter now");
});

const rows: DrawnLine[] = [
  { old: 28, new: 32, text: "system" },
  { kind: "removed", old: 29, text: "check" },
  { old: 30, new: 33, text: "return" },
  { kind: "added", new: 34, text: "check" }
];

test("a comment stands under its own line of a change, a removed one apart from an added one of the same text", () => {
  assert.equal(rowOfComment(rows, { lines: [{ kind: "removed", old: 29, text: "check" }] }, true), 1);
  assert.equal(rowOfComment(rows, { lines: [{ kind: "added", new: 34, text: "check" }] }, true), 3);
  assert.equal(rowOfComment(rows, { lines: [{ new: 32, text: "system" }, { kind: "removed", old: 29, text: "check" }] }, true), 1, "under the last of its lines");
});

test("a comment made on the file shows on a change only where the change has those very lines", () => {
  assert.equal(rowOfComment(rows, { lines: [{ new: 33, text: "return" }] }, false), 2);
  assert.equal(rowOfComment(rows, { lines: [{ new: 80, text: "return" }] }, false), undefined, "another place that reads the same");
});
