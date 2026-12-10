import type {
  ProjectTreeChangedEvent,
  ProjectTreeEntry,
  ProjectTreeEntryKind,
  ProjectTreeGitStatus
} from "./types/projectTree";

/** A folder bigger than this comes in parts of this size ("Show the next 10,000"). */
export const PROJECT_TREE_PAGE_SIZE = 10_000;
/** Filter results sent to the window. */
export const PROJECT_TREE_FILTER_LIMIT = 500;

/** Links to folders sort with folders, whether or not they open. */
export function sortsAsFolder(kind: ProjectTreeEntryKind): boolean {
  return kind === "dir" || kind === "dir-link" || kind === "loop-link" || kind === "outside-link";
}

/** Rows that expand: a folder, or a link to a folder inside the project that does not hold itself. */
export function opensAsFolder(kind: ProjectTreeEntryKind): boolean {
  return kind === "dir" || kind === "dir-link";
}

// One fixed locale: main sorts a listing and the window inserts into it, so both must agree.
const NAME_COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Folders first, then files; each in natural order ("file2" before "file10"), case-insensitive. */
export function compareProjectTreeEntries(left: ProjectTreeEntry, right: ProjectTreeEntry): number {
  const folders = Number(sortsAsFolder(right.kind)) - Number(sortsAsFolder(left.kind));
  if (folders) return folders;
  const byName = NAME_COLLATOR.compare(left.name, right.name);
  if (byName) return byName;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function sameEntry(left: ProjectTreeEntry, right: ProjectTreeEntry): boolean {
  return left.kind === right.kind && left.target === right.target;
}

/** What changed between two readings of a folder, by name. An entry whose kind or target changed is removed and added. */
export function diffProjectTreeEntries(
  previous: readonly ProjectTreeEntry[],
  next: readonly ProjectTreeEntry[]
): { added: ProjectTreeEntry[]; removed: string[] } {
  const before = new Map(previous.map((entry) => [entry.name, entry]));
  const after = new Map(next.map((entry) => [entry.name, entry]));
  const removed = previous
    .filter((entry) => {
      const now = after.get(entry.name);
      return !now || !sameEntry(entry, now);
    })
    .map((entry) => entry.name);
  const added = next.filter((entry) => {
    const was = before.get(entry.name);
    return !was || !sameEntry(entry, was);
  });
  return { added, removed };
}

/** Where an entry goes in a sorted list (after equal ones). */
function insertionIndex(entries: readonly ProjectTreeEntry[], entry: ProjectTreeEntry): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareProjectTreeEntries(entries[middle], entry) <= 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * A change on disk applied to the part of a folder the window holds: its first
 * entries in order, out of `total`. An entry added past that part is left to
 * the next "Show the next" (it is counted in the new total).
 */
export function applyProjectTreeChange(
  entries: readonly ProjectTreeEntry[],
  total: number,
  change: Pick<ProjectTreeChangedEvent, "added" | "removed" | "total">
): { entries: ProjectTreeEntry[]; total: number } {
  const complete = entries.length >= total;
  // An added name is taken out first too: the same change applied twice leaves one row.
  const removed = new Set([...change.removed, ...change.added.map((entry) => entry.name)]);
  const next = removed.size ? entries.filter((entry) => !removed.has(entry.name)) : entries.slice();
  const tail = next[next.length - 1];
  for (const entry of change.added) {
    if (!complete && tail && compareProjectTreeEntries(entry, tail) > 0) continue;
    next.splice(insertionIndex(next, entry), 0, entry);
  }
  return { entries: next, total: change.total };
}

export function joinProjectPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function projectPathParent(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? "" : path.slice(0, cut);
}

export function projectPathName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * A path relative to the project as the window may send it: "/" between
 * parts, no "..", not absolute. Empty and "." parts are dropped; "" is the
 * project itself. Undefined when it is none of that. Main still checks where
 * it really leads (links, other separators) before reading it.
 */
export function normalizeProjectRelativePath(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.includes("\0") || raw.length > 4096) return undefined;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return undefined;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return undefined;
    parts.push(part);
  }
  return parts.join("/");
}

/**
 * A search for project files in the spelling of the file list, whose paths
 * have "/" between parts. On Windows "\" separates them too, as File Explorer,
 * the CLIs and the app's own panels show paths there.
 */
export function projectFileQuery(query: string, platform: string): string {
  return platform === "win32" ? query.replace(/\\/g, "/") : query;
}

/** A path's own git status: its entry, or an untracked folder it is in. */
export function projectPathStatus(
  path: string,
  changes: Readonly<Record<string, ProjectTreeGitStatus>>
): ProjectTreeGitStatus | undefined {
  const own = changes[path] ?? changes[`${path}/`];
  if (own) return own;
  for (let dir = projectPathParent(path); dir; dir = projectPathParent(dir)) {
    if (changes[`${dir}/`] === "U") return "U";
  }
  return undefined;
}

/** Each folder holding a change, with the dot it shows: modified over untracked. */
export function projectFolderMarks(
  changes: Readonly<Record<string, ProjectTreeGitStatus>>
): Map<string, ProjectTreeGitStatus> {
  const marks = new Map<string, ProjectTreeGitStatus>();
  for (const [rawPath, status] of Object.entries(changes)) {
    const path = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
    for (let dir = projectPathParent(path); dir; dir = projectPathParent(dir)) {
      const current = marks.get(dir);
      if (current === "M" || current === status) break;
      marks.set(dir, status);
    }
  }
  return marks;
}
