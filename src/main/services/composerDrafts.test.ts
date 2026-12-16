import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fsPromises, { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

import { DRAFT_GENERATION_KEY, browserStoreIsPrimary, draftAsideKey, draftComposer, encodeDraft } from "../../shared/composerDraftCodec";
import { hashDraft, mergeDrafts, type DraftRecord } from "./composerDraftMerge";
import { signature } from "./composerDraftRecords";
import { ComposerDraftStore, parseBrowserDraftSnapshot, parseComposerDraftWrites } from "./composerDrafts";
import { noteDataFolder } from "./databaseFileGuard";

type Part = { key: string; hash?: string; value?: unknown; blob?: true; deleted?: true; synced?: string | null };

const sorted = <T extends { key: string }>(entries: T[]) => [...entries].sort((a, b) => a.key.localeCompare(b.key));
const synced = (key: string, value: unknown, at: unknown): DraftRecord => ({ key, value, synced: hashDraft(at) });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const recordFile = (folder: string, composer: string) => path.join(folder, "records", `${sha(composer)}.json`);
const exists = (file: string) => stat(file).then(() => true, () => false);
const blobValue = async (folder: string, hash: string) => JSON.parse(await readFile(path.join(folder, "blobs", `${hash}.json`), "utf8")).value;
const shownOf = (drafts: Array<{ key: string; value: unknown }>, composer: string) => sorted(drafts.filter(({ key }) => draftComposer(key) === composer));

/** A composer's record: its parts by draft. */
async function record(folder: string, composer: string): Promise<Map<string, Part>> {
  const parsed = JSON.parse(await readFile(recordFile(folder, composer), "utf8")) as { parts: Part[] };
  return new Map(parsed.parts.map((part) => [part.key, part]));
}

async function valueOf(folder: string, key: string): Promise<unknown> {
  const part = (await record(folder, draftComposer(key)).catch(() => new Map<string, Part>())).get(key);
  return part?.blob ? blobValue(folder, part.hash as string) : part?.value;
}

/** Writes a record as another run left it: [draft, value, what the copies agreed]. */
async function writeRecord(folder: string, composer: string, parts: Array<[string, unknown, unknown?]>): Promise<void> {
  await mkdir(path.join(folder, "records"), { recursive: true });
  await writeFile(recordFile(folder, composer), JSON.stringify({ composer, parts: parts.map(([key, value, agreed]) => ({ key, hash: hashDraft(value), value, ...(agreed === undefined ? {} : { synced: hashDraft(agreed) }) })) }));
}

/** Writes a journal as a stopped run left it: the version it makes, and the one it was based on. */
async function writeJournal(folder: string, name: string, composer: string, base: Array<[string, unknown]>, parts: Array<[string, unknown]>, keep = false): Promise<void> {
  await mkdir(path.join(folder, "journals"), { recursive: true });
  const hashed = (list: Array<[string, unknown]>) => list.map(([key, value]) => ({ key, hash: hashDraft(value), value }));
  await writeFile(path.join(folder, "journals", name), JSON.stringify({ base: signature(hashed(base)), keep, supersedes: [], composer, parts: hashed(parts) }));
}

/** Refuses, until undone, every rename onto a path `refused` matches (a
 *  file written whole is renamed into place). */
function refuseRenames(refused: (target: string) => boolean): () => void {
  const real = fsPromises.rename;
  const patched = mock.method(fsPromises, "rename", async (from: string, to: string) => {
    if (refused(to)) throw Object.assign(new Error("refused"), { code: "EACCES" });
    return real(from, to);
  });
  return () => patched.mock.restore();
}

/** Refuses the listed calls (counted from 1) of `readFile` or `stat` on `file`, until undone. */
function refuseCalls(method: "readFile" | "stat", file: string, calls: number[]): () => void {
  const real = fsPromises[method] as (...args: unknown[]) => Promise<unknown>;
  let count = 0;
  const patched = mock.method(fsPromises, method, (async (...args: unknown[]) => {
    if (args[0] === file && calls.includes(++count)) throw Object.assign(new Error("refused"), { code: "EACCES" });
    return real(...args);
  }) as never);
  return () => patched.mock.restore();
}

/** Damages `file` once (written over in place) right after the first `readFile` of it, or `rename` onto it, returns. */
function damageAfter(method: "readFile" | "rename", file: string): () => void {
  const real = fsPromises[method] as (...args: unknown[]) => Promise<unknown>;
  let damaged = false;
  const patched = mock.method(fsPromises, method, (async (...args: unknown[]) => {
    const result = await real(...args);
    if (!damaged && args[method === "rename" ? 1 : 0] === file) {
      damaged = true;
      await writeFile(file, "{x}");
    }
    return result;
  }) as never);
  return () => patched.mock.restore();
}

/** The versions kept aside, in `conflicts` or next to the drafts' folder, their values read. */
async function manifests(folder: string): Promise<Array<{ composer: string; source: string; parts: Array<{ key: string; value: unknown; file?: string }> }>> {
  const found = [];
  for (const dir of [path.join(folder, "conflicts"), path.join(path.dirname(folder), "composer-drafts-aside")]) {
    for (const name of (await readdir(dir).catch(() => [] as string[])).filter((each) => each.startsWith("composer-"))) {
      const manifest = JSON.parse(await readFile(path.join(dir, name), "utf8")) as { composer: string; source: string; parts: Array<{ key: string; value?: unknown; file?: string }> };
      const parts = await Promise.all(manifest.parts.map(async ({ key, value, file }) => ({ key, file, value: file ? JSON.parse(await readFile(path.join(dir, file), "utf8")).value : value })));
      found.push({ composer: manifest.composer, source: manifest.source, parts });
    }
  }
  return found;
}

const keptAside = async (folder: string) => (await manifests(folder)).flatMap(({ parts }) => parts.map(({ value }) => value)).sort();
const versions = async (folder: string) => (await manifests(folder))
  .map(({ composer, source, parts }) => `${source} ${composer}: ${parts.map(({ key }) => key.split("|")[0]).sort().join(",")}`).sort();

/** The refused changes waiting in journals, [draft, value], in the drafts' folder or next to it. */
async function waiting(folder: string): Promise<unknown[]> {
  const entries: Array<[string, unknown]> = [];
  for (const dir of [path.join(folder, "journals"), path.join(path.dirname(folder), "composer-drafts-aside")]) {
    for (const name of (await readdir(dir).catch(() => [] as string[])).filter((each) => each.startsWith("journal-"))) {
      const body = await readFile(path.join(dir, name), "utf8").then((text) => JSON.parse(text) as { parts: Part[] }, () => undefined);
      for (const part of body?.parts ?? []) if (!part.deleted) entries.push([part.key, part.blob ? await blobValue(folder, part.hash as string) : part.value]);
    }
  }
  return entries.sort((a, b) => a[0].localeCompare(b[0]));
}

function merge(browser: Record<string, unknown> | undefined, records: DraftRecord[], options: { marked?: boolean; unreadable?: string } = {}) {
  return mergeDrafts({
    browser: browser && new Map(Object.entries({ ...browser, ...(options.marked ? { [DRAFT_GENERATION_KEY]: "g1" } : {}) })),
    files: { records: new Map(records.map((record) => [record.key, record])), unreadable: (key) => key === options.unreadable, generation: "g1" },
    primary: true,
    generation: "g1"
  });
}

const op = (record: DraftRecord, seen?: unknown) => ({ ...record, ...(seen === undefined ? {} : { seen: hashDraft(seen) }), ...(record.deleted ? {} : { hash: hashDraft(record.value) }) });
const kept = (result: ReturnType<typeof merge>) => result.keepAside.map(({ source, parts }) => [source, sorted(parts).map(({ key, value }) => [key, value])]);

test("drafts are settled composer by composer: IndexedDB counts where it changed since the copies agreed, the profile otherwise", () => {
  const first = merge({ "text|a": "A", "text|b": "B" }, []);
  assert.deepEqual(sorted(first.shown), [{ key: "text|a", value: "A" }, { key: "text|b", value: "B" }]);
  assert.deepEqual(first.fileOps, [op(synced("text|a", "A", "A")), op(synced("text|b", "B", "B"))]);
  assert.deepEqual([first.browserWrites, first.keepAside], [[{ key: DRAFT_GENERATION_KEY, value: "g1" }], []]);
  // IndexedDB refused A′ on 31, then 1.11.23 added B and left A: both kept, A′ written to IndexedDB again,
  // IndexedDB's A kept aside, and until the window says it took A′, what IndexedDB holds is not known.
  const refused = merge({ "text|a": "A", "text|b": "B" }, [synced("text|a", "A′", "A")], { marked: true });
  assert.deepEqual(sorted(refused.shown), [{ key: "text|a", value: "A′" }, { key: "text|b", value: "B" }]);
  assert.deepEqual([refused.browserWrites, refused.fileOps[0], kept(refused), refused.browser], [[{ key: "text|a", value: "A′" }],
    op({ key: "text|a", value: "A′", synced: undefined }, "A′"), [["indexeddb", [["text|a", "A"]]]],
    [{ key: "text|a", shown: false, inFiles: false }, { key: "text|b", shown: true, inFiles: false }]]);
  // 1.11.23 changed A to A″ and cleared C after that: its changes count; the agreed values go.
  const old = merge({ "text|a": "A″" }, [synced("text|a", "A", "A"), synced("text|c", "C", "C")], { marked: true });
  assert.deepEqual([old.shown, old.fileOps, old.keepAside], [[{ key: "text|a", value: "A″" }],
    [op(synced("text|a", "A″", "A″"), "A"), { key: "text|c", remove: true, seen: hashDraft("C") }], []]);
  // An IndexedDB made anew (no mark) clears nothing; it is filled again.
  const wiped = merge({}, [synced("text|c", "C", "C"), { key: "text|d", deleted: true, synced: hashDraft("D") }]);
  assert.deepEqual(wiped.shown, [{ key: "text|c", value: "C" }]);
  assert.deepEqual(wiped.browserWrites, [{ key: "text|c", value: "C" }, { key: DRAFT_GENERATION_KEY, value: "g1" }]);
  // Emptied here while IndexedDB refused: removed there too, its value kept aside; a file that cannot be read is
  // left alone, IndexedDB's value shown and kept aside.
  const emptied = merge({ "text|d": "D", "text|e": "E" }, [{ key: "text|d", deleted: true, synced: hashDraft("D") }], { marked: true, unreadable: "text|e" });
  assert.deepEqual([emptied.shown, emptied.browserWrites, kept(emptied)], [[{ key: "text|e", value: "E" }], [{ key: "text|d", remove: true }],
    [["indexeddb", [["text|d", "D"]]], ["indexeddb", [["text|e", "E"]]]]]);
  // Changed here while IndexedDB was not known, and there too: the profile's is shown, IndexedDB's kept aside.
  const conflict = merge({ "text|f": "F1" }, [{ key: "text|f", value: "F2" }], { marked: true });
  assert.deepEqual([conflict.shown, kept(conflict)], [[{ key: "text|f", value: "F2" }], [["indexeddb", [["text|f", "F1"]]]]]);
  // 1.11.23 typed the agreed value again after 31 wrote B to IndexedDB unheard: B is shown, A kept aside.
  const again = merge({ "text|g": "A" }, [synced("text|g", "B", "A")], { marked: true });
  assert.deepEqual([again.shown, kept(again)], [[{ key: "text|g", value: "B" }], [["indexeddb", [["text|g", "A"]]]]]);
  // A composer is shown whole from one copy and the other's version kept aside whole: 1.11.23 changed the text,
  // the profile the pictures and the folder; or 1.11.23 changed the text while the profile cleared it.
  const whole = merge({ "text|chat:w": "C", "folder|chat:w": "F" }, [synced("text|chat:w", "A", "A"), synced("images|chat:w", ["Y"], ["X"]), synced("folder|chat:w", "G", "F")], { marked: true });
  assert.deepEqual([sorted(whole.shown), kept(whole)], [[{ key: "folder|chat:w", value: "F" }, { key: "text|chat:w", value: "C" }],
    [["profile", [["folder|chat:w", "G"], ["images|chat:w", ["Y"]], ["text|chat:w", "A"]]]]]);
  const cleared = merge({ "text|chat:v": "C", "images|chat:v": ["X"] }, [{ key: "text|chat:v", deleted: true, synced: hashDraft("A") }, synced("images|chat:v", ["Y"], ["X"])], { marked: true });
  assert.deepEqual(kept(cleared), [["profile", [["images|chat:v", ["Y"]]]]]);
  const unread = merge(undefined, [synced("text|g", "G", "G")]);
  assert.deepEqual([unread.fileOps, unread.browserWrites], [[], []]);
});

async function userData(): Promise<string> {
  return path.join(await mkdtemp(path.join(os.tmpdir(), "aa-composer-drafts-")), "userData");
}

test("the profile keeps a Local pick; beta.2's files become records, a record already there kept and theirs aside", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const local = { remoteExecution: undefined, model: undefined, effort: "high" };
  const drafts = new ComposerDraftStore(dir);
  const loaded = await drafts.load({ entries: [{ key: "overrides|new", value: local }] });
  const { generation } = JSON.parse(await readFile(path.join(folder, "state.json"), "utf8"));
  assert.deepEqual(loaded, { drafts: [{ key: "overrides|new", value: local }], browserWrites: [{ key: DRAFT_GENERATION_KEY, value: generation }], browserHeld: [], browserUnsaved: [], browserRead: true });
  const longKey = `files|new:/${"d".repeat(1200)}`;
  await drafts.write([{ key: "text|chat:a", value: "a", browser: "committed" }, { key: longKey, value: ["x"], browser: "committed" }]);
  await drafts.write([{ key: "text|chat:a", value: "a2" }]);
  await drafts.write([{ key: "text|chat:b", remove: true }]);
  assert.deepEqual([(await record(folder, "chat:a")).get("text|chat:a")?.synced, await exists(recordFile(folder, "chat:b"))], [hashDraft("a"), false]);
  // beta.2 ran after a rollback: a file per draft, and its journal finished into them first.
  const partFile = (key: string) => path.join(folder, `${sha(key)}.json`);
  await writeFile(partFile("text|chat:a"), JSON.stringify({ key: "text|chat:a", value: "a from beta.2", synced: hashDraft("a from beta.2") }));
  await writeFile(partFile("text|chat:c"), JSON.stringify({ key: "text|chat:c", value: "c from beta.2" }));
  await writeFile(partFile("images|chat:c"), JSON.stringify({ key: "images|chat:c", value: ["c picture"] }));
  await writeFile(path.join(folder, "journal.json"), JSON.stringify([{ key: "text|chat:c", value: "from journal", synced: null }, { key: longKey, remove: true }]));
  await writeFile(partFile("text|chat:z"), "{not json");
  await writeFile(partFile("text|chat:y"), JSON.stringify({ key: "text|chat:other", value: "misnamed" }));
  await writeFile(path.join(folder, "journal-1-1-1.json"), "[]");
  const again = await new ComposerDraftStore(dir).load();
  assert.equal(encodeDraft(sorted(again.drafts)), encodeDraft(sorted([{ key: "overrides|new", value: local }, { key: "text|chat:a", value: "a2" }, { key: longKey, value: ["x"] },
    { key: "images|chat:c", value: ["c picture"] }, { key: "text|chat:c", value: "from journal" }])));
  assert.ok(Object.hasOwn(again.drafts.find((entry) => entry.key === "overrides|new")?.value as object, "remoteExecution"));
  const movedAside = async () => (await readdir(path.join(folder, "conflicts"))).filter((name) => !name.startsWith("composer-")).length;
  assert.deepEqual([(await readdir(folder)).sort(), await versions(folder), await keptAside(folder), await movedAside()],
    [["conflicts", "records", "state.json"], ["profile chat:a: text"], ["a from beta.2"], 3]);
  await writeFile(path.join(folder, "journal.json"), "{half a journal");
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([(await readdir(folder)).includes("journal.json"), await movedAside()], [false, 4]);
  const bad = [undefined, [null], [{ key: "", value: 1 }], [{ key: "k" }], [{ key: "text|new", value: 3 }], [{ key: "a", remove: true }, { key: DRAFT_GENERATION_KEY, value: 1 }],
    [{ key: "a", value: 1, browser: "maybe" }], [{ key: "a", value: 1, unseen: true }], [{ key: draftAsideKey("text|a", "i"), value: "x" }]];
  for (const raw of bad) assert.throws(() => parseComposerDraftWrites(raw));
  for (const entries of [[{ value: 1 }], [{ key: "text|a", value: 55 }], [{ key: DRAFT_GENERATION_KEY, value: 1 }]]) {
    assert.deepEqual(parseBrowserDraftSnapshot({ entries }), { unreadable: true });
  }
  assert.deepEqual(["31.7.7", "45.7.0", undefined].map(browserStoreIsPrimary), [true, false, false]);
});

