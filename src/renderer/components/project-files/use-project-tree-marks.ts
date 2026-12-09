import { useCallback, useEffect, useMemo, useRef, type Dispatch } from "react";

import { projectPathParent, sortsAsFolder } from "../../../shared/projectTree";
import type { ProjectTreeEntry } from "../../../shared/types";
import type { ProjectTreeAction, ProjectTreeState } from "./project-tree-state";

function underIgnored(dir: string, ignored: ReadonlySet<string>): boolean {
  for (let path = dir; path; path = projectPathParent(path)) {
    if (ignored.has(path)) return true;
  }
  return false;
}

/** A folder's entries as git is asked about them: a folder's name ends in "/". */
function ignoreNames(entries: readonly ProjectTreeEntry[]): string[] {
  return entries.map((entry) => (sortsAsFolder(entry.kind) ? `${entry.name}/` : entry.name));
}

/**
 * git's marks for the tree: the status of changed files and the branch,
 * asked once the first rows are on screen and again after changes (one
 * request at a time), and which entries of each read folder git ignores.
 * Nothing is asked under an ignored folder or outside a repository.
 */
export function useProjectTreeMarks(
  conversationId: string,
  state: ProjectTreeState,
  dispatch: Dispatch<ProjectTreeAction>
): { refreshGit: () => void; checkIgnored: (dir: string, entries: readonly ProjectTreeEntry[]) => void } {
  const run = useRef({ running: false, again: false, alive: true });
  const asked = useRef(new Set<string>());
  // Asked before git's status comes back (main checks the repository itself), so ignored folders
  // dim with the first marks on a big repository too; not once git says there is no repository.
  const maybeRepo = state.git?.repo !== false;
  const rootShown = state.dirs.get("")?.status === "ok";
  const rootRef = useRef(state.root);
  rootRef.current = state.root;
  const seen = useRef({ maybeRepo, ignored: state.ignored });
  seen.current = { maybeRepo, ignored: state.ignored };

  useEffect(() => {
    const current = run.current;
    current.alive = true;
    return () => { current.alive = false; };
  }, []);

  const refreshGit = useCallback(() => {
    const current = run.current;
    if (current.running) {
      current.again = true;
      return;
    }
    current.running = true;
    void window.consensus.readProjectTreeGit(conversationId).then((git) => {
      if (current.alive && git.root === rootRef.current) dispatch({ type: "git", git });
    }, () => undefined).finally(() => {
      current.running = false;
      if (current.again && current.alive) {
        current.again = false;
        refreshGit();
      }
    });
  }, [conversationId, dispatch]);

  // Never before the first rows: they come from one folder read, git takes tens of milliseconds more.
  useEffect(() => {
    if (!rootShown) return;
    const frame = window.requestAnimationFrame(() => refreshGit());
    return () => window.cancelAnimationFrame(frame);
  }, [rootShown, refreshGit]);

  const askIgnored = useCallback((dir: string, names: string[]): Promise<void> => (
    window.consensus.readProjectTreeIgnored({ conversationId, dir, names }).then((ignored) => {
      if (run.current.alive) dispatch({ type: "ignored", dir, checked: names, ignored });
    }, () => undefined)
  ), [conversationId, dispatch]);

  /** Entries that came in a change: only they are asked about. */
  const checkIgnored = useCallback((dir: string, entries: readonly ProjectTreeEntry[]) => {
    const names = ignoreNames(entries);
    if (names.length && seen.current.maybeRepo && !underIgnored(dir, seen.current.ignored)) void askIgnored(dir, names);
  }, [askIgnored]);

  useEffect(() => {
    if (!maybeRepo) return;
    for (const [dir, listing] of state.dirs) {
      if (listing.status !== "ok" || state.ignoreChecked.has(dir) || asked.current.has(dir)) continue;
      if (underIgnored(dir, state.ignored)) continue;
      asked.current.add(dir);
      void askIgnored(dir, ignoreNames(listing.entries)).finally(() => asked.current.delete(dir));
    }
  }, [maybeRepo, state.dirs, state.ignoreChecked, state.ignored, askIgnored]);

  return useMemo(() => ({ refreshGit, checkIgnored }), [refreshGit, checkIgnored]);
}
