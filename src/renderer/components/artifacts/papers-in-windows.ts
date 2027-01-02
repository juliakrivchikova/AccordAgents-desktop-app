import { useSyncExternalStore } from "react";

import type { OpenPaperRequest, PapersInWindows } from "../../../shared/types";
import { flushComposerDrafts, shareDrafts } from "../../app/composer-draft-store";

let onScreen: readonly string[] = [];
const listeners = new Set<() => void>();

function know(told: PapersInWindows): void {
  onScreen = told.onScreen;
  shareDrafts(told.papers.length > 0);
  for (const listener of listeners) listener();
}

/** Called as the app's page starts: with a paper in a window already, what is typed here goes there from the first letter. */
export function hearPapersInWindows(): void {
  let isTold = false;
  window.consensus?.onPapersInWindows?.((told) => {
    isTold = true;
    know(told);
  });
  void window.consensus?.getPapersInWindows?.().then((told) => { if (!isTold) know(told); });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the User has a paper on her screen in a window of its own, for the app's window: what it asks her is asked there alone (the User, 2027-01-01). */
export const useIsSeenInWindow = (artifactId: string | undefined): boolean =>
  useSyncExternalStore(subscribe, () => artifactId !== undefined && onScreen.includes(artifactId));

/** Opens a paper in the window of papers. What was typed here is there too. */
export async function openInWindow(paper: OpenPaperRequest): Promise<void> {
  await flushComposerDrafts();
  await window.consensus.openPaperWindow(paper);
}
