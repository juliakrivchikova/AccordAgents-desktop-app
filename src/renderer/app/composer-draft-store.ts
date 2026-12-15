import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

import type { AppBridge, BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { browserStoreIsPrimary, DRAFT_GENERATION_KEY, draftComposer } from "../../shared/composerDraftCodec";
import { readBrowserDrafts, writeBrowserDrafts } from "./composer-draft-indexeddb";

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
 * there first, and the profile's copy is settled against it at start; a
 * newer Electron never opens it (it would change its format, and Electron
 * 31 then deletes it).
 *
 * A key is `<part>|<composer>`: the composer is `chat:<id>` (a chat's own
 * composer), `member:<id>:<participantId>` (a member's session),
 * `thread:<id>:<rootMessageId>` (a thread) or `new` (the New chat screen).
 * The New chat screen also keeps what was chosen on it (new-chat-draft.ts):
 * the main session's provider, its settings and the provider they were made
 * for, and the folder.
 */

const WRITE_DELAY_MS = 200;
const RETRY_DELAY_MS = 5000;
const LOAD_TIMEOUT_MS = 1500;

const values = new Map<string, unknown>();
const listeners = new Set<() => void>();
const keyedListeners = new Map<string, Set<() => void>>();
const pendingWrites = new Map<string, unknown>();
/** Writes the profile refused, tried again a little later. */
const retryWrites = new Map<string, unknown>();
/** Composers changed in this window: a read that ends late shows none of their parts. */
const touchedComposers = new Set<string>();
/** Chats deleted in this window: a read that ends late shows and keeps none of their drafts. */
const forgottenChats = new Set<string>();
/** Drafts whose IndexedDB copy may hold a value the profile has not heard
 *  of yet (written there, the profile's write not done): a write of theirs
 *  IndexedDB does not take says so (DraftBrowserState). */
const browserAhead = new Set<string>();
/** Drafts whose saved value the User has not seen (changed before the saved
 *  drafts were shown, or a part of a composer changed then), until the
 *  profile has a change of theirs: it keeps the saved value aside first
 *  (`unseen`), once per draft (`unseenKept`). */
const unseenKeys = new Set<string>();
const unseenKept = new Set<string>();
let savedShown = false;
/** The changes being written, sent again by a closing window, and once
 *  IndexedDB answered, what it said about each. */
let inFlight: Map<string, unknown> | undefined;
let inFlightChanges: Map<string, ComposerDraftWrite> | undefined;
let closing = false;
let writing: Promise<void> = Promise.resolve();
let writeTimer: ReturnType<typeof setTimeout> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

type DraftBridge = Pick<AppBridge, "loadComposerDrafts" | "writeComposerDrafts" | "writeComposerDraftsOnClose">;

export type DraftPart = "text" | "skills" | "plugins" | "files" | "images" | "provider" | "overrides" | "overrideFor" | "folder";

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

/** This window's IndexedDB is the one older stables read (Electron 31). */
function usesBrowserStore(): boolean {
  const agent = typeof window === "undefined" ? undefined : window.navigator?.userAgent;
  return browserStoreIsPrimary(agent?.match(/Electron\/([\d.]+)/)?.[1]);
}

/** Reads every saved draft; the app is drawn after it, or after a short
 *  wait when the read is slow. A read that ends later still shows its
 *  drafts, except in composers the User has changed since: a change made
 *  before it keeps the saved value aside (`unseen`). On Electron 31
 *  IndexedDB is read first and then made to match the settled drafts; when
 *  the profile cannot be read, IndexedDB's drafts are shown. */
export async function loadComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge) return;
  savedShown = false;
  const read = (async () => {
    const browser = usesBrowserStore() ? await readBrowserSnapshot() : undefined;
    const loaded = await bridge.loadComposerDrafts(browser).catch((error: unknown) => {
      if (browser && "entries" in browser) return { drafts: browser.entries, browserWrites: [] };
      throw error;
    });
    show(loaded.drafts);
    savedShown = true;
    if (loaded.browserWrites.length > 0) writing = writing.then(() => settleBrowser(bridge, loaded.browserWrites));
  })().catch(() => undefined);
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS))]);
}

/** Makes IndexedDB match the settled drafts, in turn with the writes and
 *  leaving composers changed since; then tells the profile which drafts it
 *  took, so the copies agree on them. */
async function settleBrowser(bridge: DraftBridge, writes: readonly ComposerDraftWrite[]): Promise<void> {
  try {
    const due = writes.filter((write) => write.key === DRAFT_GENERATION_KEY || (!touchedComposers.has(draftComposer(write.key)) && !forgottenChat(write.key)));
    if (closing || due.length === 0) return;
    const taken = (await writeBrowserFirst(due)).filter((change) => change.browser === "committed");
    if (closing || taken.length === 0) return;
    const failed = new Set(await bridge.writeComposerDrafts(taken));
    for (const change of taken) if (!failed.has(change.key)) browserAhead.delete(change.key);
  } catch {
    // Its drafts stay ahead in IndexedDB: their next write says so.
  }
}

async function readBrowserSnapshot(): Promise<BrowserDraftSnapshot> {
  const entries = await readBrowserDrafts();
  return entries ? { entries } : { unreadable: true };
}

function forgottenChat(key: string): boolean {
  const chat = chatOf(key);
  return chat !== undefined && forgottenChats.has(chat);
}

