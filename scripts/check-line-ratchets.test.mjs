import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isTestFile, measureLineRatchets } from "./check-line-ratchets.mjs";

const lines = (count) => Array.from({ length: count }, (_, index) => `line ${index}\n`).join("");

function measureFixture(parents, { ratio = 1, prodLines = 10, testLines = 2 } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "line-ratchets-"));
  try {
    const root = path.join(base, ...parents);
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(root, "src/area"), { recursive: true });
    fs.writeFileSync(path.join(root, "scripts/line-ratchets.json"), JSON.stringify({ maxTestToProdRatio: ratio }));
    if (prodLines > 0) fs.writeFileSync(path.join(root, "src/area/code.ts"), lines(prodLines));
    fs.writeFileSync(path.join(root, "src/area/code.test.ts"), lines(testLines));
    return measureLineRatchets(root);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test("a test share equal to the cap passes, one above fails", () => {
  assert.deepEqual(measureFixture(["repo"], { ratio: 0.5, testLines: 5 }).failures, []);
  assert.match(measureFixture(["repo"], { ratio: 0.1, testLines: 5 }).failures.join("\n"), /test-to-prod ratio/);
});

test("an empty measurement is an error", () => {
  assert.match(measureFixture(["repo"], { prodLines: 0 }).failures.join("\n"), /measured 0 production lines under src/);
});

test("a clone inside a directory named test measures the same as anywhere else", () => {
  const elsewhere = measureFixture(["repo"]);
  const inside = measureFixture(["test", "nested", "repo"]);
  assert.deepEqual([inside.totalProd, inside.totalTest, inside.failures], [elsewhere.totalProd, elsewhere.totalTest, []]);
  assert.equal(measureFixture(["test", "repo"], { ratio: 0.1 }).failures.length, 1);
});

test("test files are recognized from relative paths with either separator", () => {
  for (const file of ["src/a/b.test.ts", "src\\a\\b.test.ts", "src/test/h.ts", "src\\test\\h.ts"]) assert.equal(isTestFile(file), true);
  for (const file of ["src/a/b.ts", "src/latest/b.ts"]) assert.equal(isTestFile(file), false);
});
