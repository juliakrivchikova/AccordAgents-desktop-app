import type { ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { DRAFT_GENERATION_KEY, DRAFT_GENERATION_ROW } from "../../shared/composerDraftCodec";

/**
 * The window's IndexedDB copy of the composer drafts: the only one 1.11.23
 * and older read. Only a window on Electron 31 opens it, and keeps it
 * current next to the profile's files; a newer Electron would change its
 * format, so it reads a copy from the main process instead
 * (composer-draft-store.ts, main/services/composerDraftImport.ts).
 */

const DB_NAME = "accordagents-composer-drafts";
const STORE = "drafts";

let database: Promise<IDBDatabase | undefined> | undefined;

/** Opened once; one that could not be opened is tried again by the next read or write. */
function openDatabase(): Promise<IDBDatabase | undefined> {
  database ??= new Promise((resolve) => {
    const failed = (): void => {
      database = undefined;
      resolve(undefined);
    };
    if (typeof indexedDB === "undefined") {
      failed();
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = failed;
      request.onblocked = failed;
    } catch {
      failed();
    }
  });
  return database;
}

/** Every row it holds (the generation mark too); undefined when it cannot be read. */
export async function readBrowserDrafts(): Promise<ComposerDraftEntry[] | undefined> {
  const db = await openDatabase();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const found: ComposerDraftEntry[] = [];
    try {
      const transaction = db.transaction(STORE, "readonly");
      const cursor = transaction.objectStore(STORE).openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        const key = typeof current.key === "string" ? current.key : isGenerationRow(current.key) ? DRAFT_GENERATION_KEY : undefined;
        if (key !== undefined && current.value !== undefined) found.push({ key, value: current.value });
        current.continue();
      };
      transaction.oncomplete = () => resolve(found);
      transaction.onerror = () => resolve(undefined);
      transaction.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** Applies the changes; true once all are on disk. One draft the database
 *  refuses (a full disk, pictures over its quota) does not take the others
 *  with it: each is then written on its own. */
export async function writeBrowserDrafts(writes: readonly ComposerDraftWrite[]): Promise<boolean> {
  const db = await openDatabase();
  if (!db) return false;
  if (await commit(db, writes)) return true;
  if (writes.length <= 1) return false;
  let all = true;
  for (const write of writes) all = await commit(db, [write]) && all;
  return all;
}

function commit(db: IDBDatabase, writes: readonly ComposerDraftWrite[]): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      for (const write of writes) {
        const key = write.key === DRAFT_GENERATION_KEY ? [...DRAFT_GENERATION_ROW] : write.key;
        if ("remove" in write) store.delete(key);
        else store.put(write.value, key);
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

function isGenerationRow(key: IDBValidKey): boolean {
  return Array.isArray(key) && key.length === 1 && key[0] === DRAFT_GENERATION_ROW[0];
}
