import assert from "node:assert/strict";
import test from "node:test";

import { expandHomeFolder, isAnchoredFilePath } from "./localFilePath";

test("a home-folder link is anchored, so a link inside a previewed file is not joined to that file's folder", () => {
  for (const link of ["/etc/hosts", "C:/Users/me/a.md", "~", "~/a.md", "$HOME/a.md", "${HOME}/a.md"]) assert.equal(isAnchoredFilePath(link), true, link);
  for (const link of ["a.md", "./a.md", "~a.md", "~user/a.md", "$HOMER/a.md", "$TMPDIR/a.md"]) assert.equal(isAnchoredFilePath(link), false, link);
});

test("expandHomeFolder replaces only a leading home folder", () => {
  assert.equal(expandHomeFolder("~/a/b.json", "/Users/me"), "/Users/me/a/b.json");
  assert.equal(expandHomeFolder("$HOME", "/Users/me"), "/Users/me");
  assert.equal(expandHomeFolder("${HOME}/x", "/Users/me"), "/Users/me/x");
  assert.equal(expandHomeFolder("/tmp/~/x", "/Users/me"), "/tmp/~/x");
  assert.equal(expandHomeFolder("~user/x", "/Users/me"), "~user/x");
  assert.equal(expandHomeFolder("~/x", ""), "~/x");
});
