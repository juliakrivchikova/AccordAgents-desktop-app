import assert from "node:assert/strict";
import test from "node:test";
import { jsonDelta, withJsonDelta } from "./jsonDelta";

/** The same every run. */
function random(seed: number): (most: number) => number {
  let state = seed;
  return (most) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % most;
  };
}

test("what a delta makes of the value before reads the same as the one after, its fields in order", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const pick = random(seed);
    const make = (depth: number): unknown => {
      const kind = pick(depth > 3 ? 4 : 7);
      if (kind === 0) return pick(5);
      if (kind === 1) return null;
      if (kind < 4) return ["", "слово", "a \"quoted\" \\ text", "слово и 😀 ещё", "a \"quoted\" \\ longer text"][pick(5)];
      if (kind === 4) return Array.from({ length: pick(5) }, () => make(depth + 1));
      return Object.fromEntries(Array.from({ length: pick(6) }, () => [["id", "a", "b", "c", "d"][pick(5)], make(depth + 1)]));
    };
    const change = (value: unknown): unknown => {
      if (pick(4) === 0) return make(2);
      if (Array.isArray(value)) return value.filter(() => pick(5) > 0).map((row) => (pick(3) === 0 ? change(row) : row)).concat(pick(3) === 0 ? [make(2)] : []);
      if (value === null || typeof value !== "object") return value;
      const entries = Object.entries(value).filter(() => pick(6) > 0).map(([key, one]) => [key, pick(3) === 0 ? change(one) : one]);
      return Object.fromEntries(pick(4) === 0 ? entries.reverse() : entries);
    };
    const before = make(0);
    const after = change(before);
    const delta = JSON.parse(JSON.stringify(jsonDelta(before, after)));
    assert.equal(JSON.stringify(withJsonDelta(before, delta)), JSON.stringify(after), `seed ${seed}`);
  }
});

test("rows that moved in the text are told by what changed in them", () => {
  const rows = Array.from({ length: 30 }, (_, index) => ({ id: `lock-${index}`, passage: { from: index * 100, to: index * 100 + 80, quote: "слово ".repeat(200) } }));
  const moved = rows.map((row) => ({ ...row, passage: { ...row.passage, from: row.passage.from + 9, to: row.passage.to + 9 } }));
  assert.ok(JSON.stringify(jsonDelta(rows, moved)).length < JSON.stringify(moved).length / 10);
  assert.equal(jsonDelta(rows, structuredClone(rows)), 0);
});