test("a large value is written once, linked when kept aside or moved aside, removed once nothing names it; a record missing one is not read", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const big = (fill: string) => [fill.repeat(40_000)];
  const blobs = async () => readdir(path.join(folder, "blobs")).catch(() => [] as string[]);
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  await drafts.write([{ key: "images|chat:l", value: big("a"), browser: "committed" }, { key: "text|chat:l", value: "t1", browser: "committed" }], "p1");
  const [first] = await blobs();
  const { mtimeMs, ino } = await stat(path.join(folder, "blobs", first));
  await drafts.write([{ key: "text|chat:l", value: "t2", browser: "committed" }], "p1");
  const part = (await record(folder, "chat:l")).get("images|chat:l");
  assert.deepEqual([part?.blob, "value" in (part ?? {}), (await stat(path.join(folder, "blobs", first))).mtimeMs, await valueOf(folder, "images|chat:l")], [true, false, mtimeMs, big("a")]);
  await drafts.write([{ key: "text|chat:l", value: "typed early", unseen: "p2" }], "p2");
  const [kept] = await manifests(folder);
  const linked = kept.parts.find(({ key }) => key === "images|chat:l");
  assert.deepEqual([kept.source, linked?.value, (await stat(path.join(folder, "conflicts", linked?.file as string))).ino], ["profile", big("a"), ino]);
  await drafts.write([{ key: "images|chat:l", value: big("b") }], "p2");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const later = await new ComposerDraftStore(dir).load({ entries: [] });
  assert.deepEqual([await blobs(), shownOf(later.drafts, "chat:l"), await keptAside(folder)],
    [[`${hashDraft(big("b"))}.json`], [{ key: "images|chat:l", value: big("b") }, { key: "text|chat:l", value: "typed early" }], [big("a"), "t2"].sort()]);
  // A record that cannot be read is moved aside with its large values linked next to it: none goes with the blobs nothing names.
  await chmod(recordFile(folder, "chat:l"), 0o000);
  await new ComposerDraftStore(dir).write([{ key: "text|chat:l", value: "after" }], "p3");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await new ComposerDraftStore(dir).load({ entries: [] });
  const linkedAside = path.join(folder, "conflicts", `blob-${hashDraft(big("b"))}.json`);
  assert.deepEqual([await blobs(), JSON.parse(await readFile(linkedAside, "utf8")).value], [[], big("b")]);
  // A record naming a blob that is gone is not read.
  await drafts.write([{ key: "images|chat:m", value: big("c") }], "p1");
  await rm(path.join(folder, "blobs", `${hashDraft(big("c"))}.json`));
  assert.deepEqual(shownOf((await new ComposerDraftStore(dir).load()).drafts, "chat:m"), []);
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
  await first.write([{ key: "text|chat:a", value: "A2" }, { key: "text|chat:b", remove: true }]);
  assert.deepEqual((await new ComposerDraftStore(dir, importer).load()).drafts, [{ key: "text|chat:a", value: "A2" }]);
  rows = [...rows, { key: "text|chat:c", value: "typed in 1.11.23" }];
  assert.deepEqual(sorted((await new ComposerDraftStore(dir, importer).load()).drafts), [
    { key: "text|chat:a", value: "A2" }, { key: "text|chat:c", value: "typed in 1.11.23" }]);
  assert.deepEqual(reads, [undefined, "s2", "s2"]);
  // A draft not written, or a record not read, is read from the copy again at the next start.
  for (const before of [false, true]) {
    const blocked = await userData();
    const file = recordFile(path.join(blocked, "composer-drafts"), "chat:b");
    if (before) await mkdir(path.join(file, "in the way"), { recursive: true });
    const undo = refuseRenames((target) => !before && target === file);
    await new ComposerDraftStore(blocked, importer).load();
    undo();
    await rm(file, { recursive: true, force: true });
    assert.deepEqual(sorted((await new ComposerDraftStore(blocked, importer).load()).drafts), sorted(rows));
  }
});

