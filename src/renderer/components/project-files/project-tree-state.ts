import {
  applyProjectTreeChange,
  compareProjectTreeEntries,
  joinProjectPath,
  opensAsFolder,
  projectFolderMarks,
  projectPathName,
  projectPathParent
} from "../../../shared/projectTree";
import type {
  ProjectTreeChangedEvent,
  ProjectTreeEntry,
  ProjectTreeGitState,
  ProjectTreeGitStatus,
  ProjectTreeListError,
  ProjectTreeListing
} from "../../../shared/types";
import { t } from "@/renderer/lib/i18n";

/** One folder as the window holds it: its first entries in order, out of `total`. */
export interface DirListing {
  status: "loading" | "ok" | "error";
  entries: ProjectTreeEntry[];
  total: number;
  error?: { code: ProjectTreeListError; message: string };
}

/**
 * The project tree of one chat's project, normalized: folders by path, the
 * open ones, git's marks and the ignored paths. The rows on screen are a
 * pure function of it (project-tree-rows.ts).
 */
export interface ProjectTreeState {
  /** The project folder's real path, once main named it. */
  root?: string;
  /** The project folder itself could not be listed. */
  rootError?: { code: ProjectTreeListError; message: string };
  dirs: ReadonlyMap<string, DirListing>;
  /** Folders open, by path; a folder inside a closed one stays here and opens with it again. */
  expanded: ReadonlySet<string>;
  git?: { repo: boolean; branch?: string; changes: Record<string, ProjectTreeGitStatus> };
  folderMarks: ReadonlyMap<string, ProjectTreeGitStatus>;
  /** Paths git ignores (everything under an ignored folder is dimmed without asking). */
  ignored: ReadonlySet<string>;
  /** Folders whose entries git was asked about. */
  ignoreChecked: ReadonlySet<string>;
  selected?: string;
}

export type ProjectTreeAction =
  | { type: "loading"; dir: string }
  | { type: "listed"; listing: ProjectTreeListing }
  /** The next part of a big folder ("Show the next"). */
  | { type: "more"; dir: string; entries: ProjectTreeEntry[]; total: number }
  | { type: "changed"; event: ProjectTreeChangedEvent }
  | { type: "expand"; dir: string }
  | { type: "collapse"; dir: string }
  | { type: "collapse-all" }
  /** An open folder that is no longer there (or no longer a folder) stops being open. */
  | { type: "forget"; dir: string }
  | { type: "git"; git: ProjectTreeGitState }
  | { type: "ignored"; dir: string; checked: string[]; ignored: string[] }
  | { type: "select"; path?: string }
  | { type: "restore"; expanded: readonly string[]; selected?: string };

export const EMPTY_PROJECT_TREE: ProjectTreeState = {
  dirs: new Map(),
  expanded: new Set(),
  folderMarks: new Map(),
  ignored: new Set(),
  ignoreChecked: new Set()
};

/** The path and every path under it. */
export function isSameOrInside(dir: string, path: string): boolean {
  return dir === "" || path === dir || path.startsWith(`${dir}/`);
}

function withoutDirsUnder(dirs: ReadonlyMap<string, DirListing>, dir: string, keepSelf: boolean): Map<string, DirListing> {
  const next = new Map<string, DirListing>();
  for (const [path, listing] of dirs) {
    if (isSameOrInside(dir, path) && !(keepSelf && path === dir)) continue;
    next.set(path, listing);
  }
  return next;
}

function withoutPathsUnder(paths: ReadonlySet<string>, dir: string, keepSelf = false): Set<string> {
  const next = new Set<string>();
  for (const path of paths) {
    if (!isSameOrInside(dir, path) || (keepSelf && path === dir)) next.add(path);
  }
  return next;
}

/** The listings under `dir` let go; git is asked about each folder again when it is read again. */
function withoutListingsUnder(
  state: Pick<ProjectTreeState, "dirs" | "ignoreChecked">,
  dir: string,
  keepSelf: boolean
): Pick<ProjectTreeState, "dirs" | "ignoreChecked"> {
  return { dirs: withoutDirsUnder(state.dirs, dir, keepSelf), ignoreChecked: withoutPathsUnder(state.ignoreChecked, dir, keepSelf) };
}

/** Folders the window holds a listing of under `dir` (itself included): each is watched until closed. */
export function loadedDirsUnder(state: ProjectTreeState, dir: string): string[] {
  return [...state.dirs.keys()].filter((path) => path !== "" && isSameOrInside(dir, path));
}

/** Folders whose listing a change takes away (removed from their folder, or the folder itself gone): main lets each go too. */
export function foldersGoneWith(state: ProjectTreeState, event: ProjectTreeChangedEvent): string[] {
  const current = state.dirs.get(event.dir);
  if (!current || current.status !== "ok" || event.root !== state.root) return [];
  if (event.gone) return loadedDirsUnder(state, event.dir);
  return event.removed.flatMap((name) => loadedDirsUnder(state, joinProjectPath(event.dir, name)));
}

function setListing(state: ProjectTreeState, dir: string, listing: DirListing): ProjectTreeState {
  const dirs = new Map(state.dirs);
  dirs.set(dir, listing);
  return { ...state, dirs };
}

function listed(state: ProjectTreeState, listing: ProjectTreeListing): ProjectTreeState {
  const dir = listing.dir;
  if (!listing.ok) {
    if (dir === "") return { ...state, rootError: { code: listing.error, message: listing.message }, ...(listing.root ? { root: listing.root } : {}) };
    return setListing(state, dir, { status: "error", entries: [], total: 0, error: { code: listing.error, message: listing.message } });
  }
  const base = dir === "" ? { ...state, root: listing.root, rootError: undefined } : state;
  return setListing(base, dir, { status: "ok", entries: listing.entries, total: listing.total });
}

