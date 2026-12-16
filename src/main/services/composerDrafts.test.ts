import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fsPromises, { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

import { DRAFT_GENERATION_KEY, browserStoreIsPrimary, draftAsideKey, encodeDraft } from "../../shared/composerDraftCodec";
import { hashDraft, mergeDrafts, type DraftRecord } from "./composerDraftMerge";
import { ComposerDraftStore, parseBrowserDraftSnapshot, parseComposerDraftWrites } from "./composerDrafts";
import { noteDataFolder } from "./databaseFileGuard";

const sorted = <T extends { key: string }>(entries: T[]) => [...entries].sort((a, b) => a.key.localeCompare(b.key));
const synced = (key: string, value: unknown, at: unknown): DraftRecord => ({ key, value, synced: hashDraft(at) });
const draftFile = (folder: string, key: string) => path.join(folder, `${createHash("sha256").update(key).digest("hex")}.json`);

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

/** The values kept aside, in `conflicts` or next to the drafts' folder. */
async function keptAside(folder: string): Promise<unknown[]> {
  const dirs = [path.join(folder, "conflicts"), path.join(path.dirname(folder), "composer-drafts-aside")];
  const files = (await Promise.all(dirs.map(async (dir) => (await readdir(dir).catch(() => [] as string[])).map((name) => path.join(dir, name))))).flat();
  const values = await Promise.all(files.map(async (file) => {
    try {
      return JSON.parse(await readFile(file, "utf8")).value;
    } catch {
      return undefined;
    }
  }));
  return values.filter((value) => value !== undefined).sort();
}

/** The refused changes waiting in journals, [draft, value], in the drafts' folder or next to it. */
async function waiting(folder: string): Promise<unknown[]> {
  const dirs = [folder, path.join(path.dirname(folder), "composer-drafts-aside")];
  const journals = (await Promise.all(dirs.map(async (dir) => (await readdir(dir).catch(() => [] as string[]))
    .filter((name) => name.startsWith("journal-")).map((name) => path.join(dir, name))))).flat();
  const ops = (await Promise.all(journals.map(async (file) => JSON.parse(await readFile(file, "utf8").catch(() => "[]")) as Array<{ key: string; value?: unknown }>))).flat();
  return ops.map(({ key, value }) => [key, value]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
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

test("the profile keeps a Local pick, finishes a journal a stop left, and keeps what it cannot read", async () => {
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
  // A journal of an older build, which says nothing of what the window showed: what it replaces is kept aside.
  assert.deepEqual([(await readdir(folder)).filter((name) => !/^[0-9a-f]{64}\.json$/.test(name)).sort(), await keptAside(folder)],
    [["broken.json", "conflicts", "state.json"], ["a2", ["x"]]]);
  await writeFile(path.join(folder, "journal.json"), "{half a journal");
  await new ComposerDraftStore(dir).load();
  assert.deepEqual([(await readdir(folder)).includes("journal.json"), (await readdir(path.join(folder, "conflicts"))).length], [false, 3]);
  const bad = [undefined, [null], [{ key: "", value: 1 }], [{ key: "k" }], [{ key: "text|new", value: 3 }], [{ key: "a", remove: true }, { key: DRAFT_GENERATION_KEY, value: 1 }],
    [{ key: "a", value: 1, browser: "maybe" }], [{ key: "a", value: 1, unseen: true }], [{ key: draftAsideKey("text|a", "i"), value: "x" }]];
  for (const raw of bad) assert.throws(() => parseComposerDraftWrites(raw));
  for (const entries of [[{ value: 1 }], [{ key: "text|a", value: 55 }], [{ key: DRAFT_GENERATION_KEY, value: 1 }]]) {
    assert.deepEqual(parseBrowserDraftSnapshot({ entries }), { unreadable: true });
  }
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
  await first.write([{ key: "text|chat:a", value: "A2" }, { key: "text|chat:b", remove: true }]);
  assert.deepEqual((await new ComposerDraftStore(dir, importer).load()).drafts, [{ key: "text|chat:a", value: "A2" }]);
  rows = [...rows, { key: "text|chat:c", value: "typed in 1.11.23" }];
  assert.deepEqual(sorted((await new ComposerDraftStore(dir, importer).load()).drafts), [
    { key: "text|chat:a", value: "A2" }, { key: "text|chat:c", value: "typed in 1.11.23" }]);
  assert.deepEqual(reads, [undefined, "s2", "s2"]);
  // A draft not written, or a file not read, is read from the copy again at the next start.
  for (const before of [false, true]) {
    const blocked = await userData();
    const file = draftFile(path.join(blocked, "composer-drafts"), "text|chat:b");
    if (before) await mkdir(path.join(file, "in the way"), { recursive: true });
    const undo = refuseRenames((target) => !before && target === file);
    await new ComposerDraftStore(blocked, importer).load();
    undo();
    await rm(file, { recursive: true, force: true });
    assert.deepEqual(sorted((await new ComposerDraftStore(blocked, importer).load()).drafts), sorted(rows));
  }
});

test("one composer that cannot be written holds back no other, whole, and waits in a journal; IndexedDB maybe ahead is kept aside", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  let undo = refuseRenames((target) => target === draftFile(folder, "images|chat:a"));
  assert.deepEqual(await drafts.write([{ key: "images|chat:a", value: ["big"] }, { key: "text|chat:a", value: "a1" }, { key: "text|chat:b", value: "b1", browser: "committed" }]),
    ["images|chat:a", "text|chat:a"]);
  undo();
  assert.deepEqual([await keptAside(folder), await waiting(folder), (await readdir(folder)).includes(path.basename(draftFile(folder, "text|chat:a")))],
    [[], [["images|chat:a", ["big"]], ["text|chat:a", "a1"]], false]);
  // A window write that fails leaves what the copies agreed on as it was; once written, its journal goes.
  undo = refuseRenames((target) => target === draftFile(folder, "text|chat:b"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:b", value: "b2" }]), ["text|chat:b"]);
  undo();
  await drafts.write([{ key: "text|chat:b", value: "b2" }]);
  assert.equal(JSON.parse(await readFile(draftFile(folder, "text|chat:b"), "utf8")).synced, hashDraft("b1"));
  await drafts.write([{ key: "text|chat:b", value: "b2", browser: "unknown" }]);
  assert.deepEqual(await waiting(folder), [["images|chat:a", ["big"]], ["text|chat:a", "a1"]]);
  // The next start makes the refused changes.
  const again = await new ComposerDraftStore(dir).load({ entries: [{ key: "text|chat:b", value: "b1" }] });
  assert.deepEqual([sorted(again.drafts), await keptAside(folder), await waiting(folder)],
    [[{ key: "images|chat:a", value: ["big"] }, { key: "text|chat:a", value: "a1" }, { key: "text|chat:b", value: "b2" }], ["b1"], []]);
  // A file that cannot be read: IndexedDB's value is shown, no mark goes there, and a write moves the file aside first.
  const file = draftFile(folder, "text|chat:c");
  await writeFile(file, "{torn");
  const third = new ComposerDraftStore(dir);
  const loaded = await third.load({ entries: [{ key: "text|chat:c", value: "c in IndexedDB" }] });
  assert.deepEqual([loaded.drafts.find((entry) => entry.key === "text|chat:c"), loaded.browserWrites.some((write) => write.key === DRAFT_GENERATION_KEY)],
    [{ key: "text|chat:c", value: "c in IndexedDB" }, false]);
  await third.write([{ key: "text|chat:c", value: "c typed" }]);
  assert.deepEqual([JSON.parse(await readFile(file, "utf8")).value, await keptAside(folder)], ["c typed", ["b1", "c in IndexedDB"]]);
  // A change made before the saved drafts were shown keeps the saved value aside, its composer once per page, by a
  // link to its file (read or not); a file that cannot be read is moved aside.
  for (let round = 0; round < 2; round += 1) await third.write([{ key: "text|chat:c", value: "typed unseen", unseen: "p1" }]);
  await chmod(file, 0o000);
  await third.write([{ key: "text|chat:c", value: "after unread", unseen: "p1" }]);
  await writeFile(file, "{torn again");
  await third.write([{ key: "text|chat:c", value: "after torn", unseen: "p1" }]);
  const conflicts = await readdir(path.join(folder, "conflicts"));
  const linkedUnread = `${path.basename(file, ".json")}-${hashDraft("typed unseen")}.json`;
  assert.deepEqual([await keptAside(folder), conflicts.includes(linkedUnread), conflicts.filter((name) => name.startsWith("composer-")).length, JSON.parse(await readFile(file, "utf8")).value],
    [["b1", "c in IndexedDB", "c typed"], true, 3, "after torn"]);
  const movedAside = conflicts.filter((name) => name.endsWith(`-${path.basename(file)}`));
  assert.deepEqual((await Promise.all(movedAside.map((name) => readFile(path.join(folder, "conflicts", name), "utf8")))).sort(), ["{torn", "{torn again"]);
  // A folder that cannot be listed is not an empty one: a journal in it is finished before the next change.
  await writeFile(path.join(folder, "journal.json"), JSON.stringify([{ key: "text|chat:c", value: "stale", synced: null }, { key: "text|chat:d", remove: true }]));
  const fourth = new ComposerDraftStore(dir);
  await chmod(folder, 0o300);
  await assert.rejects(fourth.load({ entries: [] }));
  await chmod(folder, 0o700);
  await fourth.write([{ key: "text|chat:c", value: "c newer" }]);
  assert.deepEqual([(await readdir(folder)).includes("journal.json"), JSON.parse(await readFile(file, "utf8")).value], [false, "c newer"]);
});

test("nothing saved is replaced unseen: a late journal, a hidden file, a blocked conflicts folder, a held IndexedDB value", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const key = "text|chat:k";
  await new ComposerDraftStore(dir).write([{ key, value: "A", browser: "committed" }]);
  // A journal not read at load is finished at the next change: what it wrote is kept aside before the change replaces it.
  const journal = path.join(folder, "journal.json");
  await writeFile(journal, JSON.stringify([{ key, value: "B", synced: null, seen: hashDraft("A") }, { key: "text|chat:other", value: "O", synced: null }]));
  await chmod(journal, 0o000);
  const late = new ComposerDraftStore(dir);
  assert.deepEqual((await late.load({ entries: [{ key, value: "A" }] })).drafts, [{ key, value: "A" }]);
  await chmod(journal, 0o600);
  await late.write([{ key, value: "C" }]);
  assert.deepEqual(await keptAside(folder), ["B"]);
  // A journal left halfway replaces no file the window did not show, readable or not.
  await writeFile(draftFile(folder, key), JSON.stringify({ key, value: "hidden" }));
  await writeFile(journal, JSON.stringify([{ key, value: "N", seen: hashDraft("shown") }, { key: "text|chat:other", remove: true, seen: hashDraft("O") }]));
  await new ComposerDraftStore(dir).load({ entries: [] });
  assert.deepEqual(await keptAside(folder), ["B", "hidden"]);
  // With `conflicts` not a folder, a value is kept aside next to the drafts' folder; with nowhere to keep it, the change waits.
  const aside = path.join(dir, "composer-drafts-aside");
  await rm(path.join(folder, "conflicts"), { recursive: true });
  await writeFile(path.join(folder, "conflicts"), "in the way");
  const blocked = new ComposerDraftStore(dir);
  await blocked.load({ entries: [{ key, value: "in IndexedDB" }] });
  assert.deepEqual([await blocked.write([{ key, value: "typed" }]), await keptAside(folder)], [[], ["in IndexedDB"]]);
  await writeFile(draftFile(folder, key), JSON.stringify({ key, value: "changed meanwhile" }));
  await rm(aside, { recursive: true });
  await writeFile(aside, "in the way");
  assert.deepEqual(await blocked.write([{ key, value: "typed again" }]), [key]);
  // Two changes, one of which cannot be written: it waits in a journal of its own (the latest per draft), made at the next start.
  await rm(draftFile(folder, key));
  await mkdir(path.join(draftFile(folder, key), "in the way"), { recursive: true });
  assert.deepEqual(await blocked.write([{ key, value: "both" }, { key: "text|chat:other", value: "O2" }]), [key]);
  await rm(aside);
  assert.deepEqual(await waiting(folder), [[key, "both"]]);
  await new ComposerDraftStore(dir).load({ entries: [] });
  assert.deepEqual(JSON.parse(await readFile(draftFile(folder, key), "utf8")).value, "both");
  // IndexedDB's value of a conflict that cannot be kept aside is held: the window leaves it, the profile says it is not known.
  await rm(path.join(folder, "conflicts"));
  const restore = refuseRenames((target) => target.startsWith(aside) || target.startsWith(path.join(folder, "conflicts")));
  const held = new ComposerDraftStore(dir);
  const loaded = await held.load({ entries: [{ key, value: "in 1.11.23" }] });
  await held.write([{ key, value: "typed on 31" }]);
  restore();
  assert.deepEqual([loaded.browserHeld, loaded.browserWrites, "synced" in JSON.parse(await readFile(draftFile(folder, key), "utf8"))],
    [[key], [{ key: "text|chat:other", value: "O2" }], false]);
});

test("a refused change waits next to the drafts' folder, else is kept aside value by value; an unseen change keeps its composer whole", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const aside = path.join(dir, "composer-drafts-aside");
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  await chmod(folder, 0o500);
  assert.deepEqual(await drafts.write([{ key: "text|chat:v", value: "waits" }]), ["text|chat:v"]);
  assert.deepEqual(await waiting(folder), [["text|chat:v", "waits"]]);
  const undo = refuseRenames((target) => path.basename(target).startsWith("journal-"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:x", value: "refused" }]), ["text|chat:x"]);
  await mkdir(path.join(aside, `${path.basename(draftFile(folder, "images|chat:y"), ".json")}-${hashDraft(["blocked"])}.json`), { recursive: true });
  assert.deepEqual(await drafts.write([{ key: "images|chat:y", value: ["blocked"] }, { key: "text|chat:y", value: "kept" }]), ["images|chat:y", "text|chat:y"]);
  undo();
  await chmod(folder, 0o700);
  assert.deepEqual(await keptAside(folder), ["kept", "refused"]);
  await drafts.write([{ key: "text|chat:w", value: "saved", browser: "committed" }, { key: "images|chat:w", value: ["saved picture"], browser: "committed" }]);
  await drafts.write([{ key: "text|chat:w", value: "typed early", unseen: "p1" }, { key: "images|chat:w", remove: true, unseen: "p1" }]);
  const composers = await Promise.all((await readdir(path.join(folder, "conflicts"))).filter((name) => name.startsWith("composer-"))
    .map(async (name) => JSON.parse(await readFile(path.join(folder, "conflicts", name), "utf8"))));
  assert.deepEqual(composers.map(({ composer, parts }) => [composer, parts.map(({ key }: { key: string }) => key)]), [["chat:w", ["images|chat:w", "text|chat:w"]]]);
  assert.deepEqual(await keptAside(folder), ["kept", "refused", "saved", ["saved picture"]]);
});

test("a page's first change before its drafts came drops the saved parts it lacks; the latest refused change is made at the next start", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const record = async (key: string) => JSON.parse(await readFile(draftFile(folder, key), "utf8"));
  await new ComposerDraftStore(dir).write([{ key: "text|chat:u", value: "A", browser: "committed" }, { key: "images|chat:u", value: ["X"], browser: "committed" }]);
  // Typed, then a file added, before the drafts came, and quit: the composer stays as she saw it, the saved one kept aside once.
  const early = new ComposerDraftStore(dir);
  await early.write([{ key: "text|chat:u", value: "B", unseen: "p1" }]);
  await early.write([{ key: "files|chat:u", value: ["f"], unseen: "p1" }]);
  assert.deepEqual(sorted((await new ComposerDraftStore(dir).load()).drafts), [{ key: "files|chat:u", value: ["f"] }, { key: "text|chat:u", value: "B" }]);
  assert.deepEqual([await keptAside(folder), (await record("images|chat:u")).deleted, "synced" in await record("text|chat:u")], [["A", ["X"]], true, false]);
  await early.write([{ key: "text|chat:u", value: "C", unseen: "p2" }]);
  assert.deepEqual([await keptAside(folder), (await record("files|chat:u")).deleted], [["A", "B", ["X"], ["f"]], true]);
  // Refused twice: only the latest waits, and the next start makes it.
  const drafts = new ComposerDraftStore(dir);
  await drafts.load({ entries: [] });
  const undo = refuseRenames((target) => target === draftFile(folder, "text|chat:j"));
  for (const value of ["J1", "J2"]) assert.deepEqual(await drafts.write([{ key: "text|chat:j", value }]), ["text|chat:j"]);
  undo();
  assert.deepEqual(await waiting(folder), [["text|chat:j", "J2"]]);
  // A journal one later change overtook is kept aside; one that cannot be read stops no change.
  await writeFile(path.join(folder, "journal-000000000000001-000001-0000.json"), JSON.stringify([{ key: "text|chat:u", value: "old", base: hashDraft("B") }]));
  await writeFile(path.join(folder, "journal-000000000000002-000001-0000.json"), "[]");
  await chmod(path.join(folder, "journal-000000000000002-000001-0000.json"), 0o000);
  const next = new ComposerDraftStore(dir);
  const loaded = await next.load({ entries: [{ key: "text|chat:r", value: "R" }, { key: draftAsideKey("text|chat:r", "i1"), value: "R before" }] });
  assert.deepEqual([(await record("text|chat:j")).value, (await record("text|chat:u")).value, await waiting(folder)], ["J2", "C", []]);
  assert.deepEqual(await next.write([{ key: "text|chat:u", value: "D" }]), []);
  // A value the window moved to a row of its own in IndexedDB is kept aside here, and the row goes.
  assert.deepEqual([await keptAside(folder), loaded.browserWrites.filter((write) => "remove" in write)],
    [["A", "B", "R before", ["X"], ["f"], "old"].sort(), [{ key: draftAsideKey("text|chat:r", "i1"), remove: true }]]);
});

test("a window opened again finishes what its run left; a composer is made whole or kept aside whole; IndexedDB's value is held unless kept", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const conflicts = path.join(folder, "conflicts");
  const aside = path.join(dir, "composer-drafts-aside");
  const block = async (blocked: boolean) => {
    for (const each of [conflicts, aside]) await rm(each, { recursive: true, force: true });
    if (blocked) for (const each of [conflicts, aside]) await writeFile(each, "in the way");
  };
  const value = async (key: string) => JSON.parse(await readFile(draftFile(folder, key), "utf8").catch(() => "{}")).value;
  // A change refused in one window is made when a window is opened again in the same run; the next change drops nothing.
  const drafts = new ComposerDraftStore(dir);
  await drafts.load();
  await drafts.write([{ key: "text|chat:m", value: "A", browser: "committed" }]);
  let undo = refuseRenames((target) => target === draftFile(folder, "text|chat:m"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:m", value: "important" }]), ["text|chat:m"]);
  undo();
  assert.deepEqual((await drafts.load()).drafts, [{ key: "text|chat:m", value: "important" }]);
  // A composer refused as one waits in one journal; a part that cannot be made undoes the parts made before it.
  await drafts.write([{ key: "text|chat:n", value: "A", browser: "committed" }, { key: "images|chat:n", value: ["X"], browser: "committed" }]);
  undo = refuseRenames((target) => target === draftFile(folder, "images|chat:n"));
  assert.deepEqual(await drafts.write([{ key: "text|chat:n", value: "B" }, { key: "images|chat:n", value: ["Y"] }]), ["text|chat:n", "images|chat:n"]);
  undo();
  const journals = (await readdir(folder)).filter((name) => name.startsWith("journal-"));
  assert.deepEqual([await value("text|chat:n"), journals.length, await waiting(folder)], ["A", 1, [["images|chat:n", ["Y"]], ["text|chat:n", "B"]]]);
  // Changed before it was shown, with nowhere to keep its saved version: it waits with the removal of the saved
  // parts it lacks, and the next start makes it whole, keeping the saved version aside.
  await drafts.write([{ key: "text|chat:u", value: "A", browser: "committed" }, { key: "images|chat:u", value: ["X"], browser: "committed" }]);
  await block(true);
  assert.deepEqual(await new ComposerDraftStore(dir).write([{ key: "text|chat:u", value: "B", unseen: "p1" }]), ["text|chat:u"]);
  await block(false);
  const next = await new ComposerDraftStore(dir).load();
  assert.deepEqual([sorted(next.drafts).filter(({ key }) => key.endsWith("chat:u") || key.endsWith("chat:n")), await keptAside(folder)],
    [[{ key: "images|chat:n", value: ["Y"] }, { key: "text|chat:n", value: "B" }, { key: "text|chat:u", value: "B" }], ["A", ["X"]]]);
  // One made before its composer was shown is made once the composer's saved version is kept aside whole.
  await writeFile(path.join(folder, "journal-000000000000001-000001-0000.json"), JSON.stringify([{ key: "text|chat:n", value: "T", base: hashDraft("B"), unseen: true }]));
  await new ComposerDraftStore(dir).load();
  const versions = async () => (await readdir(conflicts)).filter((name) => name.startsWith("composer-")).length;
  assert.deepEqual([await value("text|chat:n"), await keptAside(folder), await versions()], ["T", ["A", "B", ["X"], ["Y"]], 2]);
  // A file written with the profile's value does not hold IndexedDB's: with nowhere to keep that, the window leaves it.
  const key = "text|chat:p";
  await writeFile(draftFile(folder, key), JSON.stringify({ key, value: "B", hash: hashDraft("B"), synced: hashDraft("A") }));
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

test("a page's own composers stay as it has them; a version not settled or not read is made whole; versions are kept aside whole", async () => {
  const dir = await userData();
  const folder = path.join(dir, "composer-drafts");
  const dirs = [path.join(folder, "conflicts"), path.join(dir, "composer-drafts-aside")];
  const block = async (blocked: boolean) => {
    for (const each of dirs) await rm(each, { recursive: true, force: true });
    if (blocked) for (const each of dirs) await writeFile(each, "in the way");
  };
  const versions = async () => (await Promise.all(dirs.map(async (each) => Promise.all((await readdir(each).catch(() => [] as string[]))
    .filter((name) => name.startsWith("composer-")).map(async (name) => JSON.parse(await readFile(path.join(each, name), "utf8")) as { composer: string; source: string; parts: Array<{ key: string }> })))))
    .flat().map(({ composer, source, parts }) => `${source} ${composer}: ${parts.map(({ key }) => key.split("|")[0]).sort().join(",")}`).sort();
  const record = (key: string, value: unknown, agreed: unknown) => writeFile(draftFile(folder, key), JSON.stringify({ key, value, hash: hashDraft(value), synced: hashDraft(agreed) }));
  const shownOf = (drafts: Array<{ key: string; value: unknown }>, composer: string) => sorted(drafts.filter(({ key }) => key.endsWith(`|${composer}`)));
  // A page's change made before its drafts came: its load shows the composer as the page has it, IndexedDB's version kept aside.
  const page = new ComposerDraftStore(dir);
  await page.write([{ key: "text|chat:a", value: "B", unseen: "p1" }]);
  const own = await page.load({ entries: [{ key: "text|chat:a", value: "A" }, { key: "images|chat:a", value: ["X"] }] }, "p1");
  assert.deepEqual([shownOf(own.drafts, "chat:a"), own.browserWrites.filter(({ key }) => key !== DRAFT_GENERATION_KEY), await versions()],
    [[{ key: "text|chat:a", value: "B" }], [{ key: "text|chat:a", value: "B" }, { key: "images|chat:a", remove: true }], ["indexeddb chat:a: images,text"]]);
  // Shown from IndexedDB while the profile's version could not be kept aside: the next change makes the version shown whole.
  await mkdir(folder, { recursive: true });
  await record("text|chat:b", "A", "A");
  await record("images|chat:b", ["Y"], ["X"]);
  const store = new ComposerDraftStore(dir);
  await block(true);
  const unsettled = await store.load({ entries: [{ key: "text|chat:b", value: "C" }, { key: "images|chat:b", value: ["X"] }] });
  await block(false);
  await store.write([{ key: "text|chat:b", value: "D" }]);
  // A part that could not be read at load was never shown: the composer's next change moves it aside.
  await record("text|chat:c", "A", "A");
  await record("images|chat:c", ["X"], ["X"]);
  await chmod(draftFile(folder, "images|chat:c"), 0o000);
  const reader = new ComposerDraftStore(dir);
  await reader.load();
  await reader.write([{ key: "text|chat:c", value: "B" }]);
  await chmod(draftFile(folder, "images|chat:c"), 0o600).catch(() => undefined);
  // The rows of one version IndexedDB moved aside are kept aside as one version.
  const next = await new ComposerDraftStore(dir).load({ entries: [{ key: draftAsideKey("text|chat:d", "v1"), value: "A" }, { key: draftAsideKey("images|chat:d", "v1"), value: ["X"] }] });
  assert.deepEqual([shownOf(unsettled.drafts, "chat:b"), shownOf(next.drafts, "chat:b"), shownOf(next.drafts, "chat:c"), await versions()], [
    [{ key: "images|chat:b", value: ["X"] }, { key: "text|chat:b", value: "C" }], [{ key: "images|chat:b", value: ["X"] }, { key: "text|chat:b", value: "D" }],
    [{ key: "text|chat:c", value: "B" }], ["indexeddb chat:d: images,text", "profile chat:b: images,text"]]);
  // IndexedDB made anew (no mark) with one new part does not replace an agreed profile version without keeping it.
  const recreated = merge({ "images|chat:e": ["Y"] }, [synced("text|chat:e", "A", "A"), synced("images|chat:e", ["X"], ["X"])]);
  assert.deepEqual(recreated.keepAside.map(({ source, parts }) => [source, parts.length]), [["profile", 2]]);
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
  assert.equal((await readdir(path.join(dir, "composer-drafts"))).length, 1);
});
