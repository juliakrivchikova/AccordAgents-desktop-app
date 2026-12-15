import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite, DraftBrowserState, LoadedComposerDrafts } from "../../shared/types";
import { DRAFT_GENERATION_KEY, draftFromJson, draftToJson } from "../../shared/composerDraftCodec";
import { refuseWhenDataGone } from "./databaseFileGuard";
import { hashDraft, mergeDrafts, recordJson, type DraftFileOp, type DraftFilesSnapshot, type DraftRecord } from "./composerDraftMerge";

const STATE_FILE = "state.json";
const JOURNAL_FILE = "journal.json";
const CONFLICTS_DIR = "conflicts";
/** A value kept aside next to the drafts, when `conflicts` cannot be written. */
const ASIDE_SUFFIX = ".aside";
const KEY_MAX_LENGTH = 100_000;
const READS_AT_ONCE = 16;
const UNREADABLE = Symbol("unreadable");

/** A newer Electron's read of IndexedDB (composerDraftImport.ts): its rows,
 *  or none when it has not changed since the copy marked `stamp`. */
export interface BrowserDraftCopy {
  stamp: string;
  entries?: ComposerDraftEntry[];
}

export type BrowserDraftImporter = (lastStamp: string | undefined) => Promise<BrowserDraftCopy>;

interface DraftState {
  generation?: string;
  importStamp?: string;
}

interface FilesRead extends DraftFilesSnapshot {
  someUnreadable: boolean;
  state: DraftState;
  stateUnreadable: boolean;
}

/**
 * The composer's unsent drafts (renderer/app/composer-draft-store.ts), one
 * file per draft under userData/composer-drafts, each written whole and
 * renamed into place, one change at a time; a change of several drafts is
 * first written whole to a journal, so a stop halfway is finished at the
 * next start.
 *
 * Until 1.11.24-beta.1 they lived only in the window's IndexedDB, and
 * 1.11.23 and older read nothing else. Electron 45 changes that IndexedDB's
 * format in place, and Electron 31 then deletes it. So a build on Electron
 * 31 keeps IndexedDB current as well (the window writes it first), and a
 * newer Electron never opens it: it reads a copy (`importer`) and keeps
 * only the files. The two copies are settled draft by draft at each start
 * (composerDraftMerge.ts). No change replaces a value the window did not
 * show without keeping it aside first (`conflicts`), and a change that
 * cannot be written is kept aside too, so it is not only in the window.
 */
export class ComposerDraftStore {
  private readonly dir: string;
  private chain: Promise<void> = Promise.resolve();
  private recovered = false;
  /** Per draft, what the copies last agreed IndexedDB held (DraftRecord.synced). */
  private readonly synced = new Map<string, string | null | undefined>();
  /** Whether IndexedDB's state is known for every draft without a record. */
  private browserKnown = false;
  /** Draft files there but not readable at load: what the copies agreed on
   *  for them is not known. */
  private readonly unreadableFiles = new Set<string>();
  /** Per draft, the hash of the value the window showed or last wrote: the
   *  value a change of the window replaces knowingly. */
  private readonly seen = new Map<string, string>();
  /** Per draft, the values kept aside in this run (each once). */
  private readonly keptAside = new Map<string, Set<string>>();

  constructor(userDataPath: string, private readonly importer?: BrowserDraftImporter) {
    this.dir = path.join(userDataPath, "composer-drafts");
  }

  /** The drafts to show. An Electron 31 window passes what its IndexedDB
   *  holds and gets the changes that make it match; otherwise IndexedDB is
   *  read through the importer, when there is one. */
  load(browser?: BrowserDraftSnapshot): Promise<LoadedComposerDrafts> {
    return this.queue(async () => {
      this.seen.clear();
      const loaded = await this.settle(browser);
      for (const { key, value } of loaded.drafts) this.seen.set(key, hashDraft(value));
      return loaded;
    });
  }

