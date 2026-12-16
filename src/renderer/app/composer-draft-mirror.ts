import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { asideDraftOf, browserOnlyDraftKey, browserStoreIsPrimary, DRAFT_GENERATION_KEY, draftAsideKey, draftComposer } from "../../shared/composerDraftCodec";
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
/** Per composer with a held draft, its version read at start: moved to rows of its own whole,
 *  under one id, before its first change. */
const versions = new Map<string, Map<string, unknown>>();
/** Composers whose version read at start was moved to rows of their own. */
const movedAside = new Set<string>();
/** Composers IndexedDB holds as the window has them since the waiting began. */
const madeWhole = new Set<string>();
let snapshot: Map<string, unknown> | undefined;
let markBehind: ComposerDraftWrite | undefined;
let state: "loading" | "waiting" | "ready" | "unread" = "loading";
/** The app was drawn before the saved drafts came: waiting starts once IndexedDB is read. */
let drawn = false;

/** This window's IndexedDB is the one older stables read (Electron 31). */
export function usesBrowserStore(): boolean {
  const agent = typeof window === "undefined" ? undefined : window.navigator?.userAgent;
  return browserStoreIsPrimary(agent?.match(/Electron\/([\d.]+)/)?.[1]);
}

/** Starts a window's read of the saved drafts. */
export async function readBrowserSnapshot(): Promise<BrowserDraftSnapshot> {
  state = "loading";
  drawn = false;
  hold([]);
  movedAside.clear();
  madeWhole.clear();
  behind.clear();
  markBehind = undefined;
  const entries = await readBrowserDrafts();
  if (!entries) state = "unread";
  snapshot = entries && new Map(entries.filter((entry) => !browserOnlyDraftKey(entry.key)).map((entry) => [entry.key, entry.value]));
  if (drawn) browserWaited();
  return entries ? { entries } : { unreadable: true };
}

/** The app is drawn and the saved drafts have not come: IndexedDB takes the
 *  User's changes, each composer's version read at start moved to rows of
 *  its own first. Before IndexedDB is read, once it is. */
export function browserWaited(): void {
  drawn = true;
  if (state !== "loading" || !snapshot) return;
  hold([...snapshot.keys()]);
  state = "waiting";
}

export function browserWaiting(): boolean {
  return state === "waiting";
}

/** Holds these drafts' values read at start, with their composers' versions. */
function hold(keys: readonly string[]): void {
  held.clear();
  versions.clear();
  for (const key of keys) {
    const composer = draftComposer(key);
    if (!snapshot?.has(key) || movedAside.has(composer)) continue;
    held.set(key, snapshot.get(key));
    if (!versions.has(composer)) versions.set(composer, new Map([...snapshot].filter(([each]) => draftComposer(each) === composer)));
  }
}

/** The saved drafts are shown: IndexedDB may be changed from now on (not
 *  at all when the main process did not take its snapshot as read); the
 *  values only it holds that the window does not show (`browserHeld`), and
 *  every value of a composer changed before, are moved aside first. */
export function browserLoaded(loaded: Pick<LoadedComposerDrafts, "browserHeld" | "browserUnsaved" | "browserRead">, changedBefore: (key: string) => boolean): void {
  hold([...loaded.browserHeld, ...[...snapshot?.keys() ?? []].filter(changedBefore)]);
  snapshot = undefined;
  if (state === "loading" || state === "waiting") state = loaded.browserRead ? "ready" : "unread";
}

function writable(): boolean {
  return state === "ready" || state === "waiting";
}

/** A composer's version as rows of its own, its parts under one id. */
function asideRows(version: ReadonlyMap<string, unknown>): ComposerDraftWrite[] {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return [...version].map(([key, value]) => ({ key: draftAsideKey(key, id), value }));
}

/** IndexedDB takes the changes it may first; each draft comes back saying
 *  whether it did, and counts as ahead there until the profile has it too.
 *  While the saved drafts have not come, a composer's first change there
 *  takes the window's other changes of it IndexedDB lacks, and its saved
 *  parts the window lacks are removed (moved aside first), so IndexedDB
 *  holds it as the User sees it. */
export async function writeBrowserFirst(asked: readonly ComposerDraftWrite[]): Promise<ComposerDraftWrite[]> {
  const { lacking, removals } = wholeComposers(asked);
  const changes = [...asked, ...lacking];
  const due = writable() ? [...changes, ...removals] : [];
  const fresh = writable() ? changes.filter((change) => !browserOnlyDraftKey(change.key) && !browserAhead.has(change.key)) : [];
  for (const change of fresh) browserAhead.add(change.key);
  const displaced = [...new Set(due.filter((change) => !browserOnlyDraftKey(change.key)).map((change) => draftComposer(change.key)))].filter((composer) => versions.has(composer));
  const kept = displaced.flatMap((composer) => asideRows(versions.get(composer) as Map<string, unknown>));
  const taken = due.length > 0 ? await writeBrowserDrafts([...kept, ...due]) : new Set<string>();
  for (const change of fresh) if (!taken.has(change.key)) browserAhead.delete(change.key);
  for (const change of due) if (state === "waiting" && taken.has(change.key)) madeWhole.add(draftComposer(change.key));
  for (const composer of displaced) {
    if (!kept.every((row) => draftComposer(asideDraftOf(row.key) as string) !== composer || taken.has(row.key))) continue;
    for (const key of versions.get(composer)?.keys() ?? []) held.delete(key);
    versions.delete(composer);
    movedAside.add(composer);
  }
  for (const change of asked) {
    if (change.key === DRAFT_GENERATION_KEY) markBehind = taken.has(change.key) ? undefined : change;
    else if (taken.has(change.key)) behind.delete(change.key);
    else behind.set(change.key, plain(change));
  }
  for (const change of lacking) if (taken.has(change.key)) behind.delete(change.key);
  return [...asked, ...lacking.filter((change) => taken.has(change.key))].filter((change) => !browserOnlyDraftKey(change.key))
    .map((change) => withBrowserState(change, taken.has(change.key)));
}

/** Per composer changed: the window's changes of it IndexedDB lacks, and
 *  while waiting, until IndexedDB holds it whole, removals of its saved parts. */
function wholeComposers(asked: readonly ComposerDraftWrite[]): { lacking: ComposerDraftWrite[]; removals: ComposerDraftWrite[] } {
  const keys = new Set(asked.map((change) => change.key));
  const composers = new Set(asked.filter((change) => !browserOnlyDraftKey(change.key)).map((change) => draftComposer(change.key)));
  const lacking = [...behind].filter(([key]) => composers.has(draftComposer(key)) && !keys.has(key)).map(([, change]) => change);
  const removals = state !== "waiting" ? [] : [...held.keys()]
    .filter((key) => composers.has(draftComposer(key)) && !madeWhole.has(draftComposer(key)) && !keys.has(key) && !behind.has(key))
    .map((key) => ({ key, remove: true as const }));

  return { lacking, removals };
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
