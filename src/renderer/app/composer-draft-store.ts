import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

import type { AppBridge, ComposerDraftEntry, ComposerDraftWrite, LoadedComposerDrafts, SharedDraft } from "../../shared/types";
import { browserOnlyDraftKey, draftComposer, type DRAFT_PARTS } from "../../shared/composerDraftCodec";
import { notify, subscribeKey } from "./composer-draft-listeners";
import {
  browserChanged, browserHeard, browserLoaded, browserReadFor, browserReadPending, browserStateOf, browserWaited, readBrowserSnapshot, usesBrowserStore, writeBrowser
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
 * The window queues drafts, not values: a change marks its draft as not
 * written, and each write takes the drafts' values when it is sent, a
 * composer's refused drafts with it, so an answer about an older value never
 * outweighs a newer one.
 *
 * A key is `<part>|<composer>`; the composer is `chat:<id>`,
 * `member:<id>:<participantId>`, `thread:<id>:<rootMessageId>`, `files:<id>`
 * (comments being written: comments/use-comment-drafts.ts; words of a paper
 * being changed: artifacts/use-words-edit.ts) or `new` (the
 * New chat screen, which also keeps what was chosen on it: new-chat-draft.ts).
 *
 * A paper in a window of its own shows the same drafts as its chat: while
 * there is one, each change goes to the other windows at once (`shareDrafts`),
 * and only the window it was made in writes it.
 */

const WRITE_DELAY_MS = 200;
const RETRY_DELAY_MS = 5000;
const LOAD_TIMEOUT_MS = 1500;
/** A flush before IndexedDB was read waits this long for it (inside the app's 2 s save, the profile written meanwhile). */
const FLUSH_READ_WAIT_MS = 1800;
/** This page's own: the profile replaces a composer's saved version with the window's once per page (`unseen`). */
const WINDOW_SESSION = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const values = new Map<string, unknown>();
/** What is written for each draft the window has (a picture's blob address lives only as long as the window). */
const onDisk = new Map<string, unknown>();
/** Drafts the profile does not have as the window has them. */
const dirty = new Set<string>();
/** Drafts the profile refused: sent again a little later, and with any newer write of their composer. */
const refused = new Set<string>();
/** Composers changed in this window: a read that ends late shows none of their parts. */
const touchedComposers = new Set<string>();
/** Chats deleted in this window: a read that ends late shows and keeps none of their drafts. */
const forgottenChats = new Set<string>();
/** Composers whose next write is the window's version whole (`unseen`: the profile keeps its saved
 *  version aside and takes this one): changed before the saved drafts were shown, or shown from
 *  IndexedDB when the profile could not be read; until one such write is taken (`replaced`). */
const whole = new Set<string>();
const replaced = new Set<string>();
/** Drafts another window changed while the saved ones were read: those are older. */
const shared = new Set<string>();
let isSharing = false;
let savedShown = false;
let shownFromBrowser = false;
/** The drafts being written (a closing window sends them again). */
let inFlight: readonly string[] = [];
let closing = false;
let writing: Promise<void> = Promise.resolve();
let browserWriting: Promise<void> = Promise.resolve();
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
 *  shows its drafts but in composers changed since: those stay as the window has them (the profile
 *  keeps their saved version aside). On Electron 31 IndexedDB is read first and then made to match;
 *  when the profile cannot be read, IndexedDB's drafts are shown. */
export async function loadComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge) return;
  savedShown = false;
  shownFromBrowser = false;
  const read = (async () => {
    const browser = usesBrowserStore() ? await readBrowserSnapshot() : undefined;
    const loaded: LoadedComposerDrafts = await bridge.loadComposerDrafts(browser, WINDOW_SESSION).catch((error: unknown) => {
      if (!browser || !("entries" in browser)) throw error;
      shownFromBrowser = true;
      return { drafts: browser.entries.filter((entry) => !browserOnlyDraftKey(entry.key)), browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: true };
    });
    show(loaded.drafts);
    savedShown = true;
    browserLoaded(loaded, (composer) => touchedComposers.has(composer));
    await flushWrites();
  })().catch(() => undefined);
  if (!await Promise.race([read.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS, false))])) browserWaited();
}

/** A window of papers starts with what the profile has: the app's window, which wrote it there, settled it at its own start. */
export async function loadSavedDrafts(): Promise<void> {
  shareDrafts(true);
  savedShown = true;
  show(await window.consensus.readComposerDrafts());
}

/** Whether another window shows what is typed in this one. */
export function shareDrafts(shares: boolean): void {
  isSharing = shares;
}

if (typeof window !== "undefined") window.consensus?.onComposerDraftShared?.((draft) => {
  const { key } = draft;
  shared.add(key);
  revokePictures(values.get(key));
  if ("remove" in draft) {
    values.delete(key);
    onDisk.delete(key);
  } else {
    values.set(key, draft.value);
    onDisk.set(key, draft.value);
  }
  notify(key);
});

function forgottenChat(key: string): boolean {
  const chat = chatOf(key);
  return chat !== undefined && forgottenChats.has(chat);
}

/** A composer changed before the saved drafts came stays as the User sees it. */
function show(drafts: readonly ComposerDraftEntry[]): void {
  for (const { key, value } of drafts) {
    if (browserOnlyDraftKey(key) || !key.includes("|")) continue;
    if (forgottenChat(key)) scheduleWrite(key, undefined);
    else if (!touchedComposers.has(draftComposer(key)) && !shared.has(key)) {
      values.set(key, value);
      onDisk.set(key, value);
    }
  }
  notify();
}

