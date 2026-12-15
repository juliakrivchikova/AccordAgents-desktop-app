import type { BrowserDraftSnapshot, ComposerDraftWrite } from "../../shared/types";
import { browserStoreIsPrimary, DRAFT_GENERATION_KEY } from "../../shared/composerDraftCodec";
import { readBrowserDrafts, writeBrowserDrafts } from "./composer-draft-indexeddb";

/**
 * Which drafts the window may change in its IndexedDB on Electron 31, the
 * copy 1.11.23 and older read (composer-draft-store.ts). It changes none
 * before the saved drafts were read and settled, and none at all when
 * IndexedDB could not be read: a change could replace a value nobody saw
 * (the profile's changes then say what IndexedDB held is not known, and the
 * next start keeps aside what it holds). A draft whose IndexedDB value is in
 * no other copy is left as it is too (LoadedComposerDrafts.browserHeld).
 * One that lags behind the profile (IndexedDB refused it, or it was not
 * written there yet) is written there again later.
 */

/** Drafts written to IndexedDB whose profile write is not done: a write of
 *  theirs IndexedDB does not take says so (DraftBrowserState). */
const browserAhead = new Set<string>();
/** Drafts whose latest change IndexedDB does not hold, with that change. */
const behind = new Map<string, ComposerDraftWrite>();
const held = new Set<string>();
let markBehind: ComposerDraftWrite | undefined;
let state: "loading" | "ready" | "unread" = "loading";

/** This window's IndexedDB is the one older stables read (Electron 31). */
export function usesBrowserStore(): boolean {
  const agent = typeof window === "undefined" ? undefined : window.navigator?.userAgent;
  return browserStoreIsPrimary(agent?.match(/Electron\/([\d.]+)/)?.[1]);
}

/** Starts a window's read of the saved drafts. */
export async function readBrowserSnapshot(): Promise<BrowserDraftSnapshot> {
  state = "loading";
  held.clear();
  behind.clear();
  markBehind = undefined;
  const entries = await readBrowserDrafts();
  if (!entries) state = "unread";
  return entries ? { entries } : { unreadable: true };
}

/** The saved drafts are shown: IndexedDB may be changed from now on, but
 *  for the drafts it alone holds. */
export function browserLoaded(heldKeys: readonly string[]): void {
  for (const key of heldKeys) held.add(key);
  if (state === "loading") state = "ready";
}

function writable(key: string): boolean {
  return state === "ready" && (key === DRAFT_GENERATION_KEY || !held.has(key));
}

/** IndexedDB takes the changes it may first; each draft comes back saying
 *  whether it did, and counts as ahead there until the profile has it too. */
export async function writeBrowserFirst(changes: readonly ComposerDraftWrite[]): Promise<ComposerDraftWrite[]> {
  const due = changes.filter((change) => writable(change.key));
  const fresh = due.filter((change) => change.key !== DRAFT_GENERATION_KEY && !browserAhead.has(change.key));
  for (const change of fresh) browserAhead.add(change.key);
  const taken = due.length > 0 ? await writeBrowserDrafts(due) : new Set<string>();
  for (const change of fresh) if (!taken.has(change.key)) browserAhead.delete(change.key);
  for (const change of changes) {
    if (change.key === DRAFT_GENERATION_KEY) markBehind = taken.has(change.key) ? undefined : change;
    else if (taken.has(change.key)) behind.delete(change.key);
    else behind.set(change.key, plain(change));
  }
  return changes.filter((change) => change.key !== DRAFT_GENERATION_KEY).map((change) => withBrowserState(change, taken.has(change.key)));
}

export function withBrowserState(change: ComposerDraftWrite, committed: boolean): ComposerDraftWrite {
  if (committed) return { ...change, browser: "committed" };
  return browserAhead.has(change.key) ? { ...change, browser: "unknown" } : change;
}

/** What IndexedDB lags behind in and may take now, the mark too. */
export function browserBehind(): ComposerDraftWrite[] {
  const lagging = [...behind.values()].filter((change) => writable(change.key));
  return markBehind && writable(markBehind.key) ? [...lagging, markBehind] : lagging;
}

/** The profile heard of the drafts IndexedDB took; one it could not write
 *  is told again later (it holds IndexedDB's value as not known meanwhile). */
export function browserAcknowledged(taken: readonly ComposerDraftWrite[], failed: readonly string[]): void {
  for (const change of taken) {
    if (failed.includes(change.key)) behind.set(change.key, plain(change));
    else browserAhead.delete(change.key);
  }
}

function plain(change: ComposerDraftWrite): ComposerDraftWrite {
  return "remove" in change ? { key: change.key, remove: true } : { key: change.key, value: change.value };
}
