import assert from "node:assert/strict";
import test from "node:test";
import { refusalOf } from "./picked-files";

const MB = 1024 * 1024;
const held = (...sizes: number[]) => sizes.map((size) => ({ dataBase64: Buffer.alloc(size).toString("base64") }));

test("a message takes ten files of 4 MB each and 8 MB together, to the byte", () => {
  const cases: Array<[string, Parameters<typeof refusalOf>, boolean]> = [
    ["the largest file twice", [4 * MB, held(4 * MB)], false],
    ["one byte more in the file", [4 * MB + 1, []], true],
    ["one byte more together", [4 * MB, held(4 * MB, 1)], true],
    ["the tenth file", [0, held(...Array<number>(9).fill(0))], false],
    ["the eleventh", [0, held(...Array<number>(10).fill(0))], true]
  ];
  for (const [name, args, isRefused] of cases) assert.equal(refusalOf(...args) !== undefined, isRefused, name);
});