function changed(state: ProjectTreeState, event: ProjectTreeChangedEvent): ProjectTreeState {
  const current = state.dirs.get(event.dir);
  if (!current || current.status !== "ok" || event.root !== state.root) return state;
  if (event.gone) {
    if (event.dir === "") return { ...state, dirs: new Map(), ignoreChecked: new Set(), rootError: { code: "root-missing", message: t("Folder not found.") } };
    // The parent's own change removes its row; nothing under it is kept.
    return { ...state, ...withoutListingsUnder(state, event.dir, false) };
  }
  const next = applyProjectTreeChange(current.entries, current.total, event);
  const dirs = new Map(state.dirs);
  dirs.set(event.dir, { status: "ok", entries: next.entries, total: next.total });
  let listings: Pick<ProjectTreeState, "dirs" | "ignoreChecked"> = { dirs, ignoreChecked: state.ignoreChecked };
  // A folder removed (or renamed: its new name is a new folder) takes what was open in it.
  for (const name of event.removed) listings = withoutListingsUnder(listings, joinProjectPath(event.dir, name), false);
  let expanded = state.expanded;
  for (const name of event.removed) {
    if (event.added.some((entry) => entry.name === name)) continue;
    expanded = withoutPathsUnder(expanded, joinProjectPath(event.dir, name));
  }
  const selected = state.selected && event.removed.some((name) => isSameOrInside(joinProjectPath(event.dir, name), state.selected ?? ""))
    && !event.added.some((entry) => joinProjectPath(event.dir, entry.name) === state.selected)
    ? undefined
    : state.selected;
  return { ...state, ...listings, expanded, selected };
}

export function projectTreeReducer(state: ProjectTreeState, action: ProjectTreeAction): ProjectTreeState {
  switch (action.type) {
    case "loading":
      return setListing(state, action.dir, { status: "loading", entries: [], total: 0 });
    case "listed":
      return listed(state, action.listing);
    case "more": {
      const current = state.dirs.get(action.dir);
      if (!current || current.status !== "ok") return state;
      // A change that came meanwhile may have put some of them in already.
      const tail = current.entries[current.entries.length - 1];
      const after = tail ? action.entries.filter((entry) => compareProjectTreeEntries(entry, tail) > 0) : action.entries;
      return setListing(state, action.dir, { status: "ok", entries: [...current.entries, ...after], total: action.total });
    }
    case "changed":
      return changed(state, action.event);
    case "expand": {
      if (state.expanded.has(action.dir)) return state;
      const expanded = new Set(state.expanded);
      expanded.add(action.dir);
      return { ...state, expanded };
    }
    case "collapse": {
      if (!state.expanded.has(action.dir)) return state;
      const expanded = new Set(state.expanded);
      expanded.delete(action.dir);
      return { ...state, expanded, ...withoutListingsUnder(state, action.dir, false) };
    }
    case "collapse-all":
      return { ...state, expanded: new Set(), ...withoutListingsUnder(state, "", true) };
    case "forget":
      return {
        ...state,
        expanded: withoutPathsUnder(state.expanded, action.dir),
        ...withoutListingsUnder(state, action.dir, false)
      };
    case "git":
      return {
        ...state,
        git: { repo: action.git.repo, ...(action.git.branch ? { branch: action.git.branch } : {}), changes: action.git.changes },
        folderMarks: projectFolderMarks(action.git.changes)
      };
    case "ignored": {
      const ignored = new Set(state.ignored);
      for (const name of action.checked) ignored.delete(joinProjectPath(action.dir, name.replace(/\/$/, "")));
      for (const name of action.ignored) ignored.add(joinProjectPath(action.dir, name.replace(/\/$/, "")));
      const ignoreChecked = new Set(state.ignoreChecked);
      ignoreChecked.add(action.dir);
      return { ...state, ignored, ignoreChecked };
    }
    case "select":
      return state.selected === action.path ? state : { ...state, selected: action.path };
    case "restore": {
      const expanded = new Set([...state.expanded, ...action.expanded]);
      return { ...state, expanded, selected: state.selected ?? action.selected };
    }
  }
}

/** Every folder that holds `path` (not the project itself), outermost first. */
export function foldersAbove(path: string): string[] {
  const folders: string[] = [];
  for (let dir = projectPathParent(path); dir; dir = projectPathParent(dir)) folders.unshift(dir);
  return folders;
}

/**
 * What the open folders still need: folders to read (open, with their folder
 * read and holding them) and folders to stop holding open (no longer there,
 * or no longer a folder). A folder in a part of its parent not read yet waits.
 */
export function reconcileOpenFolders(state: ProjectTreeState): { open: string[]; forget: string[] } {
  const open: string[] = [];
  const forget: string[] = [];
  const namesByDir = new Map<string, Map<string, ProjectTreeEntry>>();
  for (const dir of state.expanded) {
    if (state.dirs.has(dir)) continue;
    const parent = projectPathParent(dir);
    const listing = state.dirs.get(parent);
    if (!listing || listing.status !== "ok" || (parent !== "" && !state.expanded.has(parent))) continue;
    let names = namesByDir.get(parent);
    if (!names) {
      names = new Map(listing.entries.map((entry) => [entry.name, entry]));
      namesByDir.set(parent, names);
    }
    const entry = names.get(projectPathName(dir));
    if (entry && opensAsFolder(entry.kind)) open.push(dir);
    else if (entry || listing.entries.length >= listing.total) forget.push(dir);
  }
  return { open, forget };
}