test("one composer that cannot be written holds back no other and waits in a journal, whole; a record not read is moved aside first", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  let undo = refuseRenames((target) => target === recordFile(folder, "chat:a"));
  assert.deepEqual(await drafts.write([{ key: "images|chat:a", value: ["big"] }, { key: "text|chat:a", value: "a1" }, { key: "text|chat:b", value: "b1", browser: "committed" }], "p1"),
    ["images|chat:a", "text|chat:a"]);
  undo();
  assert.deepEqual([await keptAside(folder), await waiting(folder), await exists(recordFile(folder, "chat:a"))], [[], [["images|chat:a", ["big"]], ["text|chat:a", "a1"]], false]);
  // A write that fails leaves what the copies agreed on as it was; once written, the page's journal goes.
  undo = refuseRenames((target) => target === recordFile(folder, "chat:b"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:b", value: "b2" }], "p1"), ["text|chat:b"]);
  undo();
  await drafts.write([{ key: "text|chat:b", value: "b2" }], "p1");
  assert.equal((await record(folder, "chat:b")).get("text|chat:b")?.synced, hashDraft("b1"));
  await drafts.write([{ key: "text|chat:b", value: "b2", browser: "unknown" }], "p1");
  assert.deepEqual(await waiting(folder), [["images|chat:a", ["big"]], ["text|chat:a", "a1"]]);
  // The next start makes the refused changes.
  const again = await new ComposerDraftStore(dir).load({ entries: [{ key: "text|chat:b", value: "b1" }] });
  assert.deepEqual([sorted(again.drafts), await keptAside(folder), await waiting(folder)],
    [[{ key: "images|chat:a", value: ["big"] }, { key: "text|chat:a", value: "a1" }, { key: "text|chat:b", value: "b2" }], ["b1"], []]);
  // A record that cannot be read: IndexedDB's version is shown and kept aside, no mark goes there, and the next
  // change writes that version whole, the record moved aside first.
  const file = recordFile(folder, "chat:c");
  await writeFile(file, "{torn");
  const third = new ComposerDraftStore(dir);
  const loaded = await third.load({ entries: [{ key: "text|chat:c", value: "c in IndexedDB" }, { key: "images|chat:c", value: ["ci"] }] });
  assert.deepEqual([shownOf(loaded.drafts, "chat:c"), loaded.browserWrites.some((write) => write.key === DRAFT_GENERATION_KEY)],
    [[{ key: "images|chat:c", value: ["ci"] }, { key: "text|chat:c", value: "c in IndexedDB" }], false]);
  await third.write([{ key: "text|chat:c", value: "c typed" }], "p1");
  assert.deepEqual([await valueOf(folder, "text|chat:c"), await valueOf(folder, "images|chat:c"), await keptAside(folder)],
    ["c typed", ["ci"], ["b1", "c in IndexedDB", ["ci"]].sort()]);
  // A change made before the saved drafts were shown keeps the saved version aside whole, once per page; a record
  // read before is not read again unless it changed, and one that cannot be read is moved aside.
  for (let round = 0; round < 2; round += 1) await third.write([{ key: "text|chat:c", value: "typed unseen", unseen: "p2" }], "p2");
  await chmod(file, 0o000);
  await third.write([{ key: "text|chat:c", value: "after unread", unseen: "p2" }], "p2");
  await writeFile(file, "{torn again");
  await third.write([{ key: "text|chat:c", value: "after torn", unseen: "p2" }], "p2");
  const conflicts = path.join(folder, "conflicts");
  const movedAside = (await readdir(conflicts)).filter((name) => name.endsWith(`-${path.basename(file)}`));
  assert.deepEqual([await keptAside(folder), (await versions(folder)).length, await valueOf(folder, "text|chat:c"), (await record(folder, "chat:c")).get("images|chat:c")?.deleted],
    [["b1", "c in IndexedDB", "c typed", ["ci"], ["ci"]].sort(), 3, "after torn", true]);
  assert.deepEqual((await Promise.all(movedAside.map((name) => readFile(path.join(conflicts, name), "utf8")))).sort(), ["{torn", "{torn again"]);
  // A records folder that cannot be listed is not an empty one; beta.2's journal is finished before the next change.
  await writeFile(path.join(folder, "journal.json"), JSON.stringify([{ key: "text|chat:d", value: "from beta.2", synced: null }]));
  const fourth = new ComposerDraftStore(dir);
  for (const each of [path.join(folder, "records"), folder]) await chmod(each, 0o300);
  await assert.rejects(fourth.load({ entries: [] }));
  for (const each of [folder, path.join(folder, "records")]) await chmod(each, 0o700);
  await fourth.write([{ key: "text|chat:c", value: "c newer" }], "p2");
  assert.deepEqual([(await readdir(folder)).includes("journal.json"), await valueOf(folder, "text|chat:c"), await valueOf(folder, "text|chat:d")], [false, "c newer", "from beta.2"]);
});

test("nothing saved is replaced unseen: a late journal, an overtaken one, unlisted journals, a blocked conflicts folder, a held IndexedDB value", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const key = "text|chat:k";
  const journal = (n: number) => `journal-00000000000000${n}-000001-0000.json`;
  await new ComposerDraftStore(dir).write([{ key, value: "A", browser: "committed" }]);
  // A journal not read at load is made at the next change: what it wrote is kept aside before the change replaces it.
  await writeJournal(folder, journal(1), "chat:k", [[key, "A"]], [[key, "B"]]);
  await chmod(path.join(folder, "journals", journal(1)), 0o000);
  const late = new ComposerDraftStore(dir);
  assert.deepEqual((await late.load({ entries: [{ key, value: "A" }] })).drafts, [{ key, value: "A" }]);
  await chmod(path.join(folder, "journals", journal(1)), 0o600);
  await late.write([{ key, value: "C" }], "p1");
  assert.deepEqual(await keptAside(folder), ["B"]);
  // A journal whose record changed since is kept aside; one that keeps its record aside first is made.
  await writeRecord(folder, "chat:k", [[key, "hidden"]]);
  await writeJournal(folder, journal(2), "chat:k", [[key, "shown"]], [[key, "N"]]);
  await writeJournal(folder, journal(3), "chat:k", [[key, "hidden"]], [[key, "M"]], true);
  await new ComposerDraftStore(dir).load({ entries: [] });
  assert.deepEqual([await valueOf(folder, key), await keptAside(folder)], ["M", ["B", "N", "hidden"]]);
  // Journals that cannot be listed: the change is made on the record, and the journal it overtook is kept aside later.
  await writeJournal(folder, journal(4), "chat:k", [[key, "M"]], [[key, "unlisted"]]);
  await chmod(path.join(folder, "journals"), 0o300);
  const unlisted = new ComposerDraftStore(dir);
  await unlisted.load({ entries: [{ key, value: "M" }] });
  assert.deepEqual([await unlisted.write([{ key, value: "over it" }], "p1"), await keptAside(folder)], [[], ["B", "N", "hidden"]]);
  await chmod(path.join(folder, "journals"), 0o700);
  // With `conflicts` not a folder, a version is kept aside next to the drafts' folder; with nowhere to keep it, the change waits.
  const aside = path.join(dir, "composer-drafts-aside");
  await rm(path.join(folder, "conflicts"), { recursive: true });
  await writeFile(path.join(folder, "conflicts"), "in the way");
  const blocked = new ComposerDraftStore(dir);
  await blocked.load({ entries: [{ key, value: "in IndexedDB" }] });
  assert.deepEqual([await blocked.write([{ key, value: "typed" }], "p1"), await keptAside(folder)], [[], ["in IndexedDB", "unlisted"]]);
  await writeRecord(folder, "chat:k", [[key, "changed meanwhile"]]);
  await rm(aside, { recursive: true });
  await writeFile(aside, "in the way");
  assert.deepEqual(await blocked.write([{ key, value: "typed again" }], "p1"), [key]);
  // Two composers, one of which cannot be written: it waits in a journal that replaces the page's earlier one, made at the next start.
  await rm(recordFile(folder, "chat:k"));
  await mkdir(path.join(recordFile(folder, "chat:k"), "in the way"), { recursive: true });
  assert.deepEqual(await blocked.write([{ key, value: "both" }, { key: "text|chat:other", value: "O2" }], "p1"), [key]);
  await rm(aside);
  assert.deepEqual(await waiting(folder), [[key, "both"]]);
  await new ComposerDraftStore(dir).load({ entries: [] });
  assert.equal(await valueOf(folder, key), "both");
  // IndexedDB's value of a conflict that cannot be kept aside is held: the window leaves it, the profile says it is not known.
  await rm(path.join(folder, "conflicts"));
  const restore = refuseRenames((target) => target.startsWith(aside) || target.startsWith(path.join(folder, "conflicts")));
  const held = new ComposerDraftStore(dir);
  const loaded = await held.load({ entries: [{ key, value: "in 1.11.23" }] });
  await held.write([{ key, value: "typed on 31" }], "p1");
  restore();
  assert.deepEqual([loaded.browserHeld, loaded.browserWrites, Object.hasOwn((await record(folder, "chat:k")).get(key) ?? {}, "synced")],
    [[key], [{ key: "text|chat:other", value: "O2" }], false]);
});

