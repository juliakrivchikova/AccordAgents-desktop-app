import assert from "node:assert/strict";
import test from "node:test";
import { firstDrawn, type First } from "./list-range";

const rows = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, index) => `m${from + index}`);
const at = (index: number, key = `m${index}`): First => ({ key, index });

const RANGES: Array<{ name: string; keys: string[]; first?: First; sought?: string; expected: number }> = [
  { name: "a long chat opens with its last page", keys: rows(0, 300), expected: 220 },
  { name: "what comes below adds to it", keys: rows(0, 310), first: at(220), expected: 220 },
  { name: "what is read above it moves it", keys: rows(-80, 300), first: at(220), expected: 300 },
  { name: "a message that stood alone before the page was read does not begin it", keys: [...rows(0, 300), "hers"], first: at(0, "hers"), expected: 221 },
  { name: "a first row that went away leaves its place", keys: rows(0, 300).filter((key) => key !== "m60"), first: at(60), expected: 60 },
  { name: "the row she came for is drawn", keys: rows(0, 300), first: at(220), sought: "m10", expected: 10 },
  { name: "and everything stays drawn", keys: rows(0, 300), first: "all", expected: 0 }
];
for (const { name, keys, first, sought, expected } of RANGES) test(name, () => assert.equal(firstDrawn(keys, first, sought), expected));
