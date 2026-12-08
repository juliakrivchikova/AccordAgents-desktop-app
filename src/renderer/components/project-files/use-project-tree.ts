import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { PROJECT_TREE_PAGE_SIZE } from "../../../shared/projectTree";
import type { ProjectTreeListing } from "../../../shared/types";
import { cleanIpcError } from "../../lib/ipc-error";
import { readPersistedTree, writePersistedTree } from "./project-tree-persist";
import { flattenProjectTree, type TreeRow } from "./project-tree-rows";
import {
  EMPTY_PROJECT_TREE,
  foldersAbove,
  foldersGoneWith,
  loadedDirsUnder,
  projectTreeReducer,
  reconcileOpenFolders,
  type ProjectTreeAction,
  type ProjectTreeState
} from "./project-tree-state";
import { useProjectTreeMarks } from "./use-project-tree-marks";

const PERSIST_DELAY_MS = 500;

export interface ProjectTreeReveal {
  path: string;
  seq: number;
}

export interface ProjectTree {
  state: ProjectTreeState;
  rows: TreeRow[];
  /** Nothing of the project folder has come yet. */
  rootLoading: boolean;
  /** Every folder that was open when the tree was left is read again (the scroll can go back). */
  settled: boolean;
  /** Where the list is scrolled (from the last time, at first); the list keeps it current. */
  scrollTop: React.MutableRefObject<number>;
  /** A row to bring into view and select (Show in project files), until the list has done it. */
  reveal?: ProjectTreeReveal;
  revealDone: (seq: number) => void;
  /** The list was scrolled: where it is goes with the tree's other state. */
  scrolled: () => void;
  toggle: (path: string) => void;
  collapseAll: () => void;
  select: (path: string | undefined) => void;
  loadMore: (dir: string) => void;
  revealPath: (path: string) => void;
  retry: () => void;
}

function failure(dir: string, error: unknown): ProjectTreeListing {
  return { ok: false, dir, error: "not-found", message: (error instanceof Error && cleanIpcError(error)) || "Could not read this folder." };
}

/**
 * The project tree of a chat: its folders read as they are opened and watched
 * while open, git's marks after the first rows, and the open folders, scroll
 * and selection kept for the project. Everything main holds for it is let go
 * when the tree goes away.
 */
