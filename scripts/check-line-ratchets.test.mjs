import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isTestFile, measureLineRatchets } from "./check-line-ratchets.mjs";

const lines = (count) => Array.from({ length: count }, (_, index) => `line ${index}\n`).join("");

function measureFixture(parents, { ceiling, ratio = 1, prodLines = 10, testLines = 2, extra = {} }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "line-ratchets-"));
  try {
    const root = path.join(base, ...parents);
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(root, "src/area"), { recursive: true });
    const subsystems = { "src/area": ceiling, ...extra };
    fs.writeFileSync(path.join(root, "scripts/line-ratchets.json"), JSON.stringify({ maxTestToProdRatio: ratio, subsystems }));
    if (prodLines > 0) fs.writeFileSync(path.join(root, "src/area/code.ts"), lines(prodLines));
    fs.writeFileSync(path.join(root, "src/area/code.test.ts"), lines(testLines));
    return measureLineRatchets(root);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test("a count equal to the ceiling passes, one above fails", () => {
  assert.deepEqual(measureFixture(["repo"], { ceiling: 10 }).failures, []);
  const failures = measureFixture(["repo"], { ceiling: 9 }).failures;
  assert.match(failures.join("\n"), /src\/area: 10 prod lines exceeds ratchet ceiling 9 \(\+1\)/);
});

test("a test share above the cap fails", () => {
  assert.match(measureFixture(["repo"], { ceiling: 10, ratio: 0.1, testLines: 5 }).failures.join("\n"), /test-to-prod ratio/);
});

test("an empty measurement is an error, for the repository and for a configured subsystem", () => {
  const empty = measureFixture(["repo"], { ceiling: 10, prodLines: 0 }).failures.join("\n");
  assert.match(empty, /measured 0 production lines under src/);
  assert.match(empty, /src\/area: measured 0 production lines/);
  const missing = measureFixture(["repo"], { ceiling: 10, extra: { "src/gone": 10 } }).failures;
  assert.deepEqual(missing, ["src/gone: measured 0 production lines (missing directory or misclassified files)"]);
});

test("a clone inside a directory named test measures the same as anywhere else", () => {
  const elsewhere = measureFixture(["repo"], { ceiling: 10 });
  const inside = measureFixture(["test", "nested", "repo"], { ceiling: 10 });
  assert.deepEqual([inside.totalProd, inside.totalTest, inside.failures], [elsewhere.totalProd, elsewhere.totalTest, []]);
  assert.equal(measureFixture(["test", "repo"], { ceiling: 9 }).failures.length, 1);
});

test("test files are recognized from relative paths with either separator", () => {
  for (const file of ["src/a/b.test.ts", "src\\a\\b.test.ts", "src/test/h.ts", "src\\test\\h.ts"]) assert.equal(isTestFile(file), true);
  for (const file of ["src/a/b.ts", "src/latest/b.ts"]) assert.equal(isTestFile(file), false);
});
