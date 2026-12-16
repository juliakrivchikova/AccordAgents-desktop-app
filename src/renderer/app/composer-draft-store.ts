import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

import type { AppBridge, ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { browserOnlyDraftKey, draftComposer, type DRAFT_PARTS } from "../../shared/composerDraftCodec";
import { notify, subscribeKey } from "./composer-draft-listeners";
import {
  browserAcknowledged, browserBehind, browserLoaded, browserWaited, browserWaiting, readBrowserSnapshot, usesBrowserStore, withBrowserState, writeBrowserFirst
} from "./composer-draft-mirror";

/**
 * Unsent composer drafts: text, picked skills, plugins and files, and
 * attached pictures, per composer. They stay when the User switches to
 * another chat or session and when she quits the app, as Claude Code and
 * Codex keep an unsent prompt (the User, 2026-11-30). Kept in this window's
 * memory and written to the profile by the main process
 * (main/services/composerDrafts.ts); read once before the app is drawn, so
 * every composer starts with its draft.
 *
 * Until 1.11.24-beta.1 they lived only in this window's IndexedDB, the only
 * copy 1.11.23 and older read. On Electron 31 every draft is still written
 * there first (composer-draft-mirror.ts), and the profile's copy is settled
 * against it at start; a newer Electron never opens it (it would change its
 * format, and Electron 31 then deletes it).
 *
 * A key is `<part>|<composer>`; the composer is `chat:<id>`,
 * `member:<id>:<participantId>`, `thread:<id>:<rootMessageId>` or `new` (the
 * New chat screen, which also keeps what was chosen on it: new-chat-draft.ts).
 */

const WRITE_DELAY_MS = 200;
const RETRY_DELAY_MS = 5000;
const LOAD_TIMEOUT_MS = 1500;
/** This page's own: the profile keeps a composer's saved version aside once per page (`unseen`). */
const WINDOW_SESSION = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const values = new Map<string, unknown>();
const pendingWrites = new Map<string, unknown>();
/** Writes the profile refused, tried again a little later. */
const retryWrites = new Map<string, unknown>();
/** Composers changed in this window: a read that ends late shows none of their parts. */
const touchedComposers = new Set<string>();
/** Chats deleted in this window: a read that ends late shows and keeps none of their drafts. */
const forgottenChats = new Set<string>();
/** Drafts changed before the saved drafts were shown, until the profile has a change of theirs: it
 *  keeps the saved version aside first (`unseen`), once per draft (`unseenKept`). */
const unseenKeys = new Set<string>();
const unseenKept = new Set<string>();
let savedShown = false;
/** The changes being written (a closing window sends them again), as IndexedDB answered. */
let inFlight: Map<string, unknown> | undefined;
let inFlightChanges: Map<string, ComposerDraftWrite> | undefined;
let closing = false;
let writing: Promise<void> = Promise.resolve();
let browserWriting: Promise<void> = Promise.resolve();
/** Changes IndexedDB took while the saved drafts had not come, as it answered. */
const browserDone = new Map<string, ComposerDraftWrite>();
let writeTimer: ReturnType<typeof setTimeout> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

type DraftBridge = Pick<AppBridge, "loadComposerDrafts" | "writeComposerDrafts" | "writeComposerDraftsOnClose">;

export type DraftPart = (typeof DRAFT_PARTS)[number];

export function chatDraftKey(conversationId: string): string {
  return `chat:${conversationId}`;
}

export function memberDraftKey(conversationId: string, participantId: string): string {
  return `member:${conversationId}:${participantId}`;
}

export function threadDraftKey(conversationId: string, rootMessageId: string): string {
  return `thread:${conversationId}:${rootMessageId}`;
}

export const NEW_CHAT_DRAFT_KEY = "new";

export function draftKey(part: DraftPart, composer: string): string {
  return `${part}|${composer}`;
}

function chatOf(key: string): string | undefined {
  return draftComposer(key).split(":")[1];
}

/** The main process's draft methods; none where there is no window (tests). */
function draftBridge(): DraftBridge | undefined {
  const bridge = typeof window === "undefined" ? undefined : (window.consensus as Partial<DraftBridge> | undefined);
  return bridge?.loadComposerDrafts && bridge.writeComposerDrafts && bridge.writeComposerDraftsOnClose ? bridge as DraftBridge : undefined;
}

/** Reads every saved draft; the app is drawn after it, or after a short wait. A read that ends later
 *  shows its drafts but in composers changed since: their saved version is kept aside (`unseen`) and
 *  the parts the window lacks removed. On Electron 31 IndexedDB is read first and then made to match;
 *  when the profile cannot be read, IndexedDB's drafts are shown (held in composers changed since). */
export async function loadComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge) return;
  savedShown = false;
  const read = (async () => {
    const browser = usesBrowserStore() ? await readBrowserSnapshot() : undefined;
    const loaded = await bridge.loadComposerDrafts(browser, WINDOW_SESSION).catch((error: unknown) => {
      if (!browser || !("entries" in browser)) throw error;
      const drafts = browser.entries.filter((entry) => !browserOnlyDraftKey(entry.key));
      const unseen = drafts.filter((entry) => touchedComposers.has(draftComposer(entry.key)));
      return { drafts, browserWrites: [], browserHeld: unseen.map((entry) => entry.key), browserUnsaved: [], browserRead: true };
    });
    show(loaded.drafts);
    savedShown = true;
    browserLoaded(loaded, (key) => touchedComposers.has(draftComposer(key)));
    writing = writing.then(writePending).then(() => settleBrowser(bridge, loaded.browserWrites));
  })().catch(() => undefined);
  if (!await Promise.race([read.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS, false))])) browserWaited();
}

