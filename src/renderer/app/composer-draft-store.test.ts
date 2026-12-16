import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserDraftSnapshot, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { DRAFT_GENERATION_KEY } from "../../shared/composerDraftCodec";
import { flushComposerDrafts, forgetChatDrafts, isEmptyDraftList, isEmptyDraftText, loadComposerDrafts, sendDraftsOnClose, setStoredDraft, storedDraft } from "./composer-draft-store";
import { composerDraftsSealed, sealComposerDrafts, unsealComposerDrafts } from "./composer-draft-seal";

/** IndexedDB as one fake for the whole file (the module keeps it open):
 *  `rows` undefined is one that cannot be read; a write of `refuse` fails, one of `throwOn` throws; a
 *  read takes `readDelay` ms, a commit `commitDelay` ms; a transaction neither committed nor aborted commits once the code returns. */
const browser: { rows?: Map<string, unknown>; refuse: Set<string>; log: string[]; readDelay?: number; commitDelay?: number; throwOn?: string } = { refuse: new Set(), log: [] };
(globalThis as any).indexedDB = { open: () => {
  const request: any = { result: { transaction: () => {
    if (!browser.rows) throw new Error("unreadable");
    const rows = browser.rows;
    const keys: string[] = [];
    const changes: Array<() => unknown> = [];
    const row = (key: string) => [...rows.keys()].find((each) => JSON.stringify(each) === JSON.stringify(key)) ?? key;
    let ended = false;
    setTimeout(() => !ended && changes.length > 0 && changes.forEach((change) => change()));
    const transaction: any = {
      abort: () => { ended = true; setTimeout(() => transaction.onabort()); },
      objectStore: () => ({
        put: (value: unknown, key: string) => {
          if (String(key) === browser.throwOn) throw new Error("DataCloneError");
          return keys.push(key) && changes.push(() => rows.set(row(key), value));
        },
        delete: (key: string) => keys.push(key) && changes.push(() => rows.delete(row(key))),
        openCursor: () => {
          browser.log.push("read indexeddb");
          const pending = [...rows];
          const cursor: any = {};
          const step = (delay = 0) => setTimeout(() => {
            const row = pending.shift();
            cursor.result = row && { key: row[0], value: row[1], continue: () => step() };
            cursor.onsuccess();
            if (!row) transaction.oncomplete();
          }, delay);
          step(browser.readDelay);
          return cursor;
        }
      }),
      commit: () => (ended = true) && setTimeout(() => {
        const refused = keys.some((key) => browser.refuse.has(String(key)));
        browser.log.push(refused ? "indexeddb refused" : "write indexeddb");
        if (refused) return transaction.onabort();
        for (const change of changes) change();
        transaction.oncomplete();
      }, browser.commitDelay)
    };
    return transaction;
  } } };
  setTimeout(() => request.onsuccess());
  return request;
} };

/** Writes as compared here: a change made before the drafts came carries the page's id, shown as `true`. */
const pageless = (writes: ComposerDraftWrite[]) => writes.map((write) => (write.unseen ? { ...write, unseen: true } : write));
const asideRows = () => [...browser.rows ?? []].filter(([key]) => Array.isArray(key)).map(([key, value]) => [(key as string[])[1], value]);
const asideIds = () => new Set([...browser.rows?.keys() ?? []].filter(Array.isArray).map((key) => (key as string[])[2]));
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** A window on `electron`, the main process answering `loaded`, IndexedDB holding `rows`. */
type Answer = Pick<LoadedComposerDrafts, "drafts" | "browserWrites"> & Partial<LoadedComposerDrafts>;

