import assert from "node:assert/strict";
import test from "node:test";

import {
  applyProjectTreeChange,
  compareProjectTreeEntries,
  diffProjectTreeEntries,
  normalizeProjectRelativePath,
  projectFileQuery,
  projectFolderMarks,
  projectPathStatus
} from "./projectTree";
import type { ProjectTreeEntry } from "./types";

const file = (name: string): ProjectTreeEntry => ({ name, kind: "file" });
const dir = (name: string): ProjectTreeEntry => ({ name, kind: "dir" });

test("folders come first, then files, each in natural, case-insensitive order", () => {
  const sorted = [file("file10.ts"), file("File2.ts"), dir("src"), file("a.md"), { name: "lib", kind: "dir-link" } as const, dir("Docs")]
    .sort(compareProjectTreeEntries)
    .map((entry) => entry.name);
  assert.deepEqual(sorted, ["Docs", "lib", "src", "a.md", "File2.ts", "file10.ts"]);
});

test("a change is the names removed and added; a kind change is both", () => {
  const before = [dir("a"), file("b"), file("c")];
  const after = [file("a"), file("c"), file("d")];
  assert.deepEqual(diffProjectTreeEntries(before, after), { added: [file("a"), file("d")], removed: ["a", "b"] });
});

test("a change applies in sorted order, twice is the same as once, and past a part not yet read it only counts", () => {
  const whole = applyProjectTreeChange([file("a"), file("c")], 2, { added: [file("b")], removed: ["c"], total: 2 });
  assert.deepEqual(whole.entries.map((entry) => entry.name), ["a", "b"]);
  const again = applyProjectTreeChange(whole.entries, whole.total, { added: [file("b")], removed: ["c"], total: 2 });
  assert.deepEqual(again.entries.map((entry) => entry.name), ["a", "b"]);
  // The window holds the first 2 of 3: "z" sorts after them, so it waits for "Show the next".
  const part = applyProjectTreeChange([file("a"), file("b")], 3, { added: [file("aa"), file("z")], removed: [], total: 5 });
  assert.deepEqual(part.entries.map((entry) => entry.name), ["a", "aa", "b"]);
  assert.equal(part.total, 5);
});

test("only paths inside the project pass", () => {
  assert.equal(normalizeProjectRelativePath(""), "");
  assert.equal(normalizeProjectRelativePath("./src//renderer/"), "src/renderer");
  for (const bad of ["../etc", "src/../../x", "/etc/passwd", "C:/Windows", "a\0b", 7]) {
    assert.equal(normalizeProjectRelativePath(bad), undefined, String(bad));
  }
});

test("a file search typed with Windows separators reads them as the list's on Windows only", () => {
  assert.equal(projectFileQuery("src\\utils\\math", "win32"), "src/utils/math");
  assert.equal(projectFileQuery("docs\\Заметки\\", "win32"), "docs/Заметки/");
  assert.equal(projectFileQuery("a\\b", "darwin"), "a\\b");
});

test("a file inside an untracked folder is untracked; folders above a change get its dot, modified over untracked", () => {
  const changes = { "src/a.ts": "M", "src/new/": "U", "docs/b.md": "U" } as const;
  assert.equal(projectPathStatus("src/new/deep/c.ts", changes), "U");
  assert.equal(projectPathStatus("src/a.ts", changes), "M");
  assert.equal(projectPathStatus("src/b.ts", changes), undefined);
  assert.deepEqual(Object.fromEntries(projectFolderMarks({ ...changes, "src/new/x/y.ts": "U" })), { src: "M", "src/new/x": "U", "src/new": "U", docs: "U" });
});