/** IndexedDB takes the settled drafts (in a composer changed since, removals of parts the window
 *  lacks) and what it lags behind in. */
function settleBrowser(bridge: DraftBridge, writes: readonly ComposerDraftWrite[]): Promise<void> {
  const due = writes.filter((write) => browserOnlyDraftKey(write.key) || (!forgottenChat(write.key)
    && (!touchedComposers.has(draftComposer(write.key)) || ("remove" in write && windowLacks(write.key)))));
  return mirror(bridge, [...due, ...lagging()]);
}

/** IndexedDB takes the changes, then the profile hears which it took, so
 *  the copies agree on them. */
async function mirror(bridge: DraftBridge, writes: readonly ComposerDraftWrite[]): Promise<void> {
  if (closing || writes.length === 0 || !usesBrowserStore()) return;
  let taken: ComposerDraftWrite[] = [];
  try {
    taken = (await inBrowserTurn(() => writeBrowserFirst(writes))).filter((change) => change.browser === "committed");
    if (closing || taken.length === 0) return;
    browserAcknowledged(taken, await bridge.writeComposerDrafts(taken));
  } catch {
    browserAcknowledged(taken, taken.map((change) => change.key));
  }
}

/** What IndexedDB lags behind in, but for drafts about to be written anyway. */
function lagging(): ComposerDraftWrite[] {
  return browserBehind().filter((write) => !pendingWrites.has(write.key) && !retryWrites.has(write.key));
}

function forgottenChat(key: string): boolean {
  const chat = chatOf(key);
  return chat !== undefined && forgottenChats.has(chat);
}

/** A composer changed before the saved drafts came stays as the User sees
 *  it: its saved parts she does not see are removed from it (the profile
 *  keeps its saved version aside whole first, `unseen`). */
function show(drafts: readonly ComposerDraftEntry[]): void {
  const hidden: string[] = [];
  for (const { key, value } of drafts) {
    if (browserOnlyDraftKey(key) || !key.includes("|")) continue;
    if (forgottenChat(key)) scheduleWrite(key, undefined);
    else if (!touchedComposers.has(draftComposer(key))) values.set(key, value);
    else {
      if (!unseenKept.has(key)) unseenKeys.add(key);
      if (windowLacks(key)) hidden.push(key);
    }
  }
  for (const key of hidden) scheduleWrite(key, undefined);
  notify();
}

function windowLacks(key: string): boolean {
  return !values.has(key) && !pendingWrites.has(key) && !retryWrites.has(key) && !inFlight?.has(key);
}

/** Writes what waits after what is being written (to IndexedDB at once while the saved drafts have
 *  not come); resolves once it is on disk or failed. It stays in `pendingWrites` until its turn. */