test("a refused change waits next to the drafts' folder, else is kept aside whole; an unseen change keeps its composer whole", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  await chmod(folder, 0o500);
  assert.deepEqual(await drafts.write([{ key: "text|chat:v", value: "waits" }], "p1"), ["text|chat:v"]);
  assert.deepEqual(await waiting(folder), [["text|chat:v", "waits"]]);
  const undo = refuseRenames((target) => path.basename(target).startsWith("journal-"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:x", value: "refused" }], "p1"), ["text|chat:x"]);
  assert.deepEqual(await drafts.write([{ key: "images|chat:y", value: ["picture"] }, { key: "text|chat:y", value: "kept" }], "p1"), ["images|chat:y", "text|chat:y"]);
  undo();
  await chmod(folder, 0o700);
  await drafts.write([{ key: "text|chat:w", value: "saved", browser: "committed" }, { key: "images|chat:w", value: ["saved picture"], browser: "committed" }], "p1");
  await drafts.write([{ key: "text|chat:w", value: "typed early", unseen: "p2" }, { key: "images|chat:w", remove: true, unseen: "p2" }], "p2");
  assert.deepEqual([await versions(folder), await keptAside(folder)], [["profile chat:w: images,text", "window chat:x: text", "window chat:y: images,text"],
    ["kept", "refused", "saved", ["picture"], ["saved picture"]].sort()]);
});

test("a page's first change before its drafts came empties the saved parts it lacks; a journal is based on its whole composer", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  await new ComposerDraftStore(dir).write([{ key: "text|chat:u", value: "A", browser: "committed" }, { key: "images|chat:u", value: ["X"], browser: "committed" }]);
  // Typed, then a file added, before the drafts came, and quit: the composer stays as she saw it, the saved one kept aside once.
  const early = new ComposerDraftStore(dir);
  await early.write([{ key: "text|chat:u", value: "B", unseen: "p1" }], "p1");
  await early.write([{ key: "files|chat:u", value: ["f"], unseen: "p1" }], "p1");
  assert.deepEqual(sorted((await new ComposerDraftStore(dir).load()).drafts), [{ key: "files|chat:u", value: ["f"] }, { key: "text|chat:u", value: "B" }]);
  const parts = await record(folder, "chat:u");
  assert.deepEqual([await keptAside(folder), parts.get("images|chat:u")?.deleted, Object.hasOwn(parts.get("text|chat:u") ?? {}, "synced")], [["A", ["X"]], true, false]);
  await early.write([{ key: "text|chat:u", value: "C", unseen: "p2" }], "p2");
  assert.deepEqual([await keptAside(folder), (await record(folder, "chat:u")).get("files|chat:u")?.deleted], [["A", "B", ["X"], ["f"]], true]);
  // Refused twice by one page: only the latest waits, and the next start makes it.
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  const undo = refuseRenames((target) => target === recordFile(folder, "chat:j"));
  for (const value of ["J1", "J2"]) assert.deepEqual(await drafts.write([{ key: "text|chat:j", value }], "p3"), ["text|chat:j"]);
  undo();
  assert.deepEqual(await waiting(folder), [["text|chat:j", "J2"]]);
  // A journal based on a version of its composer that is gone (a part the change left alone changed) is kept aside;
  // one that cannot be read stops no change.
  await writeJournal(folder, "journal-000000000000001-000001-0000.json", "chat:u", [["text|chat:u", "C"], ["images|chat:u", ["X"]]], [["text|chat:u", "old"]]);
  await writeFile(path.join(folder, "journals", "journal-000000000000002-000001-0000.json"), "{}");
  await chmod(path.join(folder, "journals", "journal-000000000000002-000001-0000.json"), 0o000);
  const next = new ComposerDraftStore(dir);
  const loaded = await next.load({ entries: [{ key: "text|chat:r", value: "R" }, { key: draftAsideKey("text|chat:r", "i1"), value: "R before" }] });
  assert.deepEqual([await valueOf(folder, "text|chat:j"), await valueOf(folder, "text|chat:u"), await waiting(folder)], ["J2", "C", []]);
  assert.deepEqual(await next.write([{ key: "text|chat:u", value: "D" }], "p4"), []);
  // A value the window moved to a row of its own in IndexedDB is kept aside here, and the row goes.
  assert.deepEqual([await keptAside(folder), loaded.browserWrites.filter((write) => "remove" in write)],
    [["A", "B", "R before", ["X"], ["f"], "old"].sort(), [{ key: draftAsideKey("text|chat:r", "i1"), remove: true }]]);
});

