import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { flushComposerDrafts, forgetChatDrafts, isEmptyDraftText, loadComposerDrafts, setStoredDraft, storedDraft } from "./composer-draft-store";

/** IndexedDB as one fake for the whole file (the module keeps it open):
 *  `rows` undefined is one that cannot be read; `refuse` fails writes. */
const browser: { rows?: Map<string, unknown>; refuse?: boolean; log: string[] } = { log: [] };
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
      commit: () => setTimeout(() => {
        browser.log.push(browser.refuse ? "indexeddb refused" : "write indexeddb");
        if (browser.refuse) transaction.onabort(); else transaction.oncomplete();
      })
    };
    return transaction;
  } } };
  setTimeout(() => request.onsuccess());
  return request;
} };

/** A window on `electron`, the main process answering `loaded`, IndexedDB holding `rows`. */
function install(electron: string, loaded: LoadedComposerDrafts, rows?: Record<string, unknown>) {
  browser.rows = rows && new Map(Object.entries(rows));
  browser.log = [];
  browser.refuse = false;
  const calls = { log: browser.log, snapshots: [] as Array<BrowserDraftSnapshot | undefined>, writes: [] as Array<[ComposerDraftWrite[], boolean]>, fail: 0 };
  (globalThis as any).window = { navigator: { userAgent: `AccordAgents Electron/${electron} Chrome` }, consensus: {
    loadComposerDrafts: async (snapshot?: BrowserDraftSnapshot) => { calls.snapshots.push(snapshot); return loaded; },
    writeComposerDrafts: async (writes: ComposerDraftWrite[], committed: boolean) => {
      calls.log.push("write files");
      if (calls.fail > 0 && calls.fail--) throw new Error("disk full");
      calls.writes.push([writes, committed]);
    },
    writeComposerDraftsOnClose: () => undefined
  } };
  return calls;
}

test("Electron 31: IndexedDB is read first and made to match; writes go to it first, and the profile hears whether it took them", async () => {
  const calls = install("31.7.7", { drafts: [{ key: "text|chat:a", value: "settled" }], browserWrites: [{ key: "text|chat:a", value: "settled" }] },
    { "text|chat:a": "typed in 1.11.23" });
  await loadComposerDrafts();
  assert.deepEqual([calls.snapshots, storedDraft("text|chat:a", ""), browser.rows?.get("text|chat:a")],
    [[{ entries: [{ key: "text|chat:a", value: "typed in 1.11.23" }] }], "settled", "settled"]);
  setStoredDraft("text|chat:a", "", "", isEmptyDraftText);
  await flushComposerDrafts();
  browser.refuse = true;
  setStoredDraft("text|chat:b", "too big", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual(calls.writes, [[[{ key: "text|chat:a", remove: true }], true], [[{ key: "text|chat:b", value: "too big" }], false]]);
  assert.deepEqual(calls.log, ["read indexeddb", "write indexeddb", "write indexeddb", "write files", "indexeddb refused", "write files"]);
});

test("Electron 45: IndexedDB is never opened; a write the profile refused is sent again", async () => {
  const calls = install("45.7.0", { drafts: [{ key: "text|chat:c", value: "c" }], browserWrites: [] }, { "text|chat:c": "old" });
  await loadComposerDrafts();
  assert.deepEqual([calls.snapshots, storedDraft("text|chat:c", "")], [[undefined], "c"]);
  calls.fail = 1;
  setStoredDraft("text|chat:c", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  await flushComposerDrafts();
  assert.deepEqual([calls.log, calls.writes], [["write files", "write files"], [[[{ key: "text|chat:c", value: "edited" }], false]]]);
});

test("a read that ends late leaves composers changed meanwhile, and the drafts of a chat deleted meanwhile", async () => {
  let answer: (loaded: LoadedComposerDrafts) => void = () => undefined;
  const calls = install("45.7.0", { drafts: [], browserWrites: [] });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:d", "typed while loading", "", isEmptyDraftText);
  forgetChatDrafts("e");
  answer({ drafts: [{ key: "text|chat:d", value: "old" }, { key: "images|chat:d", value: ["old picture"] }, { key: "text|chat:e", value: "deleted chat" }], browserWrites: [] });
  await loading;
  await flushComposerDrafts();
  assert.deepEqual([storedDraft("text|chat:d", ""), storedDraft("images|chat:d", []), storedDraft("text|chat:e", "")], ["typed while loading", [], ""]);
  assert.deepEqual(calls.writes.flatMap(([writes]) => writes), [{ key: "text|chat:d", value: "typed while loading" }, { key: "text|chat:e", remove: true }]);
});
