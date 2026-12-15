import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DRAFT_GENERATION_KEY, browserStoreIsPrimary, encodeDraft } from "../../shared/composerDraftCodec";
import { hashDraft, mergeDrafts, type DraftRecord } from "./composerDraftMerge";
import { ComposerDraftStore, parseBrowserDraftSnapshot, parseComposerDraftWrites } from "./composerDrafts";
import { noteDataFolder } from "./databaseFileGuard";

const sorted = <T extends { key: string }>(entries: T[]) => [...entries].sort((a, b) => a.key.localeCompare(b.key));
const synced = (key: string, value: unknown, at: unknown): DraftRecord => ({ key, value, synced: hashDraft(at) });

function merge(browser: Record<string, unknown> | undefined, records: DraftRecord[], options: { marked?: boolean; unreadable?: string } = {}) {
  return mergeDrafts({
    browser: browser && new Map(Object.entries({ ...browser, ...(options.marked ? { [DRAFT_GENERATION_KEY]: "g1" } : {}) })),
    files: { records: new Map(records.map((record) => [record.key, record])), unreadable: (key) => key === options.unreadable, generation: "g1" },
    primary: true,
    generation: "g1"
  });
}

test("drafts are settled one by one: IndexedDB counts where it changed since the copies agreed, the profile otherwise", () => {
  const first = merge({ "text|a": "A", "text|b": "B" }, []);
  assert.deepEqual(sorted(first.shown), [{ key: "text|a", value: "A" }, { key: "text|b", value: "B" }]);
  assert.deepEqual(first.fileOps, [synced("text|a", "A", "A"), synced("text|b", "B", "B")]);
  assert.deepEqual(first.browserWrites, [{ key: DRAFT_GENERATION_KEY, value: "g1" }]);
  // IndexedDB refused A′ on 31, then 1.11.23 added B and left A: both kept, A′ written to IndexedDB again.
  const refused = merge({ "text|a": "A", "text|b": "B" }, [synced("text|a", "A′", "A")], { marked: true });
  assert.deepEqual(sorted(refused.shown), [{ key: "text|a", value: "A′" }, { key: "text|b", value: "B" }]);
  assert.deepEqual(refused.browserWrites, [{ key: "text|a", value: "A′" }]);
  // 1.11.23 changed A to A″ and cleared C after that: its changes count.
  const old = merge({ "text|a": "A″" }, [synced("text|a", "A′", "A"), synced("text|c", "C", "C")], { marked: true });
  assert.deepEqual(old.shown, [{ key: "text|a", value: "A″" }]);
  assert.deepEqual(old.fileOps, [synced("text|a", "A″", "A″"), { key: "text|c", remove: true }]);
  // An IndexedDB made anew (no mark) clears nothing; it is filled again.
  const wiped = merge({}, [synced("text|c", "C", "C"), { key: "text|d", deleted: true, synced: hashDraft("D") }]);
  assert.deepEqual(wiped.shown, [{ key: "text|c", value: "C" }]);
  assert.deepEqual(wiped.browserWrites, [{ key: "text|c", value: "C" }, { key: DRAFT_GENERATION_KEY, value: "g1" }]);
  // Emptied here while IndexedDB refused: removed there too; a file that cannot be read is left alone.
  const emptied = merge({ "text|d": "D", "text|e": "E" }, [{ key: "text|d", deleted: true, synced: hashDraft("D") }], { marked: true, unreadable: "text|e" });
  assert.deepEqual(emptied.shown, [{ key: "text|e", value: "E" }]);
  assert.deepEqual(emptied.browserWrites, [{ key: "text|d", remove: true }]);
  // Changed here while IndexedDB was not known, and there too: the profile's is shown, IndexedDB's kept aside.
  const conflict = merge({ "text|f": "F1" }, [{ key: "text|f", value: "F2" }], { marked: true });
  assert.deepEqual([conflict.shown, conflict.conflicts], [[{ key: "text|f", value: "F2" }], [{ key: "text|f", value: "F1" }]]);
  assert.deepEqual(merge(undefined, [synced("text|g", "G", "G")]).fileOps, []);
});

async function userData(): Promise<string> {
  return path.join(await mkdtemp(path.join(os.tmpdir(), "aa-composer-drafts-")), "userData");
}

