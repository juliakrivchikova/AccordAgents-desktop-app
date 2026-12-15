import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { DRAFT_GENERATION_KEY } from "../../shared/composerDraftCodec";
import { flushComposerDrafts, forgetChatDrafts, isEmptyDraftList, isEmptyDraftText, loadComposerDrafts, sendDraftsOnClose, setStoredDraft, storedDraft } from "./composer-draft-store";

/** IndexedDB as one fake for the whole file (the module keeps it open):
 *  `rows` undefined is one that cannot be read; a write of `refuse` fails. */
const browser: { rows?: Map<string, unknown>; refuse: Set<string>; log: string[] } = { refuse: new Set(), log: [] };
(globalThis as any).indexedDB = { open: () => {
  const request: any = { result: { transaction: () => {
    if (!browser.rows) throw new Error("unreadable");
    const rows = browser.rows;
    const keys: string[] = [];
    const changes: Array<() => unknown> = [];
    const transaction: any = {
      objectStore: () => ({
        put: (value: unknown, key: string) => keys.push(key) && changes.push(() => rows.set(key, value)),
        delete: (key: string) => keys.push(key) && changes.push(() => rows.delete(key)),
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
        const refused = keys.some((key) => browser.refuse.has(String(key)));
        browser.log.push(refused ? "indexeddb refused" : "write indexeddb");
        if (refused) return transaction.onabort();
        for (const change of changes) change();
        transaction.oncomplete();
      })
    };
    return transaction;
  } } };
  setTimeout(() => request.onsuccess());
  return request;
} };

/** A window on `electron`, the main process answering `loaded`, IndexedDB holding `rows`. */
function install(electron: string, answer: Omit<LoadedComposerDrafts, "browserHeld"> & { browserHeld?: string[] }, rows?: Record<string, unknown>) {
  const loaded = { browserHeld: [], ...answer };
  browser.rows = rows && new Map(Object.entries(rows));
  browser.log = [];
  browser.refuse = new Set();
  const calls = { log: browser.log, snapshots: [] as Array<BrowserDraftSnapshot | undefined>, writes: [] as ComposerDraftWrite[][], fail: 0 };
  (globalThis as any).window = { navigator: { userAgent: `AccordAgents Electron/${electron} Chrome` }, consensus: {
    loadComposerDrafts: async (snapshot?: BrowserDraftSnapshot) => { calls.snapshots.push(snapshot); return loaded; },
    writeComposerDrafts: async (writes: ComposerDraftWrite[]) => {
      calls.log.push("write files");
      if (calls.fail > 0 && calls.fail--) throw new Error("disk full");
      calls.writes.push(writes);
      return [];
    },
    writeComposerDraftsOnClose: () => undefined
  } };
  return calls;
}

test("Electron 31: IndexedDB is read first and made to match; writes go to it first, and the profile hears per draft what it took", async () => {
  const calls = install("31.7.7", { drafts: [{ key: "text|chat:a", value: "settled" }], browserWrites: [{ key: "text|chat:a", value: "settled" }] },
    { "text|chat:a": "typed in 1.11.23" });
  await loadComposerDrafts();
  await flushComposerDrafts();
  assert.deepEqual([calls.snapshots, storedDraft("text|chat:a", ""), browser.rows?.get("text|chat:a")],
    [[{ entries: [{ key: "text|chat:a", value: "typed in 1.11.23" }] }], "settled", "settled"]);
  setStoredDraft("text|chat:a", "", "", isEmptyDraftText);
  await flushComposerDrafts();
  browser.refuse = new Set(["images|chat:b"]);
  setStoredDraft("text|chat:b", "fits", "", isEmptyDraftText);
  setStoredDraft("images|chat:b", ["too big"], [], isEmptyDraftList);
  await flushComposerDrafts();
  assert.deepEqual(calls.writes, [[{ key: "text|chat:a", value: "settled", browser: "committed" }], [{ key: "text|chat:a", remove: true, browser: "committed" }],
    [{ key: "text|chat:b", value: "fits", browser: "committed" }, { key: "images|chat:b", value: ["too big"] }]]);
  // The picture IndexedDB refused is tried there again at the next flush.
  assert.deepEqual(calls.log, ["read indexeddb", "write indexeddb", "write files", "write indexeddb", "write files",
    "indexeddb refused", "write indexeddb", "indexeddb refused", "write files", "indexeddb refused"]);
});

