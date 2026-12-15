import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

import type { AppBridge, ComposerDraftEntry, ComposerDraftWrite, StoredComposerDrafts } from "../../shared/types";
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
 * Until 1.11.24-beta.1 they lived only in this window's IndexedDB, which
 * Electron 31 deletes once Electron 45 has opened it. On Electron 31 every
 * draft is still written there too (first), so going back to 1.11.23 keeps
 * them; a newer Electron copies it once and never opens it again. At start
 * the copy the last build kept current is shown and the other made to match
 * (settleDrafts).
 *
 * A key is `<part>|<composer>`: the composer is `chat:<id>` (a chat's own
 * composer), `member:<id>:<participantId>` (a member's session),
 * `thread:<id>:<rootMessageId>` (a thread) or `new` (the New chat screen).
 * The New chat screen also keeps what was chosen on it (new-chat-draft.ts):
 * the main session's provider, its settings and the provider they were made
 * for, and the folder.
 */

const WRITE_DELAY_MS = 200;
const LOAD_TIMEOUT_MS = 1500;

const values = new Map<string, unknown>();
const listeners = new Set<() => void>();
const keyedListeners = new Map<string, Set<() => void>>();
const pendingWrites = new Map<string, unknown>();
/** Drafts changed in this window: a read that ends late never replaces them. */
const touched = new Set<string>();
let writing: Promise<void> = Promise.resolve();
let writeTimer: ReturnType<typeof setTimeout> | undefined;
/** Whether writes go to IndexedDB too (Electron 31), known once the main process answered. */
let browserStorePrimary: Promise<boolean> = Promise.resolve(false);

type DraftBridge = Pick<AppBridge, "loadComposerDrafts" | "writeComposerDrafts" | "replaceComposerDrafts" | "setComposerDraftsOwner">;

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

/** The main process's draft methods; none where there is no window (tests). */
function draftBridge(): DraftBridge | undefined {
  const bridge = typeof window === "undefined" ? undefined : (window.consensus as Partial<DraftBridge> | undefined);
  return bridge?.loadComposerDrafts && bridge.writeComposerDrafts && bridge.replaceComposerDrafts && bridge.setComposerDraftsOwner
    ? bridge as DraftBridge : undefined;
}

/** Reads every saved draft; the app is drawn after it, or after a short
 *  wait when the read is slow. A read that ends later still shows its
 *  drafts, except where the User has typed since (`touched`). */
export async function loadComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  const saved = bridge?.loadComposerDrafts().catch(() => undefined) ?? Promise.resolve(undefined);
  browserStorePrimary = saved.then((stored) => stored?.browserStorePrimary ?? false);
  const read = saved.then((stored) => (bridge && stored ? settleDrafts(bridge, stored) : undefined)).catch(() => undefined);
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS))]);
}

/**
 * Shows the copy the build that ran last kept current, and makes the other
 * one match it. Files count when a newer Electron ran last (on Electron 31
 * its IndexedDB may be stale or deleted). Otherwise IndexedDB does, except
 * when it cannot be read, or is empty while the files are not (deleted under
 * the app): a draft is never removed on its word then. A newer Electron
 * marks the copy begun before it opens IndexedDB (and leaves it closed when
 * it cannot), so a stop halfway is copied again. Drafts changed in this
 * window stay as they are.
 */
async function settleDrafts(bridge: DraftBridge, saved: StoredComposerDrafts): Promise<void> {
  const files = saved.drafts;
  const primary = saved.browserStorePrimary;
  const filesCurrent = saved.owner === "files" || (primary && saved.owner === "files-importing");
  if (!filesCurrent && !primary && !await bridge.setComposerDraftsOwner("files-importing").then(() => true, () => false)) {
    show(files);
    return;
  }
  const browser = filesCurrent && !primary ? undefined : await readBrowserDrafts();
  const fromBrowser = !filesCurrent && browser && !(browser.length === 0 && files.length > 0) ? browser : undefined;
  show(fromBrowser ?? files);
  const keep = (entry: ComposerDraftEntry) => !touched.has(entry.key);
  if (fromBrowser) {
    await bridge.replaceComposerDrafts(fromBrowser, primary ? "indexeddb" : "files", [...touched]);
  } else if (primary && browser) {
    const wanted = new Set(files.map((entry) => entry.key));
    const restore: ComposerDraftWrite[] = [
      ...browser.filter((entry) => !wanted.has(entry.key) && keep(entry)).map((entry) => ({ key: entry.key, remove: true as const })),
      ...files.filter(keep)
    ];
    if (await writeBrowserDrafts(restore)) await bridge.setComposerDraftsOwner("indexeddb");
  } else if (!primary && browser) {
    await bridge.setComposerDraftsOwner("files");
  }
}

function show(drafts: readonly ComposerDraftEntry[]): void {
  for (const { key, value } of drafts) {
    if (!touched.has(key)) values.set(key, value);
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
 *  disk (or could not be written). */
function flushWrites(): Promise<void> {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  if (pendingWrites.size > 0) {
    const writes = [...pendingWrites];
    pendingWrites.clear();
    writing = writing.then(() => writeBatch(writes)).catch(() => undefined);
  }
  return writing;
}

/** Writes IndexedDB first on Electron 31 (a stop between the two leaves it
 *  the newer copy, which the next start shows), then the profile. A draft
 *  IndexedDB refuses (pictures over its quota) makes the files the copy the
 *  next start shows. Each draft is written on its own: one the disk refuses
 *  stays only in this window, the others are kept. */
async function writeBatch(writes: Array<[string, unknown]>): Promise<void> {
  const bridge = draftBridge();
  const changes = writes.map(([key, value]): ComposerDraftWrite => (value === undefined ? { key, remove: true } : { key, value }));
  if (await browserStorePrimary && !await writeBrowserDrafts(changes)) await bridge?.setComposerDraftsOwner("files").catch(() => undefined);
  await bridge?.writeComposerDrafts(changes);
}

function scheduleWrite(key: string, stored: unknown): void {
  touched.add(key);
  pendingWrites.set(key, stored);
  writeTimer ??= setTimeout(() => void flushWrites(), WRITE_DELAY_MS);
}

/** Writes every draft now. The app waits for it before the window closes,
 *  the app quits or an update restarts it (the main process's flush). */
export function flushComposerDrafts(): Promise<void> {
  return flushWrites();
}

if (typeof window !== "undefined") {
  // A window closed some other way: what was typed last is written too.
  window.addEventListener("pagehide", () => void flushWrites());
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
  let changed = false;
  for (const key of [...values.keys()]) {
    const composer = key.slice(key.indexOf("|") + 1);
    if (composer.split(":")[1] === conversationId) {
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
