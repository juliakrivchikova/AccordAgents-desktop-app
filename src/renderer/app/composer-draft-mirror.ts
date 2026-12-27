import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { browserOnlyDraftKey, browserStoreIsPrimary, draftAsideKey, draftComposer } from "../../shared/composerDraftCodec";
import { readBrowserDrafts, writeBrowserDrafts } from "./composer-draft-indexeddb";

/**
 * The window's IndexedDB on Electron 31, the copy 1.11.23 and older read
 * (composer-draft-store.ts). Once it is read the window knows what it holds,
 * and writes it a composer at a time, whole: the window's version of the
 * composer goes in, its other rows go, in one transaction. A version there
 * the window did not show (while the saved drafts have not come, every
 * composer; after, those the profile could not keep and those changed
 * before) is first moved to rows of its own, whole, under one id, which
 * older builds do not read and the next start keeps aside. Nothing is
 * written before it is read, nor when it could not be read or the main
 * process did not take what it read.
 */

const ABSENT = Symbol("absent");

/** What IndexedDB holds, once read (the drafts, not the rows kept aside). */
let held: Map<string, unknown> | undefined;
/** Per composer, the version IndexedDB holds that the window did not show:
 *  moved to rows of its own before the window writes any of the composer. */
const unshown = new Map<string, Map<string, unknown>>();
/** Composers IndexedDB does not hold as the window has them. */
const behind = new Set<string>();
/** Drafts written there that the profile has not heard of. */
const ahead = new Set<string>();
/** Rows to remove (kept aside by the profile) and the mark to write. */
let settling: ComposerDraftWrite[] = [];
let state: "loading" | "waiting" | "ready" | "unread" = "loading";
/** The app was drawn before the saved drafts came: waiting starts once IndexedDB is read. */
let drawn = false;
let read: Promise<void> = Promise.resolve();

/** This window's IndexedDB is the one older stables read (Electron 31). */
export function usesBrowserStore(): boolean {
  const agent = typeof window === "undefined" ? undefined : window.navigator?.userAgent;
  return browserStoreIsPrimary(agent?.match(/Electron\/([\d.]+)/)?.[1]);
}

/** Starts a window's read of the saved drafts. */
export function readBrowserSnapshot(): Promise<BrowserDraftSnapshot> {
  state = "loading";
  drawn = false;
  held = undefined;
  unshown.clear();
  behind.clear();
  ahead.clear();
  settling = [];
  const reading = (async (): Promise<BrowserDraftSnapshot> => {
    const entries = await readBrowserDrafts();
    if (!entries) {
      state = "unread";
      return { unreadable: true };
    }
    held = new Map(entries.filter((entry) => !browserOnlyDraftKey(entry.key)).map((entry) => [entry.key, entry.value]));
    if (drawn) browserWaited();
    return { entries };
  })();
  read = reading.then(() => undefined);
  return reading;
}

/** The app is drawn and the saved drafts have not come: IndexedDB takes the
 *  User's changes, every composer it holds moved aside whole first. Before
 *  IndexedDB is read, once it is. */
export function browserWaited(): void {
  drawn = true;
  if (state !== "loading" || !held) return;
  unshown.clear();
  for (const composer of new Set([...held.keys()].map(draftComposer))) unshown.set(composer, versionOf(composer));
  state = "waiting";
}

/** IndexedDB is still being read: a flush writes the profile without waiting for it. */
export function browserReadPending(): boolean {
  return state === "loading" && held === undefined && usesBrowserStore();
}

