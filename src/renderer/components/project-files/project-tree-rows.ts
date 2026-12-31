import {
  compareProjectTreeEntries,
  joinProjectPath,
  opensAsFolder,
  PROJECT_TREE_PAGE_SIZE,
  projectPathStatus
} from "../../../shared/projectTree";
import type {
  ProjectTreeEntryKind,
  ProjectTreeFilterMatch,
  ProjectTreeGitStatus
} from "../../../shared/types";
import type { ProjectTreeState } from "./project-tree-state";
import { type AppText, appSentence } from "../../lib/i18n";

export interface TreeEntryRow {
  type: "entry";
  key: string;
  path: string;
  /** What the row shows: a name, or a chain of folders ("src/renderer") in the filter. */
  name: string;
  depth: number;
  kind: ProjectTreeEntryKind;
  target?: string;
  open: boolean;
  /** Opened and still being read. */
  loading: boolean;
  /** Opened, and the folder could not be read for lack of permission. */
  locked: boolean;
  status?: ProjectTreeGitStatus;
  /** A closed folder with changes inside: its dot. */
  mark?: ProjectTreeGitStatus;
  ignored: boolean;
  setSize: number;
  posInSet: number;
  /** Matched characters of `name` (the filter). */
  highlight?: Array<[number, number]>;
}

export interface TreeNoteRow {
  type: "note";
  key: string;
  depth: number;
  text: string;
  tone: "quiet" | "error";
}

export interface TreeMoreRow {
  type: "more";
  key: string;
  dir: string;
  depth: number;
  left: number;
}

export type TreeRow = TreeEntryRow | TreeNoteRow | TreeMoreRow;

/** "Show the next 10,000 (32,418 left)". */
export function moreRowLabel(left: number): AppText {
  const next = Math.min(left, PROJECT_TREE_PAGE_SIZE);
  return appSentence(`Show the next ${next.toLocaleString("en-US")} (${left.toLocaleString("en-US")} left)`);
}

/** The rows on screen: the open folders' entries in order, with a note for an empty or unreadable folder. */
export function flattenProjectTree(state: ProjectTreeState): TreeRow[] {
  const rows: TreeRow[] = [];
  const changes = state.git?.repo ? state.git.changes : undefined;
  const walk = (dir: string, depth: number, ignoredAbove: boolean): void => {
    const listing = state.dirs.get(dir);
    if (!listing || listing.status !== "ok") return;
    if (listing.entries.length === 0) {
      rows.push({ type: "note", key: `${dir}\u0000empty`, depth, text: "Empty", tone: "quiet" });
      return;
    }
    listing.entries.forEach((entry, index) => {
      const path = joinProjectPath(dir, entry.name);
      const ignored = ignoredAbove || state.ignored.has(path);
      const folder = opensAsFolder(entry.kind);
      const open = folder && state.expanded.has(path);
      const child = open ? state.dirs.get(path) : undefined;
      const status = changes ? projectPathStatus(path, changes) : undefined;
      // A new folder holds only new files: closed, it shows their dot too.
      const mark = folder && !open && !ignored ? state.folderMarks.get(path) ?? (status === "U" ? "U" : undefined) : undefined;
      rows.push({
        type: "entry",
        key: path,
        path,
        name: entry.name,
        depth,
        kind: entry.kind,
        ...(entry.target !== undefined ? { target: entry.target } : {}),
        open,
        loading: open && (!child || child.status === "loading"),
        locked: child?.error?.code === "permission",
        // A folder's name is colored only when the folder itself is new.
        ...(status && (!folder || status === "U") ? { status } : {}),
        ...(mark ? { mark } : {}),
        ignored,
        setSize: listing.total,
        posInSet: index + 1
      });
      if (!open || !child) return;
      if (child.status === "error") {
        rows.push({ type: "note", key: `${path}\u0000error`, depth: depth + 1, text: child.error?.message ?? "Cannot open this folder.", tone: "error" });
      } else if (child.status === "ok") {
        walk(path, depth + 1, ignored);
      }
    });
    if (listing.entries.length < listing.total) {
      rows.push({ type: "more", key: `${dir}\u0000more`, dir, depth, left: listing.total - listing.entries.length });
    }
  };
  walk("", 0, false);
  return rows;
}

interface FilterNode {
  dirs: Map<string, FilterNode>;
  files: Array<{ name: string; path: string; ranges: Array<[number, number]> }>;
}

/** The part of a path's matched ranges that falls on [start, end), measured from start. */
function rangesWithin(ranges: Array<[number, number]>, start: number, end: number): Array<[number, number]> {
  const inside: Array<[number, number]> = [];
  for (const [from, to] of ranges) {
    const left = Math.max(from, start);
    const right = Math.min(to, end);
    if (left < right) inside.push([left - start, right - start]);
  }
  return inside;
}

/**
 * Filter results as a tree: every folder open, a chain of folders holding
 * only one folder shown as one row ("src/renderer/components"), the matched
 * characters marked in each row's name.
 */
export function flattenFilterMatches(
  matches: readonly ProjectTreeFilterMatch[],
  changes: Readonly<Record<string, ProjectTreeGitStatus>> | undefined
): TreeRow[] {
  const top: FilterNode = { dirs: new Map(), files: [] };
  for (const match of matches) {
    const parts = match.path.split("/");
    let node = top;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part);
      if (!next) {
        next = { dirs: new Map(), files: [] };
        node.dirs.set(part, next);
      }
      node = next;
    }
    node.files.push({ name: parts[parts.length - 1], path: match.path, ranges: match.ranges });
  }
  const rows: TreeRow[] = [];
  const walk = (node: FilterNode, dir: string, depth: number): void => {
    const children = [
      ...[...node.dirs.keys()].map((name) => ({ name, kind: "dir" as const })),
      ...node.files.map((file) => ({ name: file.name, kind: "file" as const }))
    ].sort(compareProjectTreeEntries);
    children.forEach((child, index) => {
      if (child.kind === "file") {
        const file = node.files.find((item) => item.name === child.name);
        if (!file) return;
        const start = file.path.length - file.name.length;
        const status = changes ? projectPathStatus(file.path, changes) : undefined;
        rows.push({
          type: "entry", key: file.path, path: file.path, name: file.name, depth, kind: "file", open: false, loading: false,
          locked: false, ...(status ? { status } : {}), ignored: false, setSize: children.length, posInSet: index + 1,
          highlight: rangesWithin(file.ranges, start, file.path.length)
        });
        return;
      }
      let name = child.name;
      let path = joinProjectPath(dir, child.name);
      let inner = node.dirs.get(child.name) as FilterNode;
      while (inner.files.length === 0 && inner.dirs.size === 1) {
        const [onlyName, only] = [...inner.dirs.entries()][0];
        name = `${name}/${onlyName}`;
        path = joinProjectPath(path, onlyName);
        inner = only;
      }
      rows.push({
        type: "entry", key: path, path, name, depth, kind: "dir", open: true, loading: false, locked: false,
        ignored: false, setSize: children.length, posInSet: index + 1
      });
      walk(inner, path, depth + 1);
    });
  };
  walk(top, "", 0);
  return rows;
}
