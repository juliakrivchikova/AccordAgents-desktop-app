import assert from "node:assert/strict";
import test from "node:test";
import { checklistDropMove, checklistOrderAfterDrop } from "./taskChecklist";

const ids = ["a", "b", "c", "d"];

test("a drop is named by the item it lands next to, and none that leaves the item where it is", () => {
  assert.deepEqual(checklistDropMove(ids, "d", 0), { item: "d", before: "a" });
  assert.deepEqual(checklistDropMove(ids, "a", 2), { item: "a", before: "c" });
  assert.deepEqual(checklistDropMove(ids, "a", 4), { item: "a", after: "d" });
  assert.equal(checklistDropMove(ids, "b", 1), undefined, "the gap above itself");
  assert.equal(checklistDropMove(ids, "b", 2), undefined, "the gap below itself");
  assert.equal(checklistDropMove(ids, "d", 4), undefined, "the end, already last");
  assert.equal(checklistDropMove(ids, "x", 1), undefined);
  assert.equal(checklistDropMove(ids, "a", 5), undefined);
  assert.equal(checklistDropMove(ids, "a", 1.5), undefined);
});

test("the order a drop leaves matches the move it asks for", () => {
  for (const id of ids) {
    for (let gap = 0; gap <= ids.length; gap += 1) {
      const move = checklistDropMove(ids, id, gap);
      const after = checklistOrderAfterDrop(ids, id, gap);
      assert.deepEqual([...after].sort(), [...ids].sort());
      if (!move) {
        assert.deepEqual(after, ids);
        continue;
      }
      const next = "before" in move ? move.before : move.after;
      const at = after.indexOf(id);
      assert.equal(after[at + ("before" in move ? 1 : -1)], next, `${id} to gap ${gap}`);
    }
  }
});