export function useProjectTree(conversationId: string): ProjectTree {
  const [state, dispatch] = useReducer(projectTreeReducer, EMPTY_PROJECT_TREE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const scrollTop = useRef(0);
  const [reveal, setReveal] = useState<ProjectTreeReveal>();
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);
  /** The read each opening folder waits for; an answer to any other read lets its watch go. */
  const opening = useRef(new Map<string, number>());
  const openSeq = useRef(0);
  const revealSeq = useRef(0);

  const persist = useCallback(() => {
    const current = stateRef.current;
    if (!current.root || current.rootError) return;
    writePersistedTree(current.root, {
      expanded: [...current.expanded],
      scrollTop: scrollTop.current,
      ...(current.selected ? { selected: current.selected } : {})
    });
  }, []);
  const persistTimer = useRef<number>();
  const persistSoon = useCallback(() => {
    window.clearTimeout(persistTimer.current);
    persistTimer.current = window.setTimeout(persist, PERSIST_DELAY_MS);
  }, [persist]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // The project folder, watched while the tree is here; the tree as it was left comes back with it.
  useEffect(() => {
    let cancelled = false;
    let root: string | undefined;
    void window.consensus.listProjectTree({ conversationId, dir: "", watch: true }).then((listing) => {
      if (cancelled) {
        if (listing.ok) void window.consensus.closeProjectTreeFolder({ root: listing.root, dir: "" });
        return;
      }
      if (listing.ok) root = listing.root;
      dispatch({ type: "listed", listing });
      const saved = listing.ok ? readPersistedTree(listing.root) : undefined;
      if (saved) {
        dispatch({ type: "restore", expanded: saved.expanded, ...(saved.selected ? { selected: saved.selected } : {}) });
        scrollTop.current = saved.scrollTop;
      }
    }, (error: unknown) => {
      if (!cancelled) dispatch({ type: "listed", listing: failure("", error) });
    });
    return () => {
      cancelled = true;
      if (!root) return;
      persist();
      opening.current.clear();
      void window.consensus.closeProjectTree(root);
    };
  }, [conversationId, attempt, persist]);

  const openFolder = useCallback((dir: string) => {
    const seq = ++openSeq.current;
    opening.current.set(dir, seq);
    dispatch({ type: "loading", dir });
    const settle = (listing: ProjectTreeListing): void => {
      if (!mounted.current || opening.current.get(dir) !== seq) {
        // Closed (or opened again) while it was being read: this read's watch is not needed.
        if (listing.ok) void window.consensus.closeProjectTreeFolder({ root: listing.root, dir });
        return;
      }
      opening.current.delete(dir);
      dispatch({ type: "listed", listing });
    };
    void window.consensus.listProjectTree({ conversationId, dir, watch: true }).then(settle, (error: unknown) => settle(failure(dir, error)));
  }, [conversationId]);

  // Open folders whose folder is read get read; open ones no longer there stop being open.
  const pending = useMemo(() => reconcileOpenFolders(state), [state.expanded, state.dirs]);
  useEffect(() => {
    for (const dir of pending.forget) dispatch({ type: "forget", dir });
    for (const dir of pending.open) openFolder(dir);
  }, [pending, openFolder]);

  const marks = useProjectTreeMarks(conversationId, state, dispatch);

  /** Lets go of these folders that main holds open for the tree. */
  const release = useCallback((current: ProjectTreeState, dirs: readonly string[]) => {
    for (const path of dirs) {
      const listing = current.dirs.get(path);
      if (opening.current.delete(path) || listing?.status !== "ok" || !current.root) continue;
      void window.consensus.closeProjectTreeFolder({ root: current.root, dir: path });
    }
  }, []);

  useEffect(() => window.consensus.onProjectTreeChanged((event) => {
    const current = stateRef.current;
    if (event.root !== current.root) return;
    if (event.kind === "git") {
      marks.refreshGit();
      return;
    }
    // An open folder removed (rm -rf, a checkout) is let go: one made again under its name is watched afresh.
    release(current, foldersGoneWith(current, event));
    dispatch({ type: "changed", event });
    if (event.added.length) marks.checkIgnored(event.dir, event.added);
  }), [marks, release]);

  // Back in the window: folders are read again in case the system dropped an event.
  useEffect(() => {
    const onFocus = (): void => void window.consensus.refreshProjectTree(conversationId).catch(() => undefined);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [conversationId]);

  useEffect(() => {
    if (state.root) persistSoon();
  }, [state.root, state.expanded, state.selected, persistSoon]);

  // The window going away (reload, quit) keeps where the tree was scrolled a moment ago.
  useEffect(() => {
    const flush = (): void => {
      window.clearTimeout(persistTimer.current);
      persist();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(persistTimer.current);
    };
  }, [persist]);

  const toggle = useCallback((path: string) => {
    const current = stateRef.current;
    if (current.expanded.has(path)) {
      release(current, loadedDirsUnder(current, path));
      dispatch({ type: "collapse", dir: path });
    } else {
      dispatch({ type: "expand", dir: path });
    }
  }, [release]);

  const collapseAll = useCallback(() => {
    release(stateRef.current, loadedDirsUnder(stateRef.current, ""));
    dispatch({ type: "collapse-all" });
  }, [release]);

  /** Only the next part is asked for: the entries before it are here already. */
  const loadMore = useCallback((dir: string) => {
    const listing = stateRef.current.dirs.get(dir);
    if (!listing || listing.status !== "ok") return;
    const offset = listing.entries.length;
    void window.consensus.listProjectTree({ conversationId, dir, offset, limit: PROJECT_TREE_PAGE_SIZE }).then((next) => {
      if (!mounted.current || !next.ok || stateRef.current.dirs.get(dir)?.status !== "ok") return;
      dispatch({ type: "more", dir, entries: next.entries, total: next.total });
      marks.checkIgnored(dir, next.entries);
    }, () => undefined);
  }, [conversationId, marks]);

  const select = useCallback((path: string | undefined) => dispatch({ type: "select", path }), []);

  const revealPath = useCallback((path: string) => {
    for (const dir of foldersAbove(path)) dispatch({ type: "expand", dir } satisfies ProjectTreeAction);
    dispatch({ type: "select", path });
    setReveal({ path, seq: ++revealSeq.current });
  }, []);
  // Done once: a list shown again later (Back from a file) does not jump to it again.
  const revealDone = useCallback((seq: number) => setReveal((current) => (current?.seq === seq ? undefined : current)), []);

  // Not on a selection change: the list passes selection to the rows itself, so moving it redraws two rows.
  const rows = useMemo(() => flattenProjectTree(state), [state.dirs, state.expanded, state.git, state.folderMarks, state.ignored]);
  const loading = useMemo(() => [...state.dirs.values()].some((listing) => listing.status === "loading"), [state.dirs]);

  return {
    state,
    rows,
    rootLoading: !state.dirs.has("") && !state.rootError,
    settled: state.dirs.get("")?.status === "ok" && !loading && pending.open.length === 0,
    scrollTop,
    reveal,
    revealDone,
    scrolled: persistSoon,
    toggle,
    collapseAll,
    select,
    loadMore,
    revealPath,
    retry: useCallback(() => setAttempt((value) => value + 1), [])
  };
}
