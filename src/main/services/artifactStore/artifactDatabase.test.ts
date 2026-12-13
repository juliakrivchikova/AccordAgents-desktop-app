import assert from "node:assert/strict";
import test from "node:test";
import { withSessionPragmas } from "./artifactDatabase";

// The pragma goes in the input, never as a `-cmd`: macOS's sqlite3 3.54 runs
// nothing from standard input when `-bail` meets an SQL `-cmd`.
test("every artifact session starts with its pragma in the input, before the SQL", () => {
  assert.equal(withSessionPragmas("select 1;"), "pragma synchronous = FULL;\nselect 1;");
});