test("the profile keeps a Local pick, finishes a journal a stop left, and keeps what it cannot read", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const local = { remoteExecution: undefined, model: undefined, effort: "high" };
  const drafts = new ComposerDraftStore(dir);
  const loaded = await drafts.load({ entries: [{ key: "overrides|new", value: local }] });
  const { generation } = JSON.parse(await readFile(path.join(folder, "state.json"), "utf8"));
  assert.deepEqual(loaded, { drafts: [{ key: "overrides|new", value: local }], browserWrites: [{ key: DRAFT_GENERATION_KEY, value: generation }] });
  const longKey = `files|new:/${"d".repeat(1200)}`;
  await drafts.write([{ key: "text|chat:a", value: "a" }, { key: longKey, value: ["x"] }], true);
  await drafts.write([{ key: "text|chat:a", value: "a2" }], false);
  await drafts.write([{ key: "text|chat:b", remove: true }], false);
  const names = await readdir(folder);
  const records = await Promise.all(names.filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).map(async (name) => JSON.parse(await readFile(path.join(folder, name), "utf8"))));
  assert.deepEqual(records.find((record) => record.key === "text|chat:a").synced, hashDraft("a"));
  assert.equal(records.some((record) => record.key === "text|chat:b"), false);
  await writeFile(path.join(folder, "journal.json"), JSON.stringify([{ key: "text|chat:a", value: "from journal", synced: null }, { key: longKey, remove: true }]));
  await writeFile(path.join(folder, "x.json.123.tmp"), "half");
  await writeFile(path.join(folder, "broken.json"), "{not json");
  const again = await new ComposerDraftStore(dir).load();
  assert.equal(encodeDraft(sorted(again.drafts)), encodeDraft([{ key: "overrides|new", value: local }, { key: "text|chat:a", value: "from journal" }]));
  assert.ok(Object.hasOwn(again.drafts.find((entry) => entry.key === "overrides|new")?.value as object, "remoteExecution"));
  assert.deepEqual((await readdir(folder)).filter((name) => !/^[0-9a-f]{64}\.json$/.test(name)).sort(), ["broken.json", "state.json"]);
  const bad = [undefined, [null], [{ key: "", value: 1 }], [{ key: "k" }], [{ key: "text|new", value: 3 }], [{ key: "a", remove: true }, { key: DRAFT_GENERATION_KEY, value: 1 }]];
  for (const raw of bad) assert.throws(() => parseComposerDraftWrites(raw));
  assert.throws(() => parseBrowserDraftSnapshot({ entries: [{ value: 1 }] }));
  assert.deepEqual(["31.7.7", "45.7.0", undefined].map(browserStoreIsPrimary), [true, false, false]);
});

test("a newer Electron reads IndexedDB through a copy, only when it changed, and keeps cleared drafts cleared", async () => {
  const dir = await userData();
  const reads: Array<string | undefined> = [];
  let rows = [{ key: "text|chat:a", value: "A" }, { key: "text|chat:b", value: "B" }];
  const importer = async (lastStamp: string | undefined) => {
    reads.push(lastStamp);
    const stamp = `s${rows.length}`;
    return lastStamp === stamp ? { stamp } : { stamp, entries: rows };
  };
  const first = new ComposerDraftStore(dir, importer);
  assert.deepEqual(sorted((await first.load()).drafts), rows);
  await first.write([{ key: "text|chat:a", value: "A2" }, { key: "text|chat:b", remove: true }], false);
  assert.deepEqual((await new ComposerDraftStore(dir, importer).load()).drafts, [{ key: "text|chat:a", value: "A2" }]);
  rows = [...rows, { key: "text|chat:c", value: "typed in 1.11.23" }];
  assert.deepEqual(sorted((await new ComposerDraftStore(dir, importer).load()).drafts), [
    { key: "text|chat:a", value: "A2" }, { key: "text|chat:c", value: "typed in 1.11.23" }]);
  assert.deepEqual(reads, [undefined, "s2", "s2"]);
});

test("a profile folder replaced while the app runs is not written or emptied", async () => {
  const dir = await userData();
  await mkdir(dir, { recursive: true });
  noteDataFolder(dir);
  const drafts = new ComposerDraftStore(dir);
  await drafts.write([{ key: "text|chat:a", value: "a" }], true);
  await rename(dir, `${dir}-moved`);
  await cp(`${dir}-moved`, dir, { recursive: true });
  await assert.rejects(drafts.write([{ key: "text|chat:a", remove: true }], true), { name: "DatabaseVanishedError" });
  assert.equal((await readdir(path.join(dir, "composer-drafts"))).length, 1);
});