test("Electron 45: IndexedDB is never opened; a write the profile refused is sent again", async () => {
  const calls = install("45.7.0", { drafts: [{ key: "text|chat:c", value: "c" }], browserWrites: [] }, { "text|chat:c": "old" });
  await loadComposerDrafts();
  assert.deepEqual([calls.snapshots, storedDraft("text|chat:c", "")], [[undefined], "c"]);
  calls.fail = 1;
  setStoredDraft("text|chat:c", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  await flushComposerDrafts();
  assert.deepEqual([calls.log, calls.writes], [["write files", "write files"], [[{ key: "text|chat:c", value: "edited" }]]]);
});

test("a read that ends late leaves composers changed meanwhile, and the drafts of a chat deleted meanwhile", async () => {
  let answer: (loaded: LoadedComposerDrafts) => void = () => undefined;
  const calls = install("45.7.0", { drafts: [], browserWrites: [] });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:d", "typed while loading", "", isEmptyDraftText);
  setStoredDraft("text|new", "new chat typed while loading", "", isEmptyDraftText);
  forgetChatDrafts("e");
  answer({ drafts: [{ key: "text|chat:d", value: "old" }, { key: "images|chat:d", value: ["old picture"] }, { key: "text|chat:e", value: "deleted chat" },
    { key: "images|chat:e", value: ["deleted picture"] }, { key: "files|new:/repo", value: ["old file"] }], browserWrites: [], browserHeld: [] });
  await loading;
  await flushComposerDrafts();
  assert.deepEqual([storedDraft("text|chat:d", ""), storedDraft("images|chat:d", []), storedDraft("text|chat:e", ""), storedDraft("files|new:/repo", [])],
    ["typed while loading", [], "", []]);
  assert.deepEqual(calls.writes.flat(), [{ key: "text|chat:d", value: "typed while loading", unseen: true },
    { key: "text|new", value: "new chat typed while loading", unseen: true }, { key: "text|chat:e", remove: true }, { key: "images|chat:e", remove: true }]);
  setStoredDraft("text|chat:d", "typed after", "", isEmptyDraftText);
  setStoredDraft("images|chat:d", ["new picture"], [], isEmptyDraftList);
  await flushComposerDrafts();
  assert.deepEqual(calls.writes.at(-1), [{ key: "text|chat:d", value: "typed after" }, { key: "images|chat:d", value: ["new picture"], unseen: true }]);
});

test("Electron 31: when the profile cannot be read, IndexedDB's drafts are shown", async () => {
  install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:h": "only in IndexedDB" });
  (globalThis as any).window.consensus.loadComposerDrafts = async () => { throw new Error("EACCES"); };
  await loadComposerDrafts();
  assert.equal(storedDraft("text|chat:h", ""), "only in IndexedDB");
});

test("Electron 31: IndexedDB not read, or read but not yet settled, is not written; what it lags behind in is written at the flush", async () => {
  const mark = (rows?: Map<string, unknown>) => [...rows ?? []].some(([key]) => String(key) === "accordagents-drafts-generation");
  const unread = install("31.7.7", { drafts: [{ key: "text|chat:u", value: "from the profile" }], browserWrites: [] });
  await loadComposerDrafts();
  setStoredDraft("text|chat:u", "typed", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([unread.log, unread.writes], [["write files"], [[{ key: "text|chat:u", value: "typed" }]]]);
  let answer: ((loaded: LoadedComposerDrafts) => void) | undefined;
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:held": "only in IndexedDB" });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:early", "typed while loading", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.has("text|chat:early"), calls.writes], [false, [[{ key: "text|chat:early", value: "typed while loading", unseen: true }]]]);
  browser.refuse = new Set(["accordagents-drafts-generation"]);
  calls.fail = 1;
  while (!answer) await new Promise((resolve) => setTimeout(resolve));
  answer({ drafts: [], browserWrites: [{ key: DRAFT_GENERATION_KEY, value: "g" }], browserHeld: ["text|chat:held"] });
  await loading;
  await flushComposerDrafts();
  setStoredDraft("text|chat:held", "typed over it", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.get("text|chat:early"), browser.rows?.get("text|chat:held"), mark(browser.rows)], ["typed while loading", "only in IndexedDB", false]);
  browser.refuse = new Set();
  await flushComposerDrafts();
  // The acknowledgement the profile refused at load was sent again at the first flush.
  assert.deepEqual([mark(browser.rows), calls.writes.slice(1)], [true, [[{ key: "text|chat:early", value: "typed while loading", browser: "committed" }],
    [{ key: "text|chat:held", value: "typed over it" }]]]);
});

test("a closing window sends what is being written, as IndexedDB answered for it, and what waits behind it", async () => {
  install("31.7.7", { drafts: [], browserWrites: [] }, {});
  await loadComposerDrafts();
  let release: (failed: string[]) => void = () => undefined;
  const closed: ComposerDraftWrite[][] = [];
  Object.assign((globalThis as any).window.consensus, {
    writeComposerDrafts: () => new Promise((resolve) => { release = resolve; }),
    writeComposerDraftsOnClose: (writes: ComposerDraftWrite[]) => closed.push(writes)
  });
  setStoredDraft("text|chat:f", "first", "", isEmptyDraftText);
  const first = flushComposerDrafts();
  while (!browser.log.includes("write indexeddb")) await new Promise((resolve) => setTimeout(resolve));
  setStoredDraft("text|chat:g", "second", "", isEmptyDraftText);
  void flushComposerDrafts();
  sendDraftsOnClose();
  release([]);
  await first;
  assert.deepEqual(closed, [[{ key: "text|chat:f", value: "first", browser: "committed" }, { key: "text|chat:g", value: "second" }]]);
});