function flushWrites(): Promise<void> {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  if (browserWaiting() && pendingWrites.size > 0) {
    const due = toChanges(pendingWrites);
    void inBrowserTurn(async () => {
      for (const change of await writeBrowserFirst(due)) browserDone.set(change.key, change);
    }).catch(() => undefined);
  }
  writing = writing.then(writePending);
  return writing;
}

/** IndexedDB's writes go one after another, apart from the profile's. */
function inBrowserTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = browserWriting.then(work);
  browserWriting = turn.then(() => undefined, () => undefined);
  return turn;
}

/** The changes as IndexedDB took them; those it took while the saved drafts had not come are not written again. */
function browserChanges(writes: Array<[string, unknown]>): Promise<ComposerDraftWrite[]> {
  if (!usesBrowserStore()) return Promise.resolve(toChanges(writes));
  return inBrowserTurn(async () => {
    const changes = toChanges(writes);
    const rest = changes.filter((change) => !tookAlready(change));
    const others = [...browserDone.values()].filter((done) => !changes.some((change) => change.key === done.key));
    const result = [...changes.filter(tookAlready).map(knownBrowserState), ...others, ...(rest.length > 0 ? await writeBrowserFirst(rest) : [])];
    browserDone.clear();
    return result;
  });
}

function tookAlready(change: ComposerDraftWrite): boolean {
  const done = browserDone.get(change.key);
  return done !== undefined && ("remove" in done ? "remove" in change : !("remove" in change) && Object.is(done.value, change.value));
}

/** A change as IndexedDB answered for it, when it did; else as not known there. */
function knownBrowserState(change: ComposerDraftWrite): ComposerDraftWrite {
  const browser = tookAlready(change) ? browserDone.get(change.key)?.browser : undefined;
  return browser ? { ...change, browser } : withBrowserState(change, false);
}

/** The refused writes join what waits; a newer change of a draft wins. */
function retryFailed(): Promise<void> {
  takeRetries();
  return flushWrites();
}

function takeRetries(): void {
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  retryTimer = undefined;
  for (const [key, value] of retryWrites) if (!pendingWrites.has(key)) pendingWrites.set(key, value);
  retryWrites.clear();
}

function retryLater(writes: Array<[string, unknown]>): void {
  for (const [key, value] of writes) if (!pendingWrites.has(key)) retryWrites.set(key, value);
  if (retryWrites.size > 0) retryTimer ??= setTimeout(() => void retryFailed(), RETRY_DELAY_MS);
}

async function writePending(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge || closing || pendingWrites.size === 0) return;
  const writes = [...pendingWrites];
  pendingWrites.clear();
  await writeBatch(bridge, writes);
}

/** Writes IndexedDB first on Electron 31, then the profile, telling it per draft what IndexedDB holds
 *  (one it refused is written there again later). Drafts the profile refused are tried again later. */
async function writeBatch(bridge: DraftBridge, writes: Array<[string, unknown]>): Promise<void> {
  inFlight = new Map(writes);
  try {
    const changes = await browserChanges(writes);
    inFlightChanges = new Map(changes.map((change) => [change.key, change]));
    if (closing) return;
    const failed = await bridge.writeComposerDrafts(changes);
    browserAcknowledged(changes.filter((change) => change.browser === "committed"), failed);
    for (const { key, unseen } of changes) {
      if (failed.includes(key) || !unseen) continue;
      unseenKeys.delete(key);
      unseenKept.add(key);
    }
    retryLater(writes.filter(([key]) => failed.includes(key)));
  } catch {
    retryLater(writes);
  } finally {
    inFlight = undefined;
    inFlightChanges = undefined;
  }
}

function toChanges(writes: Iterable<[string, unknown]>): ComposerDraftWrite[] {
  return [...writes].map(([key, value]) => ({
    ...(value === undefined ? { key, remove: true as const } : { key, value }),
    ...(unseenKeys.has(key) ? { unseen: WINDOW_SESSION } : {})
  }));
}

function scheduleWrite(key: string, stored: unknown): void {
  touchedComposers.add(draftComposer(key));
  if (!savedShown && !forgottenChat(key) && !unseenKept.has(key)) unseenKeys.add(key);
  retryWrites.delete(key);
  pendingWrites.set(key, stored);
  writeTimer ??= setTimeout(() => void flushWrites(), WRITE_DELAY_MS);
}