function install(electron: string, answer: Answer, rows?: Record<string, unknown>) {
  const loaded: LoadedComposerDrafts = { browserHeld: [], browserUnsaved: [], browserRead: true, ...answer };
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
  setStoredDraft("text|chat:n", "another composer", "", isEmptyDraftText);
  await flushComposerDrafts();
  // IndexedDB takes a composer whole or not at all: 1.11.23 never sees "fits" with the picture before it.
  assert.deepEqual(calls.writes, [[{ key: "text|chat:a", value: "settled", browser: "committed" }], [{ key: "text|chat:a", remove: true, browser: "committed" }],
    [{ key: "text|chat:b", value: "fits" }, { key: "images|chat:b", value: ["too big"] }, { key: "text|chat:n", value: "another composer", browser: "committed" }]]);
  // The composer IndexedDB refused is tried there again at the next flush.
  assert.deepEqual(calls.log, ["read indexeddb", "write indexeddb", "write files", "write indexeddb", "write files",
    "indexeddb refused", "indexeddb refused", "write indexeddb", "write files", "indexeddb refused"]);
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

test("a read that ends late leaves composers changed meanwhile as they are seen, and the drafts of a chat deleted meanwhile", async () => {
  let answer: (loaded: Answer) => void = () => undefined;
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
  // A composer changed meanwhile goes as the window has it (the profile keeps its saved version aside whole and empties the parts it lacks).
  assert.deepEqual(pageless(calls.writes.flat()), [{ key: "text|chat:d", value: "typed while loading", unseen: true },
    { key: "text|new", value: "new chat typed while loading", unseen: true }, { key: "text|chat:e", remove: true }, { key: "images|chat:e", remove: true }]);
  setStoredDraft("text|chat:d", "typed after", "", isEmptyDraftText);
  setStoredDraft("images|chat:d", ["new picture"], [], isEmptyDraftList);
  await flushComposerDrafts();
  assert.deepEqual(calls.writes.at(-1), [{ key: "text|chat:d", value: "typed after" }, { key: "images|chat:d", value: ["new picture"] }]);
});

test("Electron 31: when the profile cannot be read, IndexedDB's drafts are shown, never the values it moved to rows of their own", async () => {
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:h": "only in IndexedDB", "text|chat:i": "shown", "images|chat:i": ["pic"] });
  browser.rows?.set(["accordagents-drafts-aside", "text|chat:h", "i1"] as unknown as string, "kept aside");
  let fail: (() => void) | undefined;
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((_resolve, reject) => { fail = () => reject(new Error("EACCES")); });
  const loading = loadComposerDrafts();
  setStoredDraft("images|chat:h", ["added while loading"], [], isEmptyDraftList);
  while (!fail) await new Promise((resolve) => setTimeout(resolve));
  fail();
  await loading;
  await flushComposerDrafts();
  // A composer shown from IndexedDB goes whole at its first change: the profile bases nothing on what the window did not show.
  setStoredDraft("text|chat:i", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([storedDraft("text|chat:i", ""), storedDraft("text|chat:h", ""), asideRows(), pageless(calls.writes.flat()).map(({ key, unseen }) => [key, unseen])],
    ["edited", "", [["text|chat:h", "kept aside"], ["text|chat:h", "only in IndexedDB"]], [["images|chat:h", true], ["text|chat:h", true], ["text|chat:i", true], ["images|chat:i", true]]]);
});

test("Electron 31: IndexedDB not read is not written; a flush before the drafts came writes the profile while it is read, then it; a value only it holds is moved to a row of its own first", async () => {
  const mark = (rows?: Map<string, unknown>) => [...rows ?? []].some(([key]) => String(key) === "accordagents-drafts-generation");
  const unread = install("31.7.7", { drafts: [{ key: "text|chat:u", value: "from the profile" }], browserWrites: [] });
  await loadComposerDrafts();
  setStoredDraft("text|chat:u", "typed", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([unread.log, unread.writes], [["write files"], [[{ key: "text|chat:u", value: "typed" }]]]);
  let answer: ((loaded: Answer) => void) | undefined;
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:held": "only in IndexedDB" });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:early", "typed while loading", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.has("text|chat:early"), pageless(calls.writes.flat())], [true,
    [{ key: "text|chat:early", value: "typed while loading", unseen: true }, { key: "text|chat:early", value: "typed while loading", browser: "committed" }]]);
  browser.refuse = new Set(["accordagents-drafts-generation"]);
  calls.fail = 1;
  while (!answer) await new Promise((resolve) => setTimeout(resolve));
  answer({ drafts: [], browserWrites: [{ key: DRAFT_GENERATION_KEY, value: "g" }], browserHeld: ["text|chat:held"], browserUnsaved: [], browserRead: true });
  await loading;
  await flushComposerDrafts();
  setStoredDraft("text|chat:held", "typed over it", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.get("text|chat:early"), browser.rows?.get("text|chat:held"), asideRows(), mark(browser.rows)],
    ["typed while loading", "typed over it", [["text|chat:held", "only in IndexedDB"]], false]);
  browser.refuse = new Set();
  await flushComposerDrafts();
  // The write the profile refused was sent once more by the flush.
  assert.deepEqual([mark(browser.rows), calls.writes.slice(2)], [true, [[{ key: "text|chat:held", value: "typed over it", browser: "committed" }]]]);
});

