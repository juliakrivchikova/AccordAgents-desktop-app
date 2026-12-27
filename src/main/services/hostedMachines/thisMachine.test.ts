import assert from "node:assert/strict";
import test from "node:test";
import { supportsLimaVz } from "./thisMachine";

test("virtual machines need macOS 13.5 (Darwin 22.6) or later", () => {
  assert.equal(supportsLimaVz("22.5.0"), false, "macOS 13.4");
  assert.equal(supportsLimaVz("22.6.0"), true, "macOS 13.5");
  assert.equal(supportsLimaVz("25.6.0"), true, "macOS 26");
  assert.equal(supportsLimaVz("21.6.0"), false, "macOS 12");
  assert.equal(supportsLimaVz(""), false);
});