/** Writes every draft now, what is refused once more, and to IndexedDB
 *  what it lags behind in. The app waits for it before the window closes,
 *  the app quits or an update restarts it (the main process's flush). */
export function flushComposerDrafts(): Promise<void> {
  void retryFailed();
  const bridge = draftBridge();
  if (bridge) {
    writing = writing.then(() => {
      takeRetries();
      return writePending();
    }).then(() => mirror(bridge, lagging()));
  }
  return writing;
}

/** The window is closing: what is being written, refused and waiting goes to the main process at
 *  once, as IndexedDB answered for it; one it has not answered or never got counts as maybe there
 *  (the profile's copy is then the newer one at the next start). */
export function sendDraftsOnClose(): void {
  closing = true;
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  const waiting = new Map([...retryWrites, ...pendingWrites]);
  const sent = toChanges([...(inFlight ?? [])].filter(([key]) => !waiting.has(key)));
  const changes = [
    ...sent.map((change) => inFlightChanges?.get(change.key) ?? withBrowserState(change, false)),
    ...toChanges(waiting).map(knownBrowserState)
  ];
  pendingWrites.clear();
  retryWrites.clear();
  if (changes.length > 0) draftBridge()?.writeComposerDraftsOnClose(changes);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", sendDraftsOnClose);

export function storedDraft<T>(key: string, empty: T): T {
  return values.has(key) ? values.get(key) as T : empty;
}

/**
 * Changes one draft. An empty value leaves nothing behind. `stored` is what
 * is written to disk when that differs from what the window keeps (a
 * picture's blob address lives only as long as the window).
 */
export function setStoredDraft<T>(
  key: string,
  value: SetStateAction<T>,
  empty: T,
  isEmpty: (value: T) => boolean,
  stored: (value: T) => unknown = (next) => next
): void {
  const previous = storedDraft(key, empty);
  const next = typeof value === "function" ? (value as (current: T) => T)(previous) : value;
  // A filtered copy with the same picks (filtered on every keystroke) is no
  // change: nothing is drawn again.
  if (sameDraft(next, previous)) return;
  if (isEmpty(next)) {
    if (!values.has(key)) return;
    values.delete(key);
    scheduleWrite(key, undefined);
  } else {
    values.set(key, next);
    const kept = stored(next);
    scheduleWrite(key, kept === undefined || (Array.isArray(kept) && kept.length === 0) ? undefined : kept);
  }
  notify(key);
}

function sameDraft(next: unknown, previous: unknown): boolean {
  return Object.is(next, previous) || (Array.isArray(next) && Array.isArray(previous) &&
    next.length === previous.length && next.every((item, index) => Object.is(item, previous[index])));
}

/** A forgotten draft's pictures free the memory their blob addresses hold. */
function revokePictures(value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    const url = (item as { objectUrl?: unknown } | null)?.objectUrl;
    if (typeof url === "string") URL.revokeObjectURL(url);
  }
}

/** Forgets every draft of a chat (it was deleted). */
export function forgetChatDrafts(conversationId: string): void {
  forgottenChats.add(conversationId);
  let changed = false;
  for (const key of [...values.keys()]) {
    if (chatOf(key) === conversationId) {
      revokePictures(values.get(key));
      values.delete(key);
      scheduleWrite(key, undefined);
      changed = true;
    }
  }
  if (changed) notify();
}

/** One draft, kept across chat switches and app restarts. `empty` and
 *  `isEmpty` must be stable (module constants). */
export function useStoredDraft<T>(
  key: string | undefined,
  empty: T,
  isEmpty: (value: T) => boolean,
  stored?: (value: T) => unknown
): [T, React.Dispatch<SetStateAction<T>>] {
  const subscribe = useCallback((listener: () => void) => subscribeKey(key, listener), [key]);
  const value = useSyncExternalStore(subscribe, () => key === undefined ? empty : storedDraft(key, empty));
  const setValue = useCallback((next: SetStateAction<T>) => {
    if (key !== undefined) setStoredDraft(key, next, empty, isEmpty, stored);
  }, [key, empty, isEmpty, stored]);
  return [value, setValue];
}

export function isEmptyDraftText(value: string): boolean {
  return value.length === 0;
}

export function isEmptyDraftList(value: readonly unknown[]): boolean {
  return value.length === 0;
}
