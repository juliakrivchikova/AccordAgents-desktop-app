import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectTreeEntry, ProjectTreeListing } from "../../../shared/types";
import { flattenFilterMatches, flattenProjectTree, type TreeRow } from "./project-tree-rows";
import {
  EMPTY_PROJECT_TREE,
  foldersGoneWith,
  projectTreeReducer,
  reconcileOpenFolders,
  type ProjectTreeAction,
  type ProjectTreeState
} from "./project-tree-state";

const dir = (name: string): ProjectTreeEntry => ({ name, kind: "dir" });
const file = (name: string): ProjectTreeEntry => ({ name, kind: "file" });

function listed(dirPath: string, entries: ProjectTreeEntry[], total = entries.length): ProjectTreeAction {
  const listing: ProjectTreeListing = { ok: true, root: "/p", dir: dirPath, entries, total };
  return { type: "listed", listing };
}

function apply(actions: ProjectTreeAction[], from: ProjectTreeState = EMPTY_PROJECT_TREE): ProjectTreeState {
  return actions.reduce(projectTreeReducer, from);
}

function shape(rows: TreeRow[]): string[] {
  return rows.map((row) => {
    const pad = "  ".repeat(row.depth);
    if (row.type === "note") return `${pad}(${row.text})`;
    if (row.type === "more") return `${pad}[${row.left} more]`;
    const marks = [row.open ? "open" : "", row.status ?? "", row.mark ? `dot ${row.mark}` : "", row.ignored ? "ignored" : "", row.loading ? "loading" : ""].filter(Boolean);
    return `${pad}${row.name}${marks.length ? ` <${marks.join(" ")}>` : ""}`;
  });
}

test("visible rows: open folders' entries under them, notes for empty and unreadable folders, the rest of a big folder, git's marks", () => {
  const state = apply([
    listed("", [dir("dist"), dir("empty"), dir("locked"), dir("src"), file("a.md")]),
    { type: "expand", dir: "src" }, listed("src", [dir("fresh"), dir("ui"), file("b.ts"), file("c.ts")], 12000),
    { type: "expand", dir: "empty" }, listed("empty", []),
    { type: "expand", dir: "locked" },
    { type: "listed", listing: { ok: false, root: "/p", dir: "locked", error: "permission", message: "Cannot open: permission denied." } },
    { type: "expand", dir: "dist" }, { type: "loading", dir: "dist" },
    { type: "git", git: { root: "/p", repo: true, changes: { "src/b.ts": "M", "src/ui/new.ts": "U", "src/fresh/": "U" } } },
    { type: "ignored", dir: "", checked: ["dist/", "empty/", "locked/", "src/", "a.md"], ignored: ["dist/"] }
  ]);
  assert.deepEqual(shape(flattenProjectTree(state)), [
    "dist <open ignored loading>",
    "empty <open>",
    "  (Empty)",
    "locked <open>",
    "  (Cannot open: permission denied.)",
    "src <open>",
    "  fresh <U dot U>",
    "  ui <dot U>",
    "  b.ts <M>",
    "  c.ts",
    "  [11996 more]",
    "a.md"
  ]);
});

test("opening is reconciled: a folder opens once its folder is read, one no longer there stops being open, a closed folder keeps what was open in it", () => {
  let state = apply([listed("", [dir("src"), file("a.md")]), { type: "restore", expanded: ["src", "src/ui", "gone"] }]);
  assert.deepEqual(reconcileOpenFolders(state), { open: ["src"], forget: ["gone"] });
  state = apply([{ type: "forget", dir: "gone" }, { type: "loading", dir: "src" }, listed("src", [dir("ui")])], state);
  assert.deepEqual(reconcileOpenFolders(state), { open: ["src/ui"], forget: [] });
  state = apply([{ type: "collapse", dir: "src" }], state);
  assert.deepEqual([[...state.expanded], [...state.dirs.keys()]], [["src/ui"], [""]]);
  assert.deepEqual(reconcileOpenFolders(state), { open: [], forget: [] });
});

test("a folder removed or renamed on disk closes with what was open in it; the selection under it goes", () => {
  const before = apply([
    listed("", [dir("src")]), { type: "expand", dir: "src" }, listed("src", [dir("ui")]),
    { type: "expand", dir: "src/ui" }, listed("src/ui", [dir("deep")]), { type: "expand", dir: "src/ui/deep" }, listed("src/ui/deep", []),
    { type: "ignored", dir: "src/ui", checked: ["deep/"], ignored: [] }, { type: "select", path: "src/ui/deep" }
  ]);
  const removed: ProjectTreeAction = { type: "changed", event: { kind: "folder", root: "/p", dir: "src", added: [dir("view")], removed: ["ui"], total: 1 } };
  // What main holds open for them is let go with them.
  assert.deepEqual(foldersGoneWith(before, removed.event), ["src/ui", "src/ui/deep"]);
  const state = apply([removed], before);
  assert.deepEqual([[...state.expanded], [...state.dirs.keys()], state.selected, [...state.ignoreChecked]], [["src"], ["", "src"], undefined, []]);
  assert.deepEqual(shape(flattenProjectTree(state)), ["src <open>", "  view"]);
  // Removed and made again (a build's dist): it stays open, is read afresh, and git is asked about it again.
  const remade: ProjectTreeAction = { type: "changed", event: { kind: "folder", root: "/p", dir: "src", added: [dir("ui")], removed: ["ui"], total: 1 } };
  assert.deepEqual(foldersGoneWith(before, remade.event), ["src/ui", "src/ui/deep"]);
  const again = apply([remade], before);
  assert.deepEqual([[...again.dirs.keys()], reconcileOpenFolders(again).open, again.ignoreChecked.has("src/ui")], [["", "src"], ["src/ui"], false]);
});

test("the next part of a big folder joins what is there, without what a change put in meanwhile", () => {
  const state = apply([
    listed("", [file("a"), file("b")], 4),
    { type: "changed", event: { kind: "folder", root: "/p", dir: "", added: [file("a2")], removed: [], total: 5 } },
    { type: "more", dir: "", entries: [file("b"), file("c"), file("d")], total: 5 }
  ]);
  const listing = state.dirs.get("");
  assert.deepEqual([listing?.entries.map((entry) => entry.name), listing?.total], [["a", "a2", "b", "c", "d"], 5]);
});

test("filter results: a tree with single-folder chains in one row and the match marked in each name", () => {
  const rows = flattenFilterMatches([
    { path: "src/renderer/components/files/file-panel.tsx", ranges: [[35, 40]] },
    { path: "src/renderer/components/files/file-panel-body.tsx", ranges: [[35, 40]] },
    { path: "src/renderer/styles/file-panel.css", ranges: [[25, 30]] },
    { path: "docs/side-panel.md", ranges: [[10, 15]] }
  ], { "src/renderer/styles/file-panel.css": "M" });
  assert.deepEqual(rows.map((row) => row.type === "entry" ? [row.depth, row.name, row.highlight ?? null, row.status ?? null] : []), [
    [0, "docs", null, null],
    [1, "side-panel.md", [[5, 10]], null],
    [0, "src/renderer", null, null],
    [1, "components/files", null, null],
    [2, "file-panel-body.tsx", [[5, 10]], null],
    [2, "file-panel.tsx", [[5, 10]], null],
    [1, "styles", null, null],
    [2, "file-panel.css", [[5, 10]], "M"]
  ]);
});