test("Electron 31: IndexedDB is written only over what is shown or kept elsewhere; a flush tries a refused write once more", async () => {
  const rejected = install("31.7.7", { drafts: [{ key: "text|chat:m", value: "files" }], browserWrites: [], browserRead: false }, { "text|chat:m": "IndexedDB", "text|chat:bad": 7 });
  await loadComposerDrafts();
  setStoredDraft("text|chat:m", "typed", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([rejected.log.includes("write indexeddb"), browser.rows?.get("text|chat:m")], [false, "IndexedDB"]);
  const calls = install("31.7.7", { drafts: [{ key: "text|chat:s", value: "only in IndexedDB" }], browserWrites: [], browserUnsaved: ["text|chat:s"] },
    { "text|chat:s": "only in IndexedDB" });
  await loadComposerDrafts();
  calls.fail = 1;
  setStoredDraft("text|chat:s", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.get("text|chat:s"), calls.writes], ["edited", [[{ key: "text|chat:s", value: "edited", browser: "committed" }]]]);
});

test("Electron 31: once the app is drawn without the drafts, IndexedDB takes changes, each composer as the User sees it, what it replaces moved aside first", async () => {
  let answer: ((loaded: Answer) => void) | undefined;
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:w": "saved", "images|chat:w": ["saved picture"], "text|chat:x": "elsewhere" });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("files|chat:w", ["picked while loading"], [], isEmptyDraftList);
  await flushComposerDrafts();
  await loading;
  setStoredDraft("text|chat:w", "typed at 1.6 s", "", isEmptyDraftText);
  await flushComposerDrafts();
  const composer = ["text|chat:w", "files|chat:w", "images|chat:w"].map((key) => browser.rows?.get(key));
  answer?.({ drafts: [{ key: "text|chat:x", value: "elsewhere" }], browserWrites: [], browserHeld: ["text|chat:w"], browserUnsaved: [], browserRead: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  setStoredDraft("text|chat:x", "edited", "", isEmptyDraftText);
  await flushComposerDrafts();
  assert.deepEqual([composer, browser.rows?.get("text|chat:x"), asideRows()],
    [["typed at 1.6 s", ["picked while loading"], undefined], "edited", [["text|chat:w", "saved"], ["images|chat:w", ["saved picture"]]]]);
  // The profile was written while IndexedDB was read, then heard what IndexedDB took; its saved version was moved aside whole, once.
  assert.deepEqual(pageless(calls.writes.flat()), [{ key: "files|chat:w", value: ["picked while loading"], unseen: true },
    { key: "files|chat:w", value: ["picked while loading"], browser: "committed" }, { key: "text|chat:w", remove: true, browser: "committed" },
    { key: "images|chat:w", remove: true, browser: "committed" },
    { key: "text|chat:w", value: "typed at 1.6 s", browser: "committed" }, { key: "text|chat:x", value: "edited", browser: "committed" }]);
});

test("Electron 31: a quit while IndexedDB is still being read writes the profile at once, and IndexedDB once it is read", async () => {
  let answer: ((loaded: Answer) => void) | undefined;
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:q": "saved" });
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  browser.readDelay = 2000;
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:q", "typed", "", isEmptyDraftText);
  const flushed = flushComposerDrafts();
  await settle(50);
  assert.deepEqual(pageless(calls.writes.flat()), [{ key: "text|chat:q", value: "typed", unseen: true }]);
  await flushed;
  browser.readDelay = 0;
  answer?.({ drafts: [], browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: true });
  await loading;
  await settle(400);
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.get("text|chat:q"), pageless(calls.writes.flat()).length], ["typed", 2]);
});

