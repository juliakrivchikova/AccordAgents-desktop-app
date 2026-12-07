import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

/**
 * Unsent composer drafts: text, picked skills, plugins and files, and
 * attached pictures, per composer. They stay when the User switches to
 * another chat or session and when she quits the app, as Claude Code and
 * Codex keep an unsent prompt (the User, 2026-11-30). Kept in this window's
 * memory and written to IndexedDB (pictures are too big for localStorage);
 * read once before the app is drawn, so every composer starts with its draft.
 *
 * A key is `<part>|<composer>`: the composer is `chat:<id>` (a chat's own
 * composer), `member:<id>:<participantId>` (a member's session),
 * `thread:<id>:<rootMessageId>` (a thread) or `new` (the New chat screen).
 * The New chat screen also keeps what was chosen on it (new-chat-draft.ts):
 * the main session's provider, its settings and the provider they were made
 * for, and the folder.
 */

const DB_NAME = "accordagents-composer-drafts";
const STORE = "drafts";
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
let database: Promise<IDBDatabase | undefined> | undefined;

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

function openDatabase(): Promise<IDBDatabase | undefined> {
  database ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(undefined);
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
    request.onblocked = () => resolve(undefined);
  });
  return database;
}

/** Reads every saved draft; the app is drawn after it, or after a short
 *  wait when the database is slow. A read that ends later still shows its
 *  drafts, except where the User has typed since (`touched`). */
export async function loadComposerDrafts(): Promise<void> {
  const read = (async (): Promise<void> => {
    const db = await openDatabase();
    if (!db) return;
    const saved = await new Promise<Array<[string, unknown]>>((resolve) => {
      const found: Array<[string, unknown]> = [];
      try {
        const transaction = db.transaction(STORE, "readonly");
        const cursor = transaction.objectStore(STORE).openCursor();
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current) return;
          if (typeof current.key === "string") found.push([current.key, current.value]);
          current.continue();
        };
        transaction.oncomplete = () => resolve(found);
        transaction.onerror = () => resolve([]);
        transaction.onabort = () => resolve([]);
      } catch {
        // A database it cannot read (closed, no store): no drafts, the app
        // still opens.
        resolve([]);
      }
    });
    for (const [key, value] of saved) {
      if (!touched.has(key)) values.set(key, value);
    }
    notify();
  })();
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS))]);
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

async function writeBatch(writes: Array<[string, unknown]>): Promise<void> {
  const db = await openDatabase();
  if (!db || await commitWrites(db, writes) || writes.length === 1) return;
  // One draft the database refuses (a full disk, pictures over its quota)
  // must not take the others with it: each is written on its own, and one
  // that still fails stays only in this window.
  for (const write of writes) await commitWrites(db, [write]);
}

function commitWrites(db: IDBDatabase, writes: Array<[string, unknown]>): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      for (const [key, value] of writes) {
        if (value === undefined) store.delete(key);
        else store.put(value, key);
      }
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
      transaction.commit();
    } catch {
      resolve(false);
    }
  });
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