/** The window's version of a composer: what is written for each of its drafts. */
function windowVersion(composer: string): Map<string, unknown> {
  return new Map([...onDisk].filter(([key]) => draftComposer(key) === composer));
}

/** Writes what changed: to IndexedDB at once, apart from the profile, then to the profile, the
 *  values as they are when sent; resolves once it is on disk or failed. */
function flushWrites(): Promise<void> {
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  const browser = inBrowserTurn();
  writing = writing.then(() => browser).then(writePending);
  return writing;
}

/** IndexedDB's writes go one after another, apart from the profile's; the
 *  drafts it took are written to the profile next, which then hears it took them. */
function inBrowserTurn(): Promise<void> {
  const turn = browserWriting.then(() => writeBrowser(windowVersion)).then((taken) => {
    if (!closing) for (const key of taken) dirty.add(key);
  }).catch(() => undefined);
  browserWriting = turn;
  return turn;
}

/** The refused drafts join what waits. */
function retryFailed(): Promise<void> {
  takeRefused();
  return flushWrites();
}

function takeRefused(): void {
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  retryTimer = undefined;
  for (const key of refused) dirty.add(key);
  refused.clear();
}

/** The drafts to write: those changed, and the refused ones of their composers. */
function takeDirty(): string[] {
  const composers = new Set([...dirty].map(draftComposer));
  const keys = [...new Set([...dirty, ...[...refused].filter((key) => composers.has(draftComposer(key)))])];
  dirty.clear();
  for (const key of keys) refused.delete(key);
  return keys;
}

async function writePending(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge || closing || dirty.size === 0) return;
  const changes = toChanges(takeDirty()).map(browserStateOf);
  inFlight = changes.map((change) => change.key);
  let failed: string[];
  try {
    const answer: unknown = await bridge.writeComposerDrafts(changes, WINDOW_SESSION);
    failed = Array.isArray(answer) ? answer as string[] : inFlight.slice();
  } catch {
    failed = inFlight.slice();
  } finally {
    inFlight = [];
  }
  browserHeard(changes.filter((change) => !failed.includes(change.key)));
  for (const composer of new Set(changes.filter((change) => change.unseen).map((change) => draftComposer(change.key)))) {
    if (changes.some((change) => draftComposer(change.key) === composer && failed.includes(change.key))) continue;
    whole.delete(composer);
    replaced.add(composer);
  }
  for (const key of failed) refused.add(key);
  if (refused.size > 0) retryTimer ??= setTimeout(() => void retryFailed(), RETRY_DELAY_MS);
}

/** Each draft as the window has it now; a composer to be written whole goes with all its drafts. */
function toChanges(keys: readonly string[]): ComposerDraftWrite[] {
  const changes: ComposerDraftWrite[] = [];
  for (const composer of new Set(keys.map(draftComposer))) {
    const replacing = whole.has(composer);
    const own = keys.filter((key) => draftComposer(key) === composer);
    const drafts = replacing ? [...new Set([...own, ...windowVersion(composer).keys()])] : own;
    for (const key of drafts) {
      changes.push({ ...(onDisk.has(key) ? { key, value: onDisk.get(key) } : { key, remove: true as const }), ...(replacing ? { unseen: WINDOW_SESSION } : {}) });
    }
  }
  return changes;
}

function scheduleWrite(key: string, kept: unknown): void {
  const composer = draftComposer(key);
  touchedComposers.add(composer);
  if ((!savedShown || shownFromBrowser) && !forgottenChat(key) && !replaced.has(composer)) whole.add(composer);
  if (kept === undefined) onDisk.delete(key);
  else onDisk.set(key, kept);
  dirty.add(key);
  if (isSharing) window.consensus.shareComposerDraft(kept === undefined ? { key, remove: true } : { key, value: kept } satisfies SharedDraft);
  browserChanged([composer]);
  writeTimer ??= setTimeout(() => void flushWrites(), WRITE_DELAY_MS);
}

/** Writes every draft now, what was refused once more, and to IndexedDB what it lags behind in
 *  (before it was read, once it is, within the save's time). The app waits for it before the window
 *  closes, the app quits or an update restarts it (the main process's flush). */
export function flushComposerDrafts(): Promise<void> {
  const bridge = draftBridge();
  if (!bridge) return writing;
  takeRefused();
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  // IndexedDB first; while it is still being read, the profile is written meanwhile and then hears what IndexedDB took.
  const unread = browserReadPending();
  const browser = browserReadFor(FLUSH_READ_WAIT_MS).then(inBrowserTurn);
  writing = writing.then(() => (unread ? writePending() : browser)).then(() => browser).then(writePending).then(() => {
    takeRefused();
    return writePending();
  }).then(inBrowserTurn);
  return writing;
}

/** The window is closing: what is being written, refused and waiting goes to the main process at
 *  once, with what IndexedDB holds of it. */
export function sendDraftsOnClose(): void {
  closing = true;
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  const changes = toChanges([...new Set([...inFlight, ...refused, ...dirty])]).map(browserStateOf);
  dirty.clear();
  refused.clear();
  if (changes.length > 0) draftBridge()?.writeComposerDraftsOnClose(changes, WINDOW_SESSION);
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
    if (!values.has(key) && !onDisk.has(key)) return;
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
  for (const key of new Set([...values.keys(), ...onDisk.keys()])) {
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