test("Electron 31: IndexedDB read after the app is drawn takes changes, each when due, without waiting for the profile", async () => {
  install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:l": "saved" });
  const [loads, writes]: Array<Array<(value: never) => void>> = [[], []];
  Object.assign((globalThis as any).window.consensus, { loadComposerDrafts: () => new Promise((resolve) => loads.push(resolve)), writeComposerDrafts: () => new Promise((resolve) => writes.push(resolve)) });
  browser.readDelay = 1600;
  void loadComposerDrafts();
  await settle(1700);
  setStoredDraft("text|chat:l", "first", "", isEmptyDraftText);
  void flushComposerDrafts();
  await settle();
  const first = browser.rows?.get("text|chat:l");
  setStoredDraft("text|chat:l", "first second", "", isEmptyDraftText);
  void flushComposerDrafts();
  await settle();
  assert.deepEqual([first, browser.rows?.get("text|chat:l"), asideRows()], ["first", "first second", [["text|chat:l", "saved"]]]);
  browser.readDelay = 0;
  (globalThis as any).window.consensus.writeComposerDrafts = async () => [];
  for (const answer of loads) answer({ drafts: [], browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: true } as never);
  for (const answer of writes) answer([] as never);
  await flushComposerDrafts();
});

test("Electron 31: the version read at start of a composer changed before the drafts came is moved aside whole, under one id", async () => {
  install("31.7.7", { drafts: [], browserWrites: [] }, { "text|chat:v": "A", "images|chat:v": ["X"] });
  let answer: (loaded: LoadedComposerDrafts) => void = () => undefined;
  (globalThis as any).window.consensus.loadComposerDrafts = () => new Promise((resolve) => { answer = resolve; });
  const loading = loadComposerDrafts();
  setStoredDraft("text|chat:v", "B", "", isEmptyDraftText);
  await settle();
  answer({ drafts: [{ key: "text|chat:v", value: "A" }, { key: "images|chat:v", value: ["X"] }], browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: true });
  await loading;
  await flushComposerDrafts();
  assert.deepEqual([browser.rows?.get("text|chat:v"), browser.rows?.has("images|chat:v"), asideRows(), asideIds().size],
    ["B", false, [["text|chat:v", "A"], ["images|chat:v", ["X"]]], 1]);
});

test("Electron 31: IndexedDB takes a composer's change only with what it lags behind in for it; a write that throws takes none", async () => {
  const loaded = { drafts: [{ key: "text|chat:m", value: "A" }, { key: "images|chat:m", value: ["Y"] }], browserWrites: [{ key: "images|chat:m", value: ["Y"] }] };
  install("31.7.7", loaded, { "text|chat:m": "A", "images|chat:m": ["X"] });
  browser.refuse = new Set(["images|chat:m"]);
  await loadComposerDrafts();
  await flushComposerDrafts();
  setStoredDraft("text|chat:m", "C", "", isEmptyDraftText);
  await flushComposerDrafts();
  const refused = browser.rows?.get("text|chat:m");
  browser.refuse = new Set();
  browser.throwOn = "images|chat:m";
  setStoredDraft("text|chat:m", "D", "", isEmptyDraftText);
  setStoredDraft("images|chat:m", ["Z"], [], isEmptyDraftList);
  await flushComposerDrafts();
  await settle();
  assert.deepEqual([refused, browser.rows?.get("text|chat:m"), browser.rows?.get("images|chat:m")], ["A", "A", ["X"]]);
  browser.throwOn = undefined;
});

