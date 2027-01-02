import { useSyncExternalStore } from "react";

import type { OpenPaperRequest } from "../../../shared/types";
import { flushComposerDrafts, shareDrafts } from "../../app/composer-draft-store";

const NONE: ReadonlySet<string> = new Set();
let papers = NONE;
const listeners = new Set<() => void>();

function know(ids: readonly string[]): void {
  papers = ids.length ? new Set(ids) : NONE;
  shareDrafts(ids.length > 0);
  for (const listener of listeners) listener();
}

/** Called as the app's page starts: with a paper in a window already, what is typed here goes there from the first letter. */
export function hearPapersInWindows(): void {
  let isTold = false;
  window.consensus?.onPapersInWindows?.((ids) => {
    isTold = true;
    know(ids);
  });
  void window.consensus?.getPapersInWindows?.().then((ids) => { if (!isTold) know(ids); });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a paper stands in a window of its own, for the app's window: what it asks the User is asked there alone (the User, 2027-01-01). */
export const useIsInWindow = (artifactId: string | undefined): boolean =>
  useSyncExternalStore(subscribe, () => artifactId !== undefined && papers.has(artifactId));

/** Opens a paper in the window of papers. What was typed here is there too. */
export async function openInWindow(paper: OpenPaperRequest): Promise<void> {
  await flushComposerDrafts();
  await window.consensus.openPaperWindow(paper);
}