test("a window opened again finishes what its run left; a waiting change is shown whole; IndexedDB's value is held unless kept", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const conflicts = path.join(folder, "conflicts");
  const aside = path.join(dir, "composer-drafts-aside");
  const block = async (blocked: boolean) => {
    for (const each of [conflicts, aside]) await rm(each, { recursive: true, force: true });
    if (blocked) for (const each of [conflicts, aside]) await writeFile(each, "in the way");
  };
  // A change refused in one window is made when a window is opened again in the same run.
  const drafts = new ComposerDraftStore(dir);
  await drafts.load();
  await drafts.write([{ key: "text|chat:m", value: "A", browser: "committed" }], "p1");
  let undo = refuseRenames((target) => target === recordFile(folder, "chat:m"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:m", value: "important" }], "p1"), ["text|chat:m"]);
  undo();
  assert.deepEqual((await drafts.load()).drafts, [{ key: "text|chat:m", value: "important" }]);
  // A composer refused waits in one journal, whole.
  await drafts.write([{ key: "text|chat:n", value: "A", browser: "committed" }, { key: "images|chat:n", value: ["X"], browser: "committed" }], "p1");
  undo = refuseRenames((target) => target === recordFile(folder, "chat:n"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:n", value: "B" }, { key: "images|chat:n", value: ["Y"] }], "p1"), ["text|chat:n", "images|chat:n"]);
  undo();
  const journals = (await readdir(path.join(folder, "journals"))).filter((name) => name.startsWith("journal-"));
  assert.deepEqual([await valueOf(folder, "text|chat:n"), journals.length, await waiting(folder)], ["A", 1, [["images|chat:n", ["Y"]], ["text|chat:n", "B"]]]);
  // Changed before it was shown, with nowhere to keep its saved version: it waits, the saved parts it lacks emptied,
  // and the next start makes it, keeping the saved version aside whole.
  await drafts.write([{ key: "text|chat:u", value: "A", browser: "committed" }, { key: "images|chat:u", value: ["X"], browser: "committed" }], "p1");
  await block(true);
  assert.deepEqual(await new ComposerDraftStore(dir).write([{ key: "text|chat:u", value: "B", unseen: "p2" }], "p2"), ["text|chat:u"]);
  await block(false);
  const next = await new ComposerDraftStore(dir).load();
  assert.deepEqual([sorted(next.drafts).filter(({ key }) => key.endsWith("chat:u") || key.endsWith("chat:n")), await keptAside(folder)],
    [[{ key: "images|chat:n", value: ["Y"] }, { key: "text|chat:n", value: "B" }, { key: "text|chat:u", value: "B" }], ["A", ["X"]]]);
  // One that keeps its record aside first is made once the record is kept aside whole.
  await writeJournal(folder, "journal-000000000000001-000001-0000.json", "chat:n", [["text|chat:n", "B"], ["images|chat:n", ["Y"]]], [["text|chat:n", "T"]], true);
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([await valueOf(folder, "text|chat:n"), await keptAside(folder), (await versions(folder)).length], ["T", ["A", "B", ["X"], ["Y"]], 2]);
  // A change that still cannot be made is shown as it makes its composer: whole, not part by part.
  await drafts.write([{ key: "text|chat:q", value: "R", browser: "committed" }, { key: "images|chat:q", value: ["I"], browser: "committed" }], "p1");
  undo = refuseRenames((target) => target === recordFile(folder, "chat:q"));
  await drafts.write([{ key: "text|chat:q", value: "J" }, { key: "images|chat:q", remove: true }], "p1");
  const overlaid = await new ComposerDraftStore(dir).load();
  undo();
  assert.deepEqual(shownOf(overlaid.drafts, "chat:q"), [{ key: "text|chat:q", value: "J" }]);
  // A waiting change the page was not shown (IndexedDB's version was), with nowhere to keep it, outlives the page's change.
  undo = refuseRenames((target) => target === recordFile(folder, "chat:o"));
  await writeJournal(folder, "journal-000000000000009-000001-0000.json", "chat:o", [], [["text|chat:o", "J"]]);
  await block(true);
  const bypassed = new ComposerDraftStore(dir);
  await bypassed.load({ entries: [{ key: "text|chat:o", value: "X" }, { key: "files|chat:o", value: ["F"] }] }, "p5");
  undo();
  assert.deepEqual(await bypassed.write([{ key: "text|chat:o", value: "typed" }], "p5"), []);
  await block(false);
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([await valueOf(folder, "text|chat:o"), (await keptAside(folder)).includes("J")], ["typed", true]);
  // A page that changed a composer before its drafts came saw none of its waiting changes: one is kept aside before the page's change.
  undo = refuseRenames((target) => target === recordFile(folder, "chat:y"));
  await writeJournal(folder, "journal-000000000000010-000001-0000.json", "chat:y", [], [["text|chat:y", "W"]]);
  const early = new ComposerDraftStore(dir);
  const shownEarly = await early.load(undefined, "p6");
  undo();
  assert.deepEqual(await early.write([{ key: "images|chat:y", value: ["typed early"], unseen: "p6" }], "p6"), []);
  assert.deepEqual([shownOf(shownEarly.drafts, "chat:y"), await valueOf(folder, "images|chat:y"), (await keptAside(folder)).includes("W")],
    [[{ key: "text|chat:y", value: "W" }], ["typed early"], true]);
  // A record written with the profile's value does not hold IndexedDB's: with nowhere to keep that, the window leaves it.
  const key = "text|chat:p";
  await writeRecord(folder, "chat:p", [[key, "B", "A"]]);
  await block(true);
  const loaded = await new ComposerDraftStore(dir).load({ entries: [{ key, value: "A" }] });
  assert.deepEqual([loaded.browserHeld, loaded.browserWrites.filter((write) => write.key === key)], [[key], []]);
  // A newer Electron that could not keep a moved-aside row reads IndexedDB again at the next start.
  const stamps: Array<string | undefined> = [];
  const importer = async (last: string | undefined) => {
    stamps.push(last);
    return { stamp: "s1", entries: [{ key: draftAsideKey("text|chat:z", "i1"), value: "Z" }] };
  };
  await new ComposerDraftStore(dir, importer).load();
  await block(false);
  await new ComposerDraftStore(dir, importer).load();
  assert.deepEqual([stamps, (await keptAside(folder)).includes("Z")], [[undefined, undefined], true]);
});

test("a page's own composers stay as it has them; a version not settled is written whole; versions are kept aside whole", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const block = async (blocked: boolean) => {
    for (const each of [path.join(folder, "conflicts"), path.join(dir, "composer-drafts-aside")]) {
      await rm(each, { recursive: true, force: true });
      if (blocked) await writeFile(each, "in the way");
    }
  };
  // A page's change made before its drafts came: its load shows the composer as the page has it, IndexedDB's version kept aside.
  const page = new ComposerDraftStore(dir);
  await page.write([{ key: "text|chat:a", value: "B", unseen: "p1" }], "p1");
  const own = await page.load({ entries: [{ key: "text|chat:a", value: "A" }, { key: "images|chat:a", value: ["X"] }] }, "p1");
  assert.deepEqual([shownOf(own.drafts, "chat:a"), own.browserWrites.filter(({ key }) => key !== DRAFT_GENERATION_KEY), await versions(folder)],
    [[{ key: "text|chat:a", value: "B" }], [{ key: "text|chat:a", value: "B" }, { key: "images|chat:a", remove: true }], ["indexeddb chat:a: images,text"]]);
  // Shown from IndexedDB while the profile's version could not be kept aside: the next change writes the version shown whole.
  await writeRecord(folder, "chat:b", [["text|chat:b", "A", "A"], ["images|chat:b", ["Y"], ["X"]]]);
  const store = new ComposerDraftStore(dir);
  await block(true);
  const unsettled = await store.load({ entries: [{ key: "text|chat:b", value: "C" }, { key: "images|chat:b", value: ["X"] }] });
  await block(false);
  await store.write([{ key: "text|chat:b", value: "D" }], "p2");
  // A record that could not be read at load was never shown: the composer's next change moves it aside.
  await writeRecord(folder, "chat:c", [["text|chat:c", "A", "A"], ["images|chat:c", ["X"], ["X"]]]);
  await chmod(recordFile(folder, "chat:c"), 0o000);
  const reader = new ComposerDraftStore(dir);
  await reader.load();
  await reader.write([{ key: "text|chat:c", value: "B" }], "p3");
  // The rows of one version IndexedDB moved aside are kept aside as one version.
  const next = await new ComposerDraftStore(dir).load({ entries: [{ key: draftAsideKey("text|chat:d", "v1"), value: "A" }, { key: draftAsideKey("images|chat:d", "v1"), value: ["X"] }] });
  assert.deepEqual([shownOf(unsettled.drafts, "chat:b"), shownOf(next.drafts, "chat:b"), shownOf(next.drafts, "chat:c"), await versions(folder)], [
    [{ key: "images|chat:b", value: ["X"] }, { key: "text|chat:b", value: "C" }], [{ key: "images|chat:b", value: ["X"] }, { key: "text|chat:b", value: "D" }],
    [{ key: "text|chat:c", value: "B" }], ["indexeddb chat:d: images,text", "profile chat:b: images,text"]]);
  // IndexedDB made anew (no mark) with one new part does not replace an agreed profile version without keeping it.
  const recreated = merge({ "images|chat:e": ["Y"] }, [synced("text|chat:e", "A", "A"), synced("images|chat:e", ["X"], ["X"])]);
  assert.deepEqual(recreated.keepAside.map(({ source, parts }) => [source, parts.length]), [["profile", 2]]);
});

test("a change goes on what the window shows: a record that moved on under it is kept aside whole; a large value gone is asked for again", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const journal = (n: number) => path.join(folder, "journals", `journal-00000000000000${n}-000001-0000.json`);
  await writeRecord(folder, "chat:p", [["text|chat:p", "A"]]);
  await writeRecord(folder, "chat:q", [["text|chat:q", "A"], ["images|chat:q", ["X"]]]);
  await writeRecord(folder, "chat:r", [["text|chat:r", "A"], ["images|chat:r", ["X"]]]);
  await writeJournal(folder, path.basename(journal(1)), "chat:p", [["text|chat:p", "A"]], [["text|chat:p", "A"], ["images|chat:p", ["B"]]]);
  await writeJournal(folder, path.basename(journal(2)), "chat:q", [["text|chat:q", "A"], ["images|chat:q", ["X"]]], [["text|chat:q", "A"]]);
  for (const file of [journal(1), journal(2), recordFile(folder, "chat:r")]) await chmod(file, 0o000);
  const drafts = new ComposerDraftStore(dir);
  assert.deepEqual(sorted((await drafts.load()).drafts), [{ key: "images|chat:q", value: ["X"] }, { key: "text|chat:p", value: "A" }, { key: "text|chat:q", value: "A" }]);
  for (const file of [journal(1), journal(2), recordFile(folder, "chat:r")]) await chmod(file, 0o600);
  assert.deepEqual(await drafts.write([{ key: "text|chat:p", value: "C" }, { key: "text|chat:q", value: "C" }, { key: "text|chat:r", value: "C" }], "p1"), []);
  assert.deepEqual(await Promise.all(["text|chat:p", "images|chat:p", "text|chat:q", "images|chat:q", "text|chat:r", "images|chat:r"].map((key) => valueOf(folder, key))),
    ["C", undefined, "C", ["X"], "C", undefined]);
  assert.deepEqual(await versions(folder), ["profile chat:p: images,text", "profile chat:q: text", "profile chat:r: images,text"]);
  // A blob that cannot be read makes its record unreadable; one gone meanwhile is asked of the window again, nothing waits.
  const big = (fill: string) => [fill.repeat(40_000)];
  await drafts.write([{ key: "text|chat:m", value: "t1" }, { key: "images|chat:m", value: big("m") }, { key: "images|chat:l", value: big("l") }], "p1");
  await rm(path.join(folder, "blobs", `${hashDraft(big("m"))}.json`));
  assert.deepEqual(await drafts.write([{ key: "text|chat:m", value: "t2" }], "p1"), ["images|chat:m"]);
  assert.deepEqual([await valueOf(folder, "text|chat:m"), await waiting(folder)], ["t2", []]);
  await drafts.write([{ key: "images|chat:m", value: big("m") }], "p1");
  await writeFile(path.join(folder, "blobs", `${hashDraft(big("l"))}.json`), "{torn");
  const later = new ComposerDraftStore(dir);
  assert.deepEqual(shownOf((await later.load()).drafts, "chat:l"), []);
  await later.write([{ key: "text|chat:l", value: "D" }], "p2");
  assert.deepEqual([shownOf((await new ComposerDraftStore(dir).load()).drafts, "chat:l"), await valueOf(folder, "images|chat:m")], [[{ key: "text|chat:l", value: "D" }], big("m")]);
  // A waiting change that empties a draft is made, though the record holds no value of it.
  await mkdir(path.join(folder, "journals"), { recursive: true });
  await writeFile(journal(3), JSON.stringify({ base: signature([]), keep: false, supersedes: [], composer: "chat:t", parts: [{ key: "text|chat:t", deleted: true }] }));
  await new ComposerDraftStore(dir).write([{ key: "text|chat:other", value: "o" }]);
  assert.equal((await record(folder, "chat:t")).get("text|chat:t")?.deleted, true);
  // beta.2's part files wait while one of them can neither be read nor moved aside: a composer is not split.
  await writeFile(path.join(folder, `${sha("text|chat:s")}.json`), JSON.stringify({ key: "text|chat:s", value: "s" }));
  await writeFile(path.join(folder, `${sha("images|chat:s")}.json`), JSON.stringify({ key: "images|chat:s", value: ["s"] }));
  await chmod(path.join(folder, `${sha("images|chat:s")}.json`), 0o000);
  await chmod(folder, 0o500);
  await new ComposerDraftStore(dir).load().catch(() => undefined);
  await chmod(folder, 0o700);
  assert.equal(await exists(recordFile(folder, "chat:s")), false);
  await chmod(path.join(folder, `${sha("images|chat:s")}.json`), 0o600);
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([await valueOf(folder, "text|chat:s"), await valueOf(folder, "images|chat:s")], ["s", ["s"]]);
});

test("what a page never saw or a read refused once is never replaced, and a large value keeps a copy while anything names it", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const conflicts = path.join(folder, "conflicts");
  const big = (fill: string) => fill.repeat(40_000);
  const blob = (value: unknown) => path.join(folder, "blobs", `${hashDraft(value)}.json`);
  const rawAside = async (composer: string) => (await Promise.all((await readdir(conflicts)).filter((name) => name.endsWith(`-${sha(composer)}.json`))
    .map(async (name) => (JSON.parse(await readFile(path.join(conflicts, name), "utf8")) as { parts: Part[] }).parts.map(({ value }) => value)))).flat();
  // A journal shown to a page that then changed the composer before its drafts came stays when it cannot be kept aside, through a second change.
  let undo = refuseRenames((target) => target === recordFile(folder, "chat:v"));
  await writeJournal(folder, "journal-000000000000001-000001-0000.json", "chat:v", [], [["text|chat:v", "W"]]);
  const early = new ComposerDraftStore(dir);
  await early.load(undefined, "p1");
  undo();
  undo = refuseRenames((target) => target.startsWith(conflicts) || target.includes("composer-drafts-aside"));
  await early.write([{ key: "images|chat:v", value: ["early"], unseen: "p1" }], "p1");
  await early.write([{ key: "images|chat:v", value: ["later"] }], "p1");
  undo();
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([await valueOf(folder, "images|chat:v"), (await keptAside(folder)).includes("W")], [["later"], true]);
  // A record whose first read is refused is moved aside before beta.2's part files or a journal replace it.
  await writeRecord(folder, "chat:g", [["text|chat:g", "A"], ["images|chat:g", ["X"]]]);
  await writeFile(path.join(folder, `${sha("text|chat:g")}.json`), JSON.stringify({ key: "text|chat:g", value: "B" }));
  undo = refuseCalls("readFile", recordFile(folder, "chat:g"), [1]);
  await new ComposerDraftStore(dir).load();
  undo();
  await writeRecord(folder, "chat:h", [["text|chat:h", "C"], ["images|chat:h", ["X"]]]);
  await writeJournal(folder, "journal-000000000000002-000001-0000.json", "chat:h", [["text|chat:h", "A"], ["images|chat:h", ["X"]]], [["text|chat:h", "B"], ["images|chat:h", ["Y"]]]);
  undo = refuseCalls("readFile", recordFile(folder, "chat:h"), [1]);
  await new ComposerDraftStore(dir).load();
  undo();
  assert.deepEqual([await valueOf(folder, "text|chat:g"), await rawAside("chat:g"), await valueOf(folder, "text|chat:h"), await rawAside("chat:h")],
    ["B", ["A", ["X"]], "B", ["C", ["X"]]]);
  // A journal next to the drafts' folder names its large value: a start that cannot list that folder removes no blob.
  undo = refuseRenames((target) => target === recordFile(folder, "chat:k") || target.startsWith(path.join(folder, "journals")));
  assert.deepEqual(await new ComposerDraftStore(dir).write([{ key: "text|chat:k", value: big("k") }]), ["text|chat:k"]);
  undo();
  await chmod(path.join(dir, "composer-drafts-aside"), 0o000);
  await new ComposerDraftStore(dir).load();
  await chmod(path.join(dir, "composer-drafts-aside"), 0o700);
  assert.equal(await exists(blob(big("k"))), true);
  // An unreadable record whose blobs cannot be listed stays where it is; the change waits and keeps it aside, large value linked, once it is read.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:n", value: "A" }, { key: "images|chat:n", value: [big("n")] }]);
  await chmod(recordFile(folder, "chat:n"), 0o000);
  await chmod(path.join(folder, "blobs"), 0o300);
  assert.deepEqual(await new ComposerDraftStore(dir).write([{ key: "text|chat:n", value: "B" }]), ["text|chat:n"]);
  await chmod(path.join(folder, "blobs"), 0o700);
  await chmod(recordFile(folder, "chat:n"), 0o600);
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([await valueOf(folder, "text|chat:n"), (await keptAside(folder)).filter((value) => Array.isArray(value) && value[0] === big("n")).length], ["B", 1]);
  // A fresh write of a value whose blob is damaged writes the blob again.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:b", value: big("b") }]);
  await writeFile(blob(big("b")), "{x}");
  const damaged = new ComposerDraftStore(dir);
  assert.deepEqual(shownOf((await damaged.load()).drafts, "chat:b"), []);
  assert.deepEqual(await damaged.write([{ key: "text|chat:c", value: big("b") }]), []);
  const repaired = (await new ComposerDraftStore(dir).load()).drafts;
  assert.deepEqual([shownOf(repaired, "chat:b"), shownOf(repaired, "chat:c")], [[{ key: "text|chat:b", value: big("b") }], [{ key: "text|chat:c", value: big("b") }]]);
  // A record a start writes (the copies now agree) that cannot be looked at afterwards still names its large value.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:a", value: big("a") }]);
  undo = refuseCalls("stat", recordFile(folder, "chat:a"), [3]);
  await new ComposerDraftStore(dir).load({ entries: [{ key: "text|chat:a", value: big("a") }] });
  undo();
  assert.deepEqual([await exists(blob(big("a"))), await valueOf(folder, "text|chat:a")], [true, big("a")]);
  // A change made before the drafts came empties what the composer showed from IndexedDB, its record unreadable: a later start shows the change.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:i", value: "saved" }]);
  await chmod(recordFile(folder, "chat:i"), 0o000);
  const old = { entries: [{ key: "text|chat:i", value: "old" }, { key: "images|chat:i", value: ["picture"] }] };
  const slow = new ComposerDraftStore(dir);
  await slow.load(old, "p2");
  await slow.write([{ key: "text|chat:i", value: "hello", unseen: "p2" }], "p2");
  assert.deepEqual(shownOf((await new ComposerDraftStore(dir).load(old)).drafts, "chat:i"), [{ key: "text|chat:i", value: "hello" }]);
  // A page's own composer whose record is not read at its load keeps the version the page wrote: its next change goes on it.
  const own = new ComposerDraftStore(dir);
  await own.write([{ key: "text|chat:x", value: "C", unseen: "p3" }, { key: "images|chat:x", value: ["Z"], unseen: "p3" }], "p3");
  undo = refuseCalls("readFile", recordFile(folder, "chat:x"), [1]);
  await own.load({ entries: [{ key: "text|chat:x", value: "C" }] }, "p3");
  undo();
  await own.write([{ key: "images|chat:x", value: ["Z2"], browser: "committed" }], "p3");
  assert.deepEqual([await valueOf(folder, "text|chat:x"), await valueOf(folder, "images|chat:x")], ["C", ["Z2"]]);
  // A large value whose blob cannot be read once while a start writes its record is not collected.
  const fresh = await userData();
  const freshBlob = path.join(fresh, "composer-drafts", "blobs", `${hashDraft(big("e"))}.json`);
  await new ComposerDraftStore(fresh).write([{ key: "text|chat:e", value: big("e") }]);
  const undoStat = refuseCalls("stat", freshBlob, [1]);
  undo = refuseCalls("readFile", freshBlob, [2]);
  await new ComposerDraftStore(fresh).load({ entries: [{ key: "text|chat:e", value: big("e") }] });
  undo();
  undoStat();
  assert.deepEqual(shownOf((await new ComposerDraftStore(fresh).load()).drafts, "chat:e"), [{ key: "text|chat:e", value: big("e") }]);
  // A blob damaged after it was checked is not trusted: the same value written again rewrites it.
  const same = new ComposerDraftStore(dir);
  await same.write([{ key: "text|chat:d", value: big("d") }]);
  await writeFile(blob(big("d")), "{x}");
  await same.write([{ key: "text|chat:f", value: big("d") }]);
  const rewritten = (await new ComposerDraftStore(dir).load()).drafts;
  assert.deepEqual([shownOf(rewritten, "chat:d"), shownOf(rewritten, "chat:f")], [[{ key: "text|chat:d", value: big("d") }], [{ key: "text|chat:f", value: big("d") }]]);
  // A version kept aside from its value never links a damaged blob.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:j", value: big("j") }]);
  await writeFile(blob(big("j")), "{x}");
  const intact = new ComposerDraftStore(dir);
  await intact.write([{ key: "text|chat:j", value: "C", unseen: "p4" }], "p4");
  await intact.load({ entries: [{ key: "text|chat:j", value: big("j") }] }, "p4");
  assert.equal((await keptAside(folder)).includes(big("j")), true);
  // A large value the window shows stays named when its blob cannot be read for a moment; the window is asked for it again.
  const moment = new ComposerDraftStore(dir);
  await moment.write([{ key: "text|chat:y", value: big("y") }]);
  const undoMoment = refuseCalls("stat", blob(big("y")), [4]);
  undo = refuseCalls("readFile", blob(big("y")), [2]);
  assert.deepEqual(await moment.write([{ key: "images|chat:y", value: ["X"] }]), ["text|chat:y"]);
  undo();
  undoMoment();
  assert.deepEqual(shownOf((await new ComposerDraftStore(dir).load()).drafts, "chat:y"), [{ key: "images|chat:y", value: ["X"] }, { key: "text|chat:y", value: big("y") }]);
  // A copy kept aside is checked, never trusted by its name or list: a damaged one is made whole again before IndexedDB's row is let go.
  const keptCopy = path.join(conflicts, `blob-${hashDraft(big("m"))}.json`);
  const replaceWithDamaged = async () => { await rm(keptCopy); await writeFile(keptCopy, "{x}"); };
  const copyValue = async () => JSON.parse(await readFile(keptCopy, "utf8")).value;
  const asideRows = (id: string, images: unknown[] = []) => ({ entries: [{ key: draftAsideKey("text|chat:m", id), value: big("m") }, ...images.map((value) => ({ key: draftAsideKey("images|chat:m", id), value }))] });
  await new ComposerDraftStore(dir).load(asideRows("v1"));
  await replaceWithDamaged();
  await new ComposerDraftStore(dir).load(asideRows("v1"));
  assert.equal(await copyValue(), big("m"));
  await new ComposerDraftStore(dir).write([{ key: "text|chat:o", value: big("m") }]);
  await replaceWithDamaged();
  await new ComposerDraftStore(dir).load(asideRows("v2", [["Y"]]));
  assert.equal(await copyValue(), big("m"));
  // A blob that changes while it is read, or right after it is written, is not remembered as checked: the same value written again rewrites it.
  await new ComposerDraftStore(dir).write([{ key: "text|chat:q", value: big("q") }]);
  const racing = new ComposerDraftStore(dir);
  undo = damageAfter("readFile", blob(big("q")));
  await racing.load();
  undo();
  await racing.write([{ key: "text|chat:r", value: big("q") }]);
  undo = damageAfter("rename", blob(big("s")));
  await racing.write([{ key: "text|chat:s", value: big("s") }]);
  undo();
  await racing.write([{ key: "text|chat:t", value: big("s") }]);
  const raced = (await new ComposerDraftStore(dir).load()).drafts;
  assert.deepEqual([shownOf(raced, "chat:r"), shownOf(raced, "chat:t")], [[{ key: "text|chat:r", value: big("q") }], [{ key: "text|chat:t", value: big("s") }]]);
  // A part file of beta.2 that cannot be removed is emptied where it is.
  await writeFile(path.join(folder, `${sha("text|chat:u")}.json`), JSON.stringify({ key: "text|chat:u", value: "beta.2" }));
  await chmod(folder, 0o500);
  await new ComposerDraftStore(dir).load();
  await chmod(folder, 0o700);
  assert.deepEqual([await valueOf(folder, "text|chat:u"), JSON.parse(await readFile(path.join(folder, `${sha("text|chat:u")}.json`), "utf8"))],
    ["beta.2", { key: "text|chat:u", deleted: true, synced: null }]);
});

test("a profile folder replaced while the app runs is not written or emptied", async () => {
  const dir = await userData();
  await mkdir(dir, { recursive: true });
  noteDataFolder(dir);
  const drafts = new ComposerDraftStore(dir);
  await drafts.write([{ key: "text|chat:a", value: "a", browser: "committed" }]);
  await rename(dir, `${dir}-moved`);
  await cp(`${dir}-moved`, dir, { recursive: true });
  assert.deepEqual(await drafts.write([{ key: "text|chat:a", remove: true, browser: "committed" }]), ["text|chat:a"]);
  assert.deepEqual([(await readdir(path.join(dir, "composer-drafts"))).length, (await readdir(path.join(dir, "composer-drafts", "records"))).length], [1, 1]);
});
