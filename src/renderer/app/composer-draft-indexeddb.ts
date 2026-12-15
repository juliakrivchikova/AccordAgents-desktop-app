import type { ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";

/**
 * The window's IndexedDB copy of the composer drafts: the only one 1.11.23
 * and older read. Builds on Electron 31 keep it current next to the
 * profile's files; a newer Electron opens it only to copy it once
 * (composer-draft-store.ts, main/services/composerDrafts.ts).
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
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = failed;
    request.onblocked = failed;
  });
  return database;
}

/** Every draft it holds; undefined when it cannot be read. */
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
        if (typeof current.key === "string" && current.value !== undefined) found.push({ key: current.key, value: current.value });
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
        if ("remove" in write) store.delete(write.key);
        else store.put(write.value, write.key);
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