function show(drafts: readonly ComposerDraftEntry[]): void {
  for (const { key, value } of drafts) {
    if (!key.includes("|")) continue;
    if (forgottenChat(key)) scheduleWrite(key, undefined);
    else if (!touchedComposers.has(draftComposer(key))) values.set(key, value);
    else if (!unseenKept.has(key)) unseenKeys.add(key);
  }
  notify();
}

function notify(key?: string): void {
  for (const listener of listeners) listener();
  if (key !== undefined) {
    const subs = keyedListeners.get(key);
    if (subs) for (const listener of [...subs]) listener();
    return;
  }
  for (const subs of keyedListeners.values()) {
    for (const listener of [...subs]) listener();
  }
}

function subscribeKey(key: string | undefined, listener: () => void): () => void {
  if (key === undefined) return () => undefined;
  let subs = keyedListeners.get(key);
  if (!subs) {
    subs = new Set();
    keyedListeners.set(key, subs);
  }
  subs.add(listener);
  return () => {
    const current = keyedListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) keyedListeners.delete(key);
  };
}

/** Writes what waits, after what is being written; resolves once it is on
 *  disk, or failed (it is then tried again a little later). What waits stays
 *  in `pendingWrites` until its turn, so a closing window still sends it. */
function flushWrites(): Promise<void> {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  writing = writing.then(writePending);
  return writing;
}

/** The refused writes join what waits; a newer change of a draft wins. */
function retryFailed(): Promise<void> {
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  retryTimer = undefined;
  for (const [key, value] of retryWrites) if (!pendingWrites.has(key)) pendingWrites.set(key, value);
  retryWrites.clear();
  return flushWrites();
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

/** Writes IndexedDB first on Electron 31, then the profile, telling it per
 *  draft what IndexedDB holds: a draft it refused (pictures over its quota)
 *  is then the profile's newer copy, which the next start writes to
 *  IndexedDB again. Drafts the profile refused are tried again later. */
async function writeBatch(bridge: DraftBridge, writes: Array<[string, unknown]>): Promise<void> {
  inFlight = new Map(writes);
  try {
    const changes = usesBrowserStore() ? await writeBrowserFirst(toChanges(writes)) : toChanges(writes);
    inFlightChanges = new Map(changes.map((change) => [change.key, change]));
    if (closing) return;
    const failed = new Set(await bridge.writeComposerDrafts(changes));
    for (const { key, unseen } of changes) {
      if (failed.has(key)) continue;
      browserAhead.delete(key);
      if (!unseen) continue;
      unseenKeys.delete(key);
      unseenKept.add(key);
    }
    retryLater(writes.filter(([key]) => failed.has(key)));
  } catch {
    retryLater(writes);
  } finally {
    inFlight = undefined;
    inFlightChanges = undefined;
  }
}

/** IndexedDB takes the changes first; each draft comes back saying whether
 *  it did, and counts as ahead there until the profile has it too. */
async function writeBrowserFirst(changes: ComposerDraftWrite[]): Promise<ComposerDraftWrite[]> {
  const fresh = changes.filter((change) => change.key !== DRAFT_GENERATION_KEY && !browserAhead.has(change.key));
  for (const change of fresh) browserAhead.add(change.key);
  const taken = await writeBrowserDrafts(changes);
  for (const change of fresh) if (!taken.has(change.key)) browserAhead.delete(change.key);
  return changes.filter((change) => change.key !== DRAFT_GENERATION_KEY).map((change) => withBrowserState(change, taken.has(change.key)));
}

function withBrowserState(change: ComposerDraftWrite, committed: boolean): ComposerDraftWrite {
  if (committed) return { ...change, browser: "committed" };
  return browserAhead.has(change.key) ? { ...change, browser: "unknown" } : change;
}

function toChanges(writes: Iterable<[string, unknown]>): ComposerDraftWrite[] {
  return [...writes].map(([key, value]) => ({
    ...(value === undefined ? { key, remove: true as const } : { key, value }),
    ...(unseenKeys.has(key) ? { unseen: true as const } : {})
  }));
}

function scheduleWrite(key: string, stored: unknown): void {
  touchedComposers.add(draftComposer(key));
  if (!savedShown && !forgottenChat(key) && !unseenKept.has(key)) unseenKeys.add(key);
  retryWrites.delete(key);
  pendingWrites.set(key, stored);
  writeTimer ??= setTimeout(() => void flushWrites(), WRITE_DELAY_MS);
}

/** Writes every draft now. The app waits for it before the window closes,
 *  the app quits or an update restarts it (the main process's flush). */
export function flushComposerDrafts(): Promise<void> {
  return retryFailed();
}

/** The window is closing: what is being written, refused and waiting goes
 *  to the main process at once, which writes it after what it is writing.
 *  A change being written goes as IndexedDB answered for it; for one it has
 *  not answered, or never got, a draft maybe written there says so, and the
 *  profile's copy is then the newer one at the next start. */
export function sendDraftsOnClose(): void {
  closing = true;
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  const waiting = new Map([...retryWrites, ...pendingWrites]);
  const sent = toChanges([...(inFlight ?? [])].filter(([key]) => !waiting.has(key)));
  const changes = [
    ...sent.map((change) => inFlightChanges?.get(change.key) ?? withBrowserState(change, false)),
    ...toChanges(waiting).map((change) => withBrowserState(change, false))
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