test("the window queues drafts, not values: a refused draft goes with its composer's next write; an answer about an older value changes nothing", async () => {
  const retried = install("45.7.0", { drafts: [], browserWrites: [] });
  await loadComposerDrafts();
  retried.fail = 1;
  setStoredDraft("text|chat:r", "r1", "", isEmptyDraftText);
  await settle(250);
  setStoredDraft("images|chat:r", ["picture"], [], isEmptyDraftList);
  await settle(250);
  assert.deepEqual(retried.writes, [[{ key: "images|chat:r", value: ["picture"] }, { key: "text|chat:r", value: "r1" }]]);
  const calls = install("31.7.7", { drafts: [], browserWrites: [] }, {});
  await loadComposerDrafts();
  const answers: Array<(failed: string[]) => void> = [];
  (globalThis as any).window.consensus.writeComposerDrafts = (writes: ComposerDraftWrite[]) => calls.writes.push(writes) && new Promise((resolve) => answers.push(resolve));
  setStoredDraft("text|chat:s", "s1", "", isEmptyDraftText);
  await settle(250);
  setStoredDraft("text|chat:s", "s2", "", isEmptyDraftText);
  await settle(250);
  browser.refuse = new Set(["text|chat:s"]);
  setStoredDraft("text|chat:s", "s3", "", isEmptyDraftText);
  await settle(250);
  answers.shift()?.([]);
  await settle();
  // IndexedDB holds s2, which the profile never heard of: the answer about s1 does not make s3 look agreed.
  assert.deepEqual([browser.rows?.get("text|chat:s"), calls.writes], ["s2", [[{ key: "text|chat:s", value: "s1", browser: "committed" }], [{ key: "text|chat:s", value: "s3", browser: "unknown" }]]]);
  browser.refuse = new Set();
  answers.splice(0).forEach((answer) => answer([]));
  (globalThis as any).window.consensus.writeComposerDrafts = async () => [];
  await flushComposerDrafts();
  // An answer about A that comes while IndexedDB takes B leaves B ahead of the profile: A typed again, which IndexedDB refuses, is sent as not known.
  const raced = install("31.7.7", { drafts: [], browserWrites: [] }, {});
  await loadComposerDrafts();
  (globalThis as any).window.consensus.writeComposerDrafts = (writes: ComposerDraftWrite[]) => raced.writes.push(writes) && new Promise((resolve) => answers.push(resolve));
  setStoredDraft("text|chat:t", "A", "", isEmptyDraftText);
  void flushComposerDrafts();
  await settle(20);
  browser.commitDelay = 50;
  setStoredDraft("text|chat:t", "B", "", isEmptyDraftText);
  void flushComposerDrafts();
  await settle(10);
  browser.throwOn = "text|chat:t";
  setStoredDraft("text|chat:t", "A", "", isEmptyDraftText);
  answers.splice(0).forEach((answer) => answer([]));
  await settle(80);
  browser.commitDelay = undefined;
  answers.splice(0).forEach((answer) => answer([]));
  await settle(20);
  assert.deepEqual([browser.rows?.get("text|chat:t"), raced.writes.at(-1)], ["B", [{ key: "text|chat:t", value: "A", browser: "unknown" }]]);
  browser.throwOn = undefined;
  answers.splice(0).forEach((answer) => answer([]));
  (globalThis as any).window.consensus.writeComposerDrafts = async () => [];
  await flushComposerDrafts();
});

test("a closing window sends what is being written, as IndexedDB answered for it, and what waits behind it; the app still changes a sealed one", async () => {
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
  // The seal stops the User's input, never the app's own changes (a sent draft cleared); only its own request opens it.
  sealComposerDrafts("r1");
  setStoredDraft("text|chat:g", "", "", isEmptyDraftText);
  unsealComposerDrafts("r0");
  const sealed = composerDraftsSealed();
  unsealComposerDrafts("r1");
  assert.deepEqual([storedDraft("text|chat:g", ""), sealed, composerDraftsSealed()], ["", true, false]);
});
