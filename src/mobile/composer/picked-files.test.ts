import assert from "node:assert/strict";
import test from "node:test";
import { refusalOf } from "./picked-files";

const MB = 1024 * 1024;
const held = (...sizes: number[]) => sizes.map((size) => ({ dataBase64: "A".repeat(Math.ceil(size * MB / 3) * 4) }));

test("a file goes with the others or is refused by the bound it breaks", () => {
  assert.equal(refusalOf(4 * MB, held(3)), undefined);
  assert.match(refusalOf(4 * MB + 1, [])!, /file can have up to 4 MB/);
  assert.match(refusalOf(3 * MB, held(3, 3))!, /8 MB together/);
  assert.match(refusalOf(0, held(...Array<number>(10).fill(0)))!, /up to 10 files/);
});
