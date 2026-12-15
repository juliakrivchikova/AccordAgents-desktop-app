import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

import type { AppBridge, BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { browserStoreIsPrimary } from "../../shared/composerDraftCodec";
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
/** Composers changed in this window: a read that ends late shows none of their parts. */
const touchedComposers = new Set<string>();
/** Chats deleted in this window: a read that ends late shows and keeps none of their drafts. */
const forgottenChats = new Set<string>();
/** The changes being written, sent again by a closing window. */
let inFlight: Map<string, unknown> | undefined;
let closing = false;
let writing: Promise<void> = Promise.resolve();
let writeTimer: ReturnType<typeof setTimeout> | undefined;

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

function composerOf(key: string): string {
  return key.slice(key.indexOf("|") + 1);
}

function chatOf(key: string): string | undefined {
  return composerOf(key).split(":")[1];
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
 *  drafts, except in composers the User has changed since. On Electron 31
 *  IndexedDB is read first and then made to match the settled drafts. */
export async function loadComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge) return;
  const read = (async () => {
    const browser = usesBrowserStore() ? await readBrowserSnapshot() : undefined;
    const loaded = await bridge.loadComposerDrafts(browser);
    show(loaded.drafts);
    const browserWrites = loaded.browserWrites.filter((write) => !touchedComposers.has(composerOf(write.key)) && !forgottenChat(write.key));
    if (browserWrites.length > 0) await writeBrowserDrafts(browserWrites);
  })().catch(() => undefined);
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS))]);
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
    if (touchedComposers.has(composerOf(key)) || !key.includes("|")) continue;
    if (forgottenChat(key)) scheduleWrite(key, undefined);
    else values.set(key, value);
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
 *  disk, or failed (it is then tried again a little later). */
function flushWrites(): Promise<void> {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  if (pendingWrites.size > 0) {
    const writes = [...pendingWrites];
    pendingWrites.clear();
    writing = writing.then(() => writeBatch(writes));
  }
  return writing;
}

/** Writes IndexedDB first on Electron 31, then the profile, telling the main
 *  process whether IndexedDB took them: a draft it refused (pictures over its
 *  quota) is then the profile's newer copy, which the next start writes to
 *  IndexedDB again. A batch the profile refused waits for the next try. */
async function writeBatch(writes: Array<[string, unknown]>): Promise<void> {
  const bridge = draftBridge();
  if (!bridge || closing) return;
  inFlight = new Map(writes);
  const changes = toChanges(writes);
  try {
    const committed = usesBrowserStore() ? await writeBrowserDrafts(changes) : false;
    if (!closing) await bridge.writeComposerDrafts(changes, committed);
  } catch {
    for (const [key, value] of writes) if (!pendingWrites.has(key)) pendingWrites.set(key, value);
    writeTimer ??= setTimeout(() => void flushWrites(), RETRY_DELAY_MS);
  } finally {
    inFlight = undefined;
  }
}

function toChanges(writes: Iterable<[string, unknown]>): ComposerDraftWrite[] {
  return [...writes].map(([key, value]) => (value === undefined ? { key, remove: true } : { key, value }));
}

function scheduleWrite(key: string, stored: unknown): void {
  touchedComposers.add(composerOf(key));
  pendingWrites.set(key, stored);
  writeTimer ??= setTimeout(() => void flushWrites(), WRITE_DELAY_MS);
}

/** Writes every draft now. The app waits for it before the window closes,
 *  the app quits or an update restarts it (the main process's flush). */
export function flushComposerDrafts(): Promise<void> {
  return flushWrites();
}

if (typeof window !== "undefined") {
  // A window closing: what is being written and what waits goes to the main
  // process at once, which writes it after what it is writing. IndexedDB may
  // not finish; the profile's copy is then the newer one at the next start.
  window.addEventListener("pagehide", () => {
    closing = true;
    if (writeTimer !== undefined) clearTimeout(writeTimer);
    const changes = new Map([...(inFlight ?? []), ...pendingWrites]);
    pendingWrites.clear();
    if (changes.size > 0) draftBridge()?.writeComposerDraftsOnClose(toChanges(changes));
  });
}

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
