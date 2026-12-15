import assert from "node:assert/strict";
import test from "node:test";

import type { ComposerDraftEntry, ComposerDraftOwner, StoredComposerDrafts } from "../../shared/types";
import { flushComposerDrafts, isEmptyDraftText, loadComposerDrafts, setStoredDraft, storedDraft } from "./composer-draft-store";

/** IndexedDB as one fake for the whole file (the module keeps it open):
 *  `rows` undefined is one that cannot be read. */
const browser: { rows?: Map<string, unknown>; log: string[] } = { log: [] };
(globalThis as any).indexedDB = { open: () => {
  const request: any = { result: { transaction: () => {
    if (!browser.rows) throw new Error("unreadable");
    const rows = browser.rows;
    const transaction: any = {
      objectStore: () => ({
        put: (value: unknown, key: string) => rows.set(key, value),
        delete: (key: string) => rows.delete(key),
        openCursor: () => {
          browser.log.push("read indexeddb");
          const pending = [...rows];
          const cursor: any = {};
          const step = () => setTimeout(() => {
            const row = pending.shift();
            cursor.result = row && { key: row[0], value: row[1], continue: step };
            cursor.onsuccess();
            if (!row) transaction.oncomplete();
          });
          step();
          return cursor;
        }
      }),
      commit: () => setTimeout(() => { browser.log.push("write indexeddb"); transaction.oncomplete(); })
    };
    return transaction;
  } } };
  setTimeout(() => request.onsuccess());
  return request;
} };

/** The main process's store holding `saved`, and IndexedDB holding `rows`. */
function install(saved: StoredComposerDrafts, rows?: Record<string, unknown>) {
  browser.rows = rows && new Map(Object.entries(rows));
  browser.log = [];
  const calls = { replaced: [] as Array<[ComposerDraftEntry[], ComposerDraftOwner]>, log: browser.log };
  (globalThis as any).window = { consensus: {
    loadComposerDrafts: async () => saved,
    writeComposerDrafts: async () => { calls.log.push("write files"); },
    replaceComposerDrafts: async (entries: ComposerDraftEntry[], owner: ComposerDraftOwner) => { calls.replaced.push([entries, owner]); },
    setComposerDraftsOwner: async (owner: ComposerDraftOwner) => { calls.log.push(`owner ${owner}`); }
  } };
  return calls;
}

test("Electron 31: IndexedDB is current (1.11.23 reads it), the files are made to match, and writes go to both", async () => {
  const calls = install({ drafts: [{ key: "text|chat:a", value: "stale" }], owner: "indexeddb", browserStorePrimary: true },
    { "text|chat:a": "typed in 1.11.23", "text|chat:b": "b" });
  await loadComposerDrafts();
  assert.deepEqual([storedDraft("text|chat:a", ""), storedDraft("text|chat:b", "")], ["typed in 1.11.23", "b"]);
  assert.deepEqual(calls.replaced, [[[{ key: "text|chat:a", value: "typed in 1.11.23" }, { key: "text|chat:b", value: "b" }], "indexeddb"]]);
  setStoredDraft("text|chat:b", "", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual(calls.log, ["read indexeddb", "write indexeddb", "write files"]);
  assert.equal(browser.rows?.has("text|chat:b"), false);
});

test("Electron 31 after Electron 45: the files are current and IndexedDB is restored from them", async () => {
  const calls = install({ drafts: [{ key: "text|chat:c", value: "typed on Electron 45" }], owner: "files", browserStorePrimary: true },
    { "text|chat:c": "stale", "text|chat:gone": "stale" });
  await loadComposerDrafts();
  assert.equal(storedDraft("text|chat:c", ""), "typed on Electron 45");
  assert.deepEqual([...browser.rows ?? []], [["text|chat:c", "typed on Electron 45"]]);
  assert.deepEqual([calls.replaced, calls.log.at(-1)], [[], "owner indexeddb"]);
});

test("Electron 31: an empty IndexedDB never removes the files' drafts", async () => {
  const calls = install({ drafts: [{ key: "text|chat:d", value: "kept" }], owner: "indexeddb", browserStorePrimary: true }, {});
  await loadComposerDrafts();
  assert.deepEqual([storedDraft("text|chat:d", ""), calls.replaced, [...browser.rows ?? []]], ["kept", [], [["text|chat:d", "kept"]]]);
});

test("Electron 45: copies IndexedDB once, marked begun first; afterwards it is never opened and writes go to the files", async () => {
  const first = install({ drafts: [], owner: "indexeddb", browserStorePrimary: false }, { "text|chat:e": "from Electron 31" });
  await loadComposerDrafts();
  assert.deepEqual([first.log, first.replaced], [["owner files-importing", "read indexeddb"], [[[{ key: "text|chat:e", value: "from Electron 31" }], "files"]]]);
  const later = install({ drafts: [{ key: "text|chat:f", value: "kept" }], owner: "files", browserStorePrimary: false }, { "text|chat:f": "old" });
  await loadComposerDrafts();
  setStoredDraft("text|chat:f", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual(later.log, ["write files"]);
  const unreadable = install({ drafts: [], owner: "files-importing", browserStorePrimary: false });
  await loadComposerDrafts();
  assert.deepEqual([unreadable.log, unreadable.replaced], [["owner files-importing"], []]);
});
