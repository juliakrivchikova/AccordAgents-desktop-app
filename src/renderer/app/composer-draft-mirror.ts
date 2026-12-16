import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { browserOnlyDraftKey, browserStoreIsPrimary, DRAFT_GENERATION_KEY, draftAsideKey } from "../../shared/composerDraftCodec";
import { readBrowserDrafts, writeBrowserDrafts } from "./composer-draft-indexeddb";

/**
 * Which drafts the window may change in its IndexedDB on Electron 31, the
 * copy 1.11.23 and older read (composer-draft-store.ts). It changes none
 * before the app is drawn, and none at all when IndexedDB could not be read
 * or the main process did not take what it read: a change could replace a
 * value nobody saw (the profile's changes then say what IndexedDB held is
 * not known, and the next start keeps aside what it holds). A value it
 * replaces that may be in no other place (LoadedComposerDrafts.browserHeld,
 * browserUnsaved in a composer changed before; every value while the saved
 * drafts have not come) is first moved to a row of its own in the same
 * transaction, which older builds do not read and the next start keeps
 * aside. One that lags behind the profile (IndexedDB refused it, or it was
 * not written there yet) is written there again later.
 */

/** Drafts written to IndexedDB whose profile write is not done: a write of
 *  theirs IndexedDB does not take says so (DraftBrowserState). */
const browserAhead = new Set<string>();
/** Drafts whose latest change IndexedDB does not hold, with that change. */
const behind = new Map<string, ComposerDraftWrite>();
/** Drafts whose IndexedDB value may be in no other place, with that value. */
const held = new Map<string, unknown>();
/** Drafts whose value read at start was moved to a row of its own. */
const movedAside = new Set<string>();
let snapshot: Map<string, unknown> | undefined;
let markBehind: ComposerDraftWrite | undefined;
let state: "loading" | "waiting" | "ready" | "unread" = "loading";

/** This window's IndexedDB is the one older stables read (Electron 31). */
export function usesBrowserStore(): boolean {
  const agent = typeof window === "undefined" ? undefined : window.navigator?.userAgent;
  return browserStoreIsPrimary(agent?.match(/Electron\/([\d.]+)/)?.[1]);
}

/** Starts a window's read of the saved drafts. */
export async function readBrowserSnapshot(): Promise<BrowserDraftSnapshot> {
  state = "loading";
  held.clear();
  movedAside.clear();
  behind.clear();
  markBehind = undefined;
  const entries = await readBrowserDrafts();
  if (!entries) state = "unread";
  snapshot = entries && new Map(entries.filter((entry) => !browserOnlyDraftKey(entry.key)).map((entry) => [entry.key, entry.value]));
  return entries ? { entries } : { unreadable: true };
}

/** The app is drawn and the saved drafts have not come: IndexedDB takes the
 *  User's changes, each value it replaces moved to a row of its own first. */
export function browserWaited(): void {
  if (state !== "loading" || !snapshot) return;
  for (const [key, value] of snapshot) held.set(key, value);
  state = "waiting";
}

/** The saved drafts are shown: IndexedDB may be changed from now on (not
 *  at all when the main process did not take its snapshot as read); the
 *  values only it holds that the window does not show (`browserHeld`, and
 *  `browserUnsaved` in a composer changed before) are moved aside first. */
export function browserLoaded(loaded: Pick<LoadedComposerDrafts, "browserHeld" | "browserUnsaved" | "browserRead">, changedBefore: (key: string) => boolean): void {
  const read = snapshot ?? new Map<string, unknown>();
  held.clear();
  for (const key of [...loaded.browserHeld, ...loaded.browserUnsaved.filter(changedBefore)]) {
    if (read.has(key) && !movedAside.has(key)) held.set(key, read.get(key));
  }
  snapshot = undefined;
  if (state === "loading" || state === "waiting") state = loaded.browserRead ? "ready" : "unread";
}

function writable(): boolean {
  return state === "ready" || state === "waiting";
}

function asideId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** IndexedDB takes the changes it may first; each draft comes back saying
 *  whether it did, and counts as ahead there until the profile has it too. */
export async function writeBrowserFirst(changes: readonly ComposerDraftWrite[]): Promise<ComposerDraftWrite[]> {
  const due = writable() ? changes : [];
  const fresh = due.filter((change) => !browserOnlyDraftKey(change.key) && !browserAhead.has(change.key));
  for (const change of fresh) browserAhead.add(change.key);
  const kept = due.filter((change) => held.has(change.key)).map((change) => ({ key: draftAsideKey(change.key, asideId()), value: held.get(change.key) }));
  const taken = due.length > 0 ? await writeBrowserDrafts([...kept, ...due]) : new Set<string>();
  for (const change of fresh) if (!taken.has(change.key)) browserAhead.delete(change.key);
  for (const change of due) {
    if (!taken.has(change.key) || !held.delete(change.key)) continue;
    movedAside.add(change.key);
  }
  for (const change of changes) {
    if (change.key === DRAFT_GENERATION_KEY) markBehind = taken.has(change.key) ? undefined : change;
    else if (taken.has(change.key)) behind.delete(change.key);
    else behind.set(change.key, plain(change));
  }
  return changes.filter((change) => !browserOnlyDraftKey(change.key)).map((change) => withBrowserState(change, taken.has(change.key)));
}

export function withBrowserState(change: ComposerDraftWrite, committed: boolean): ComposerDraftWrite {
  if (committed) return { ...change, browser: "committed" };
  return browserAhead.has(change.key) ? { ...change, browser: "unknown" } : change;
}

/** What IndexedDB lags behind in and may take now, the mark too. */
export function browserBehind(): ComposerDraftWrite[] {
  if (!writable()) return [];
  return markBehind ? [...behind.values(), markBehind] : [...behind.values()];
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
