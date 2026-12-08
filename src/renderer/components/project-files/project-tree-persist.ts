/**
 * What each project's tree keeps across closes and restarts on this device:
 * its open folders, where it was scrolled and the row selected. Kept per
 * project (its real path), not per chat: every chat of a project gets the
 * tree as it was left.
 */

const STORAGE_KEY = "accordagents.projectTree.v1";
/** Projects remembered; the one used longest ago goes first. */
export const PROJECT_TREE_REMEMBERED = 50;
/** Open folders remembered per project. */
export const PROJECT_TREE_EXPANDED_MAX = 200;

export interface PersistedProjectTree {
  expanded: string[];
  scrollTop: number;
  selected?: string;
}

function parseEntry(value: unknown): PersistedProjectTree | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const expanded = Array.isArray(record.expanded)
    ? record.expanded.filter((path): path is string => typeof path === "string" && path.length > 0).slice(0, PROJECT_TREE_EXPANDED_MAX)
    : [];
  const scrollTop = typeof record.scrollTop === "number" && Number.isFinite(record.scrollTop) && record.scrollTop > 0 ? record.scrollTop : 0;
  const selected = typeof record.selected === "string" && record.selected ? record.selected : undefined;
  return { expanded, scrollTop, ...(selected ? { selected } : {}) };
}

/** Stored text to entries in use order (oldest first); anything unreadable is dropped. */
export function parsePersistedTrees(raw: string | null): Map<string, PersistedProjectTree> {
  const result = new Map<string, PersistedProjectTree>();
  if (!raw) return result;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      if (!Array.isArray(item) || typeof item[0] !== "string" || !item[0]) continue;
      const entry = parseEntry(item[1]);
      if (!entry) continue;
      result.delete(item[0]);
      result.set(item[0], entry);
    }
  } catch {
    return new Map();
  }
  return result;
}

/** One project's tree put last (newest), the oldest dropped past the limit. */
export function withPersistedTree(
  entries: ReadonlyMap<string, PersistedProjectTree>,
  root: string,
  value: PersistedProjectTree
): Map<string, PersistedProjectTree> {
  const next = new Map(entries);
  next.delete(root);
  next.set(root, { ...value, expanded: value.expanded.slice(0, PROJECT_TREE_EXPANDED_MAX) });
  while (next.size > PROJECT_TREE_REMEMBERED) {
    const oldest = next.keys().next();
    if (oldest.done) break;
    next.delete(oldest.value);
  }
  return next;
}

export function readPersistedTree(root: string): PersistedProjectTree | undefined {
  try {
    return parsePersistedTrees(window.localStorage.getItem(STORAGE_KEY)).get(root);
  } catch {
    return undefined;
  }
}

export function writePersistedTree(root: string, value: PersistedProjectTree): void {
  try {
    const entries = withPersistedTree(parsePersistedTrees(window.localStorage.getItem(STORAGE_KEY)), root, value);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...entries.entries()]));
  } catch {
    // Storage full or unavailable: the tree opens as new next time.
  }
}