/** A flush before IndexedDB was read waits for it, at most `ms`, and then writes there as if the app were drawn. */
export async function browserReadFor(ms: number): Promise<void> {
  if (state !== "loading" || !usesBrowserStore()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  if (timer !== undefined) clearTimeout(timer);
  browserWaited();
}

/** The saved drafts are shown: IndexedDB may be changed (not at all when
 *  the main process did not take its read). It is made to hold the
 *  composers the main process names as the window shows them, their
 *  versions there the window did not show (`browserHeld`, and those of
 *  composers changed before) moved aside first. */
export function browserLoaded(loaded: Pick<LoadedComposerDrafts, "browserHeld" | "browserWrites" | "browserRead">, changedBefore: (composer: string) => boolean): void {
  if (state !== "loading" && state !== "waiting") return;
  const waited = state === "waiting";
  state = loaded.browserRead && held ? "ready" : "unread";
  if (state === "unread") return;
  const hidden = new Set([...loaded.browserHeld.map(draftComposer), ...[...unshown.keys()].filter(changedBefore)]);
  if (!waited) for (const composer of new Set([...held?.keys() ?? []].map(draftComposer))) if (changedBefore(composer)) hidden.add(composer);
  const before = new Map(unshown);
  unshown.clear();
  for (const composer of hidden) if (!waited || before.has(composer)) unshown.set(composer, before.get(composer) ?? versionOf(composer));
  for (const write of loaded.browserWrites) {
    if (browserOnlyDraftKey(write.key)) settling.push(write);
    else behind.add(draftComposer(write.key));
  }
}

function versionOf(composer: string): Map<string, unknown> {
  return new Map([...held ?? []].filter(([key]) => draftComposer(key) === composer));
}

function writable(): boolean {
  return held !== undefined && (state === "ready" || state === "waiting") && usesBrowserStore();
}

/** These composers changed in the window: IndexedDB lags behind in them. */
export function browserChanged(composers: Iterable<string>): void {
  for (const composer of composers) behind.add(composer);
}

/** Writes the composers IndexedDB lags behind in, each whole, as the window
 *  has them (`versionOf`); one it refuses stays behind. The rows the
 *  profile kept aside go, and the mark comes, with them. Returns the drafts
 *  it took, which the profile is to hear of. */
export async function writeBrowser(windowVersion: (composer: string) => ReadonlyMap<string, unknown>): Promise<string[]> {
  if (!writable() || !held) return [];
  const composers = [...behind];
  behind.clear();
  const writes: ComposerDraftWrite[] = [...settling];
  const written = new Map<string, Map<string, unknown>>();
  /** Per composer, the drafts this write makes ahead of the profile (until IndexedDB answers), and all it changes. */
  const madeAhead = new Map<string, string[]>();
  const changed = new Map<string, string[]>();
  for (const composer of composers) {
    const wanted = windowVersion(composer);
    const changes: ComposerDraftWrite[] = [];
    for (const [key, value] of wanted) if (!Object.is(held.get(key) ?? ABSENT, value)) changes.push({ key, value });
    for (const key of versionOf(composer).keys()) if (!wanted.has(key)) changes.push({ key, remove: true });
    const hidden = unshown.get(composer);
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (hidden && hidden.size > 0 && changes.length > 0) writes.push(...[...hidden].map(([key, value]) => ({ key: draftAsideKey(key, id), value })));
    writes.push(...changes);
    written.set(composer, new Map(wanted));
    madeAhead.set(composer, changes.map((change) => change.key).filter((key) => !ahead.has(key)));
    changed.set(composer, changes.map((change) => change.key));
    for (const change of changes) ahead.add(change.key);
  }
  if (writes.length === 0) return [];
  const taken = await writeBrowserDrafts(writes);
  settling = settling.filter((write) => !taken.has(write.key));
  const heard: string[] = [];
  for (const [composer, wanted] of written) {
    const mine = writes.filter((write) => !browserOnlyDraftKey(write.key) && draftComposer(write.key) === composer);
    if (!mine.every((write) => taken.has(write.key))) {
      behind.add(composer);
      for (const key of madeAhead.get(composer) ?? []) ahead.delete(key);
      continue;
    }
    for (const key of versionOf(composer).keys()) held.delete(key);
    for (const [key, value] of wanted) held.set(key, value);
    // An answer about an older value that came meanwhile does not cover what IndexedDB took now.
    for (const key of changed.get(composer) ?? []) ahead.add(key);
    unshown.delete(composer);
    heard.push(...mine.map((write) => write.key));
  }

  return heard;
}

/** What IndexedDB holds of this change, for the profile: it took it
 *  (`committed`), it holds a value the profile has not heard of
 *  (`unknown`), or what the copies agreed. */
export function browserStateOf(change: ComposerDraftWrite): ComposerDraftWrite {
  if (held && writable()) {
    const there = held.has(change.key) ? held.get(change.key) : ABSENT;
    if ("remove" in change ? there === ABSENT : Object.is(there, change.value)) return { ...change, browser: "committed" };
  }
  return ahead.has(change.key) ? { ...change, browser: "unknown" } : change;
}

/** The profile heard of these drafts as IndexedDB held them when they were
 *  sent; an answer about a value IndexedDB no longer holds changes nothing. */
export function browserHeard(changes: readonly ComposerDraftWrite[]): void {
  for (const change of changes) {
    if (change.browser !== "committed" || !held) continue;
    const there = held.has(change.key) ? held.get(change.key) : ABSENT;
    if ("remove" in change ? there === ABSENT : Object.is(there, change.value)) ahead.delete(change.key);
  }
}
