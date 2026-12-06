import assert from "node:assert/strict";
import test from "node:test";

import { reviewRowLimits } from "./file-changes-panel";
import { limitPatchRows, type PatchRow } from "./recorded-patch-view";

test("Review opens files until a screen of rows shows, cuts the file where they run out and folds the rest", () => {
  // The approved mockup: 16 rows in full, then 7 of 24 and "17 more lines", the rest folded.
  assert.deepEqual(reviewRowLimits([16, 24, 11, 45]), [23, 7, null, null]);
});

test("a file without lines (a picture) takes none of the rows", () => {
  assert.deepEqual(reviewRowLimits([0, 30, 5]), [23, 23, null]);
});

const rows = (count: number): PatchRow[] => Array.from({ length: count }, (_, index) => ({ kind: "ctx", oldNumber: index + 1, newNumber: index + 1, text: "" }));

test("a long change shows its first rows across hunks and counts the rest", () => {
  const cut = limitPatchRows([rows(3), rows(4), rows(2)], 5);
  assert.deepEqual(cut.hunks.map((hunk) => hunk.length), [3, 2]);
  assert.equal(cut.hidden, 4);
  assert.equal(limitPatchRows([rows(3), rows(4)], 7).hidden, 0, "a change that fits shows whole");
  assert.equal(limitPatchRows([rows(3), rows(4)], undefined).hunks.flat().length, 7);
});
