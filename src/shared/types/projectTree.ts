import type { LocalFileOpenAction } from "./files";

/**
 * The project files tree in the chat's side panel (docs/design/project-files).
 * Every path here is relative to the chat's project folder, with "/" between
 * its parts; "" is the project folder itself. Main resolves each one inside
 * the project before it touches the disk.
 */

/** What one row is. A link says what it points to. */
export type ProjectTreeEntryKind =
  | "dir"
  | "file"
  /** A link to a folder inside the project: it opens like a folder. */
  | "dir-link"
  | "file-link"
  /** A link to a folder that holds the link (or to itself): it never opens, so there are no loops. */
  | "loop-link"
  /** A link to a folder outside the project: the tree does not go there. */
  | "outside-link"
  /** A link whose target is not there. */
  | "broken-link";

export interface ProjectTreeEntry {
  name: string;
  kind: ProjectTreeEntryKind;
  /** Where a link points, as it is written. */
  target?: string;
}

export interface ProjectTreeListRequest {
  conversationId: string;
  dir: string;
  /** How many entries to send; a folder bigger than that comes in parts. */
  limit?: number;
  /** Where the part starts: the entries before it are in the window already ("Show the next"). */
  offset?: number;
  /** Keep the folder open: watch it and send its changes until it is closed. */
  watch?: boolean;
}

export type ProjectTreeListError =
  | "no-project"
  | "root-missing"
  | "not-found"
  | "permission"
  | "not-a-folder"
  | "outside"
  | "invalid";

export type ProjectTreeListing =
  | {
    ok: true;
    /** The project folder's real path (a change event names it the same way). */
    root: string;
    dir: string;
    /** Sorted: folders first, then files, each in natural order; from the request's `offset`. */
    entries: ProjectTreeEntry[];
    /** Entries in the folder; more than `entries` when it came in part. */
    total: number;
  }
  | { ok: false; root?: string; dir: string; error: ProjectTreeListError; message: string };

/** Stops watching a folder opened with `watch` (by the root its listing named). */
export interface ProjectTreeCloseRequest {
  root: string;
  dir: string;
}

/** A watched folder changed on disk: only the difference is sent. */
export interface ProjectTreeChangedEvent {
  kind: "folder";
  root: string;
  dir: string;
  added: ProjectTreeEntry[];
  removed: string[];
  total: number;
  /** The folder itself is gone or can no longer be read. */
  gone?: boolean;
}

/** Files of the project changed, or git's own state did: its marks may be different now. */
export interface ProjectTreeGitChangedEvent {
  kind: "git";
  root: string;
}

export type ProjectTreeEvent = ProjectTreeChangedEvent | ProjectTreeGitChangedEvent;

export type ProjectTreeGitStatus = "M" | "U";

export interface ProjectTreeGitState {
  root: string;
  /** False for a folder that is not in a git repository: no marks, no dimming, no branch. */
  repo: boolean;
  branch?: string;
  /** Changed paths; an untracked folder is one entry ending in "/". */
  changes: Record<string, ProjectTreeGitStatus>;
}

export interface ProjectTreeIgnoredRequest {
  conversationId: string;
  dir: string;
  /** Entry names in that folder; a folder's name ends in "/". */
  names: string[];
}

export interface ProjectTreeFilterRequest {
  conversationId: string;
  query: string;
  limit?: number;
  /** The first query since the filter opened: the project's file list is read again first. */
  fresh?: boolean;
}

export interface ProjectTreeFilterMatch {
  path: string;
  /** Matched characters of `path`, as [start, end) pairs. */
  ranges: Array<[number, number]>;
}

export interface ProjectTreeFilterResult {
  root: string;
  query: string;
  matches: ProjectTreeFilterMatch[];
  /** Files that matched, of which the first `matches.length` are sent. */
  total: number;
  /** The folder is not a git repository: the files come from a bounded walk. */
  walked?: boolean;
  /** The walk stopped at its cap. */
  capped?: boolean;
}

/** Opens a folder of the project the OS way: in an editor, in the file manager, or shown in its parent. */
export interface OpenLocalFolderRequest {
  conversationId: string;
  /** Relative to the project; "" is the project folder. */
  path: string;
  action: LocalFileOpenAction;
}

export interface OpenLocalFolderResult {
  absolutePath: string;
}