  private async settle(browser: BrowserDraftSnapshot | undefined): Promise<LoadedComposerDrafts> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const recovered = await this.recover().then(() => true, () => false);
    const files = await this.readFiles();
    let rows: Map<string, unknown> | undefined;
    let stamp: string | undefined;
    if (browser) {
      rows = "entries" in browser ? new Map(browser.entries.map((entry) => [entry.key, entry.value])) : undefined;
    } else if (this.importer) {
      // A draft whose file cannot be read is shown from IndexedDB: read it again.
      const copy = await this.importer(files.someUnreadable ? undefined : files.state.importStamp).catch(() => undefined);
      stamp = copy?.stamp;
      if (copy && !copy.entries) {
        await refuseWhenDataGone(this.dir, { folderOnly: true });
        this.browserKnown = !files.stateUnreadable;
        return { drafts: shownFromFiles(files), browserWrites: [], browserHeld: [] };
      }
      rows = copy?.entries?.every(validDraft) ? new Map(copy.entries.map((entry) => [entry.key, entry.value])) : undefined;
    }
    const generation = files.state.generation ?? (files.stateUnreadable ? undefined : randomUUID());
    // IndexedDB gets the mark only from a profile read whole: with it, a
    // draft missing there counts as cleared.
    const merged = mergeDrafts({ browser: rows, files, primary: browser !== undefined, generation: files.someUnreadable ? undefined : generation });
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    // Nothing changes while a journal stays, or before IndexedDB's value of
    // a conflict is kept aside: it is all settled again at the next start,
    // and IndexedDB's values only it holds stay as they are meanwhile.
    if (!recovered || !await this.keepAside(merged.conflicts)) return this.held(merged.shown, merged.browserOnly);
    // A draft not written or not read is settled again at the next start:
    // the copy is read again and IndexedDB gets no mark meanwhile.
    const failed = await this.apply(merged.fileOps);
    for (const key of failed) this.synced.set(key, undefined);
    const settledWhole = failed.length === 0;
    const state: DraftState = { generation, importStamp: settledWhole && !files.someUnreadable ? stamp ?? files.state.importStamp : files.state.importStamp };
    if (rows && !files.stateUnreadable && JSON.stringify(state) !== JSON.stringify(files.state)) {
      await this.writeAtomically(path.join(this.dir, STATE_FILE), JSON.stringify(state)).catch(() => undefined);
    }
    this.browserKnown = rows !== undefined;
    const browserWrites = settledWhole ? merged.browserWrites : merged.browserWrites.filter((write) => write.key !== DRAFT_GENERATION_KEY && !failed.includes(write.key));
    return { ...this.held(merged.shown, merged.browserOnly.filter((key) => failed.includes(key))), browserWrites };
  }

  /** What IndexedDB holds for `held` is in no other copy: the profile's
   *  changes of those drafts say IndexedDB's value is not known, so the next
   *  start keeps it aside. */
  private held(drafts: ComposerDraftEntry[], held: string[]): LoadedComposerDrafts {
    for (const key of held) this.synced.set(key, undefined);
    return { drafts, browserWrites: [], browserHeld: held };
  }

  /** Writes the window's changes, each on its own; resolves with the drafts
   *  that could not be written (the window tries them again). One not
   *  written is kept aside meanwhile, so it is not only in the window. */
  write(writes: readonly ComposerDraftWrite[]): Promise<string[]> {
    return this.queue(async () => {
      try {
        await this.recover();
      } catch {
        await this.keepAside(writes.flatMap((write) => ("value" in write ? [{ key: write.key, value: write.value }] : [])));
        return writes.map((write) => write.key);
      }
      const ops = writes.map((write) => this.fileOp(write));
      const failed = await this.apply(ops);
      for (const op of ops) {
        if (failed.includes(op.key)) continue;
        if ("remove" in op || op.deleted) this.seen.delete(op.key);
        else this.seen.set(op.key, hashDraft(op.value));
      }
      return failed;
    });
  }

  /** What IndexedDB holds after a change decides what the copies agree on:
   *  the change itself when it took it, nothing known when it holds a value
   *  the profile never heard of, otherwise what they agreed before. */
  private fileOp(write: ComposerDraftWrite): DraftFileOp {
    const seen = this.seen.get(write.key);
    return { ...this.fileChange(write), ...(write.unseen || seen === undefined ? {} : { seen }) };
  }

  private fileChange(write: ComposerDraftWrite): DraftFileOp {
    const removed = "remove" in write;
    if (write.browser === "committed") return removed ? { key: write.key, remove: true } : { key: write.key, value: write.value, synced: hashDraft(write.value) };
    const synced = write.browser === "unknown" || this.unreadableFiles.has(path.basename(this.file(write.key))) ? undefined
      : this.synced.has(write.key) ? this.synced.get(write.key) : this.browserKnown ? null : undefined;
    if (!removed) return { key: write.key, value: write.value, synced };
    return synced === null ? { key: write.key, remove: true } : { key: write.key, deleted: true, synced };
  }

  /** Resolves once every change asked for so far is on disk (or failed). */
  idle(): Promise<void> {
    return this.chain;
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work);
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  private file(key: string): string {
    return path.join(this.dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  }

  /** Applies every change it can, one failing draft not stopping the others,
   *  and returns the drafts it could not write: their values are kept aside.
   *  Several changes go through the journal: written whole first, so a stop
   *  halfway is finished at the next start (recover). It is gone before the
   *  next change: one left by a failed removal, or holding a value that could
   *  not be written or kept aside, is finished (or kept aside) first. */
  private async apply(ops: readonly DraftFileOp[]): Promise<string[]> {
    if (ops.length === 0) return [];
    const journal = path.join(this.dir, JOURNAL_FILE);
    // A journal too large to write, or even to build, leaves each change on its own.
    const journaled = ops.length > 1 && await Promise.resolve().then(() => this.writeAtomically(journal, JSON.stringify(ops.map(opJson)))).then(() => true, () => false);
    const failed = await this.applyEach(ops);
    const unwritten = ops.flatMap((op) => (failed.includes(op.key) && !("remove" in op) && !op.deleted ? [{ key: op.key, value: op.value }] : []));
    const kept = await this.keepAside(unwritten);
    if (journaled && kept) await this.remove(journal).catch(() => { this.recovered = false; });
    else if (journaled) this.recovered = false;
    return failed;
  }

  private async applyEach(ops: readonly DraftFileOp[]): Promise<string[]> {
    const failed: string[] = [];
    for (const op of ops) await this.applyOne(op).catch(() => { failed.push(op.key); });
    return failed;
  }

  /** Changes one draft's file; nothing it holds is replaced unseen. A value
   *  the window did not show (`seen`) is kept aside first, and a file that
   *  cannot be read is moved aside: what IndexedDB holds for it is then not
   *  known, unless IndexedDB took this very change. */
  private async applyOne(op: DraftFileOp): Promise<void> {
    const file = this.file(op.key);
    const current = await this.readCurrent(file, op.key);
    const value = "remove" in op || op.deleted ? undefined : op.value;
    let record = op;
    if (current === UNREADABLE) {
      await this.moveAside(file);
      if (!("remove" in op) && (value === undefined || op.synced !== hashDraft(value))) record = { ...op, synced: undefined };
    } else if (current && !current.deleted) {
      const hash = hashDraft(current.value);
      if (hash !== op.seen && (value === undefined || hash !== hashDraft(value)) && !await this.keepAside([{ key: op.key, value: current.value }])) {
        throw new Error("The draft's saved value could not be kept aside.");
      }
    }
    this.unreadableFiles.delete(path.basename(file));
    if ("remove" in record) {
      await this.remove(file);
      this.synced.set(op.key, null);
    } else {
      await this.writeAtomically(file, recordJson(record));
      this.synced.set(op.key, record.synced);
    }
  }

  /** The draft's file as it is now: null when there is none. */
  private async readCurrent(file: string, key: string): Promise<DraftRecord | null | typeof UNREADABLE> {
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : UNREADABLE));
    if (text === null || text === UNREADABLE) return text;
    const record = parseRecord(text);
    return record?.key === key ? record : UNREADABLE;
  }

  /** Whether every value was kept aside; each value of a draft once a run. */
  private async keepAside(values: readonly ComposerDraftEntry[]): Promise<boolean> {
    try {
      for (const { key, value } of values) {
        const hash = hashDraft(value);
        const kept = this.keptAside.get(key) ?? new Set<string>();
        if (kept.has(hash)) continue;
        const name = asideName(`${createHash("sha256").update(key).digest("hex")}.json`);
        const text = JSON.stringify({ key, value: draftToJson(value) });
        await this.writeAtomically(path.join(this.dir, CONFLICTS_DIR, name), text).catch(() => this.writeAtomically(path.join(this.dir, `${name}${ASIDE_SUFFIX}`), text));
        this.keptAside.set(key, kept.add(hash));
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Before the first read or write of a run, and after a journal could not
   *  be removed: removes half-written files and finishes the journal. One
   *  that is garbled or cannot be finished whole goes to `conflicts` instead,
   *  so it never overwrites a later change. Throws while a journal stays, and
   *  when the folder or the journal cannot be read (tried again next time). */
  private async recover(): Promise<void> {
    if (this.recovered) return;
    const names = await readdir(this.dir).catch(missingAsEmpty);
    const kept = await readdir(path.join(this.dir, CONFLICTS_DIR)).catch(() => [] as string[]);
    const halfWritten = [...names.map((name) => path.join(this.dir, name)), ...kept.map((name) => path.join(this.dir, CONFLICTS_DIR, name))];
    for (const file of halfWritten.filter((each) => each.endsWith(".tmp"))) await this.remove(file).catch(() => undefined);
    if (names.includes(JOURNAL_FILE)) {
      const journal = path.join(this.dir, JOURNAL_FILE);
      const ops = await readFile(journal, "utf8").then(journalOps);
      const finished = ops !== undefined && (await this.applyEach(ops)).length === 0;
      // One that cannot be removed goes aside too, or every change after would finish it again.
      if (finished) await this.remove(journal).catch(() => this.moveAside(journal));
      else await this.moveAside(journal);
    }
    this.recovered = true;
  }

  /** Into `conflicts`, or next to the drafts when that cannot be made. */
  private async moveAside(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const name = asideName(path.basename(file));
    await mkdir(path.join(this.dir, CONFLICTS_DIR), { recursive: true })
      .then(() => rename(file, path.join(this.dir, CONFLICTS_DIR, name)))
      .catch(() => rename(file, path.join(this.dir, `${name}${ASIDE_SUFFIX}`)));
  }

  /** Throws when the folder cannot be listed: that is not an empty one. */
  private async readFiles(): Promise<FilesRead> {
    const names = (await readdir(this.dir).catch(missingAsEmpty))
      .filter((name) => name.endsWith(".json") && name !== STATE_FILE && name !== JOURNAL_FILE);
    const records = new Map<string, DraftRecord>();
    const unreadable = new Set<string>();
    for (let start = 0; start < names.length; start += READS_AT_ONCE) {
      await Promise.all(names.slice(start, start + READS_AT_ONCE).map(async (name) => {
        const record = await readFile(path.join(this.dir, name), "utf8").then(parseRecord, (error: NodeJS.ErrnoException) => (
          error.code === "ENOENT" ? null : undefined
        ));
        if (record === null) return;
        if (!record || path.basename(this.file(record.key)) !== name) unreadable.add(name);
        else records.set(record.key, record);
      }));
    }
    for (const record of records.values()) this.synced.set(record.key, record.synced);
    for (const name of unreadable) this.unreadableFiles.add(name);
    const rawState = await readFile(path.join(this.dir, STATE_FILE), "utf8").catch((error: NodeJS.ErrnoException) => (
      error.code === "ENOENT" ? "{}" : undefined
    ));
    const state = rawState === undefined ? undefined : parseState(rawState);
    return {
      records,
      unreadable: (key) => unreadable.has(path.basename(this.file(key))),
      someUnreadable: unreadable.size > 0,
      generation: state?.generation,
      state: state ?? {},
      stateUnreadable: state === undefined
    };
  }

  /** Every change checks first that the profile folder is still the one this
   *  run began with: a folder deleted or replaced meanwhile is not touched. */
  private async remove(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    await rm(file, { force: true });
  }

  private async writeAtomically(file: string, text: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, text, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

function shownFromFiles(files: DraftFilesSnapshot): ComposerDraftEntry[] {
  return [...files.records.values()].filter((record) => !record.deleted).map((record) => ({ key: record.key, value: record.value }));
}

function opJson(op: DraftFileOp): unknown {
  const body = "remove" in op ? { key: op.key, remove: true } : JSON.parse(recordJson(op)) as object;
  return op.seen === undefined ? body : { ...body, seen: op.seen };
}

function parseRecord(text: string): DraftRecord | undefined {
  try {
    const raw = JSON.parse(text) as { key?: unknown; value?: unknown; deleted?: unknown; synced?: unknown };
    if (typeof raw.key !== "string") return undefined;
    if (raw.synced !== undefined && raw.synced !== null && typeof raw.synced !== "string") return undefined;
    const synced = raw.synced as string | null | undefined;
    if (raw.deleted === true) return { key: raw.key, deleted: true, ...(synced === undefined ? {} : { synced }) };
    if (!("value" in raw)) return undefined;
    const value = draftFromJson(raw.value);
    if (!validDraft({ key: raw.key, value })) return undefined;
    return { key: raw.key, value, ...(synced === undefined ? {} : { synced }) };
  } catch {
    return undefined;
  }
}

function journalOps(text: string): DraftFileOp[] | undefined {
  try {
    const raw = JSON.parse(text) as unknown;
    if (!Array.isArray(raw)) return undefined;
    const ops = raw.map((item: unknown) => {
      const op = item as { key?: unknown; remove?: unknown; seen?: unknown } | null;
      if (op?.seen !== undefined && typeof op.seen !== "string") return undefined;
      const seen = typeof op?.seen === "string" ? { seen: op.seen } : {};
      if (op && typeof op.key === "string" && op.remove === true) return { key: op.key, remove: true as const, ...seen };
      const record = parseRecord(JSON.stringify(item));
      return record && { ...record, ...seen };
    });

    return ops.every((op) => op !== undefined) ? ops as DraftFileOp[] : undefined;
  } catch {
    return undefined;
  }
}

/** Unique even for two values of one draft kept aside in the same millisecond. */
function asideName(name: string): string {
  return `${Date.now()}-${randomBytes(4).toString("hex")}-${name}`;
}

/** Only a missing folder lists as empty; any other error is not an empty one. */
function missingAsEmpty(error: NodeJS.ErrnoException): string[] {
  if (error.code === "ENOENT") return [];
  throw error;
}

function parseState(text: string): DraftState | undefined {
  try {
    const raw = JSON.parse(text) as { generation?: unknown; importStamp?: unknown };
    if (raw === null || typeof raw !== "object") return undefined;
    return {
      ...(typeof raw.generation === "string" ? { generation: raw.generation } : {}),
      ...(typeof raw.importStamp === "string" ? { importStamp: raw.importStamp } : {})
    };
  } catch {
    return undefined;
  }
}

/** The writes the window sent, or an error for anything that is not one;
 *  nothing is changed for a list with one bad write. */
export function parseComposerDraftWrites(raw: unknown): ComposerDraftWrite[] {
  if (!Array.isArray(raw)) throw new Error("Invalid composer drafts.");
  return raw.map((item: unknown) => {
    const write = item as Partial<ComposerDraftEntry & { remove: unknown; browser: unknown; unseen: unknown }> | null;
    if (!write || typeof write.key !== "string" || !write.key || write.key.length > KEY_MAX_LENGTH || write.key === DRAFT_GENERATION_KEY) {
      throw new Error("Invalid composer draft key.");
    }
    if (write.browser !== undefined && write.browser !== "committed" && write.browser !== "unknown") throw new Error("Invalid composer draft state.");
    if (write.unseen !== undefined && write.unseen !== true) throw new Error("Invalid composer draft state.");
    const browser: { browser?: DraftBrowserState; unseen?: true } = {
      ...(write.browser === undefined ? {} : { browser: write.browser }),
      ...(write.unseen ? { unseen: true as const } : {})
    };
    if (write.remove === true) return { key: write.key, remove: true, ...browser };
    if (!("value" in write) || write.value === undefined) throw new Error("A composer draft has no value.");
    if (write.key.startsWith("text|") && typeof write.value !== "string") throw new Error("A composer draft's text is not text.");
    return { key: write.key, value: write.value, ...browser };
  });
}

/** What an Electron 31 window read from its IndexedDB, or undefined; one
 *  with a row that is not a draft counts as not read. */
export function parseBrowserDraftSnapshot(raw: unknown): BrowserDraftSnapshot | undefined {
  if (raw === undefined) return undefined;
  const snapshot = raw as { entries?: unknown } | null;
  const entries = Array.isArray(snapshot?.entries) ? snapshot.entries as unknown[] : undefined;
  return entries?.every(validDraft) ? { entries: entries.map(({ key, value }) => ({ key, value })) } : { unreadable: true };
}

/** A draft as the window makes it: a key, a value, text as text; the
 *  generation mark is a string. */
function validDraft(item: unknown): item is ComposerDraftEntry {
  const entry = item as Partial<ComposerDraftEntry> | null;
  if (!entry || typeof entry.key !== "string" || !entry.key || !("value" in entry) || entry.value === undefined) return false;
  return entry.key === DRAFT_GENERATION_KEY || entry.key.startsWith("text|") ? typeof entry.value === "string" : true;
}
