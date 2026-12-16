import type { ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { asideDraftOf, DRAFT_GENERATION_KEY, draftComposer, draftKeyOfRow, draftRowKey } from "../../shared/composerDraftCodec";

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

/** Opened once; one that could not be opened, or that was closed, is
 *  opened again by the next read or write. */
function openDatabase(): Promise<IDBDatabase | undefined> {
  if (database) return database;
  const opening = new Promise<IDBDatabase | undefined>((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(undefined);
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
  const forget = (): void => {
    if (database === opening) database = undefined;
  };
  database = opening;
  void opening.then((db) => {
    if (!db) return forget();
    db.onclose = forget;
    db.onversionchange = () => {
      db.close();
      forget();
    };
  });
  return opening;
}

/** Every row it holds (the generation mark and values kept aside too);
 *  undefined when it cannot be read. */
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
        const key = draftKeyOfRow(current.key);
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

/** Applies the changes and returns the keys of those now on disk. One
 *  composer the database refuses (a full disk, pictures over its quota) does
 *  not take the others with it: each composer is then written on its own,
 *  whole or not at all, so 1.11.23 never sees parts of two versions. */
export async function writeBrowserDrafts(writes: readonly ComposerDraftWrite[]): Promise<Set<string>> {
  const taken = new Set<string>();
  const db = await openDatabase();
  if (!db) return taken;
  if (await commit(db, writes)) return new Set(writes.map((write) => write.key));
  const composers = new Map<string, ComposerDraftWrite[]>();
  for (const write of writes) composers.set(composerOf(write.key), [...composers.get(composerOf(write.key)) ?? [], write]);
  if (composers.size <= 1) return taken;
  for (const group of composers.values()) {
    if (await commit(db, group)) for (const write of group) taken.add(write.key);
  }
  return taken;
}

function composerOf(key: string): string {
  if (key === DRAFT_GENERATION_KEY) return key;
  return draftComposer(asideDraftOf(key) ?? key);
}

/** All the writes or none: a write that throws (a value that cannot be
 *  stored) aborts the ones queued before it. */
function commit(db: IDBDatabase, writes: readonly ComposerDraftWrite[]): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let transaction: IDBTransaction | undefined;
    try {
      transaction = db.transaction(STORE, "readwrite");
      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => resolve(false);
      transaction.onabort = () => resolve(false);
      const store = transaction.objectStore(STORE);
      for (const write of writes) {
        const key = draftRowKey(write.key);
        if ("remove" in write) store.delete(key);
        else store.put(write.value, key);
      }
      transaction.commit();
    } catch {
      try {
        transaction?.abort();
      } catch {
        // Already finished or aborted: it took none of the writes.
      }
      resolve(false);
    }
  });
}
