import { createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite, DraftBrowserState, LoadedComposerDrafts } from "../../shared/types";
import { asideDraftOf, browserOnlyDraftKey, DRAFT_GENERATION_KEY, draftComposer, draftFromJson, draftToJson } from "../../shared/composerDraftCodec";
import { refuseWhenDataGone } from "./databaseFileGuard";
import { hashDraft, mergeDrafts, recordJson, type DraftFileOp, type DraftFilesSnapshot, type DraftRecord, type DraftSide } from "./composerDraftMerge";

const STATE_FILE = "state.json";
/** The one journal of builds before 1.11.24-beta.3: finished first, as before. */
const LEGACY_JOURNAL = "journal.json";
const JOURNAL_PREFIX = "journal-";
const CONFLICTS_DIR = "conflicts";
/** Where values are kept aside when `conflicts` cannot be written: next to
 *  the drafts' folder, not in it, so a folder that refuses every write still
 *  has somewhere to put them. */
const ASIDE_DIR = "composer-drafts-aside";
const KEY_MAX_LENGTH = 100_000;
const PAGE_ID_MAX_LENGTH = 100;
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

/** What a draft's file held when this run last read or wrote it: the hash of
 *  its value (null for an emptied draft) and the file's identity then. */
interface FileVersion {
  hash: string | null;
  size: number;
  mtimeMs: number;
  ino: number;
}

/** A journal's change, with what its draft held when it was written: the
 *  hash, null for none, absent when not known (journals of older builds). */
type JournalOp = DraftFileOp & { base?: string | null };

/** A value to keep aside: from the window, or the file that holds it. */
interface AsidePart {
  key: string;
  hash: string;
  value?: unknown;
  file?: string;
}

/**
 * The composer's unsent drafts (renderer/app/composer-draft-store.ts), one
 * file per draft under userData/composer-drafts, each written whole and
 * renamed into place, a composer's parts all or none. A change of several
 * drafts is first written whole to a journal of its own, so a stop halfway
 * is finished at the next start; a change the profile refuses waits in one
 * too (the latest per draft), and the next start makes it. Journals are
 * finished oldest first, each change only while its draft still holds what
 * it replaced: one a later change overtook is kept aside instead.
 *
 * Until 1.11.24-beta.1 they lived only in the window's IndexedDB, and
 * 1.11.23 and older read nothing else. Electron 45 changes that IndexedDB's
 * format in place, and Electron 31 then deletes it. So a build on Electron
 * 31 keeps IndexedDB current as well (the window writes it first), and a
 * newer Electron never opens it: it reads a copy (`importer`) and keeps
 * only the files. The two copies are settled composer by composer at each
 * start (composerDraftMerge.ts), and the version not shown is kept aside
 * whole (`conflicts`, else `composer-drafts-aside` next to the folder). No
 * change replaces a value the window did not show without keeping it aside
 * first, and a change that cannot be written is kept aside too, so it is not
 * only in the window. A value kept aside is named by its draft and its hash
 * (kept once however often), a composer's version lists its parts, and a
 * value that is in a file is kept by a link to it, not a copy.
 */
export class ComposerDraftStore {
  private readonly dir: string;
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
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
  /** The values kept aside in this run, by name. */
  private readonly keptAside = new Set<string>();
  /** Per draft file, what it held when last read or written here. */
  private readonly versions = new Map<string, FileVersion>();
  /** The drafts that have a file. */
  private readonly fileKeys = new Set<string>();
  /** Journals left for the next start: not finished again in this run. */
  private readonly leftJournals = new Set<string>();
  /** Per draft, the journal its latest refused change waits in. */
  private readonly pending = new Map<string, string>();
  private journalSequence = 0;
  /** Per composer, the page whose `unseen` change kept its saved version aside. */
  private readonly unseenSettled = new Map<string, string>();
  /** Whether this run read the folder's drafts (fileKeys knows them). */
  private filesRead = false;

  constructor(userDataPath: string, private readonly importer?: BrowserDraftImporter) {
    this.dir = path.join(userDataPath, "composer-drafts");
  }

  /** The drafts to show. An Electron 31 window passes what its IndexedDB
   *  holds and gets the changes that make it match; otherwise IndexedDB is
   *  read through the importer, when there is one. */
  load(browser?: BrowserDraftSnapshot): Promise<LoadedComposerDrafts> {
    return this.queue(async () => {
      this.seen.clear();
      const { loaded, hashes } = await this.settle(browser);
      for (const [key, hash] of hashes) this.seen.set(key, hash);
      return loaded;
    });
  }

  private async settle(browser: BrowserDraftSnapshot | undefined): Promise<{ loaded: LoadedComposerDrafts; hashes: Map<string, string> }> {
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
        const drafts = shownFromFiles(files);
        const hashes = new Map(drafts.map(({ key }) => [key, files.records.get(key)?.hash as string]));
        return { loaded: { drafts, browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: false }, hashes };
      }
      rows = copy?.entries?.every(validDraft) ? new Map(copy.entries.map((entry) => [entry.key, entry.value])) : undefined;
    }
    const asideRows = takeAsideRows(rows);
    const generation = files.state.generation ?? (files.stateUnreadable ? undefined : randomUUID());
    // IndexedDB gets the mark only from a profile read whole: with it, a
    // draft missing there counts as cleared.
    const merged = mergeDrafts({ browser: rows, files, primary: browser !== undefined, generation: files.someUnreadable ? undefined : generation });
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const { kept, notKept } = await this.keepSides(merged.keepAside);
    const asideKept = await this.keepBrowserAside(asideRows);
    // A composer whose profile version could not be kept aside keeps its
    // files as they are: it is settled again at the next start.
    const ops = recovered ? merged.fileOps.filter((op) => !notKept.has(sideId(draftComposer(op.key), "profile"))) : [];
    const failed = [...await this.apply(ops), ...merged.fileOps.filter((op) => !ops.includes(op)).map((op) => op.key)];
    const written = new Set(ops.map((op) => op.key).filter((key) => !failed.includes(key)));
    const settledWhole = failed.length === 0 && notKept.size === 0;
    const state: DraftState = { generation, importStamp: settledWhole && !files.someUnreadable ? stamp ?? files.state.importStamp : files.state.importStamp };
    if (rows && !files.stateUnreadable && JSON.stringify(state) !== JSON.stringify(files.state)) {
      await this.writeAtomically(path.join(this.dir, STATE_FILE), JSON.stringify(state)).catch(() => undefined);
    }
    this.browserKnown = rows !== undefined;
    // IndexedDB's values in no other place: the window leaves those it does
    // not show as they are, and those it shows in composers changed before.
    const unsaved = merged.browser.filter((draft) => !draft.inFiles && !written.has(draft.key) && !kept.has(sideId(draftComposer(draft.key), "indexeddb")));
    const browserHeld = unsaved.filter((draft) => !draft.shown).map((draft) => draft.key);
    const browserUnsaved = unsaved.filter((draft) => draft.shown).map((draft) => draft.key);
    for (const key of [...failed, ...browserHeld, ...browserUnsaved]) this.synced.set(key, undefined);
    const repairs = !recovered ? [] : merged.browserWrites.filter((write) => (write.key === DRAFT_GENERATION_KEY ? settledWhole : !browserHeld.includes(write.key)));
    const browserWrites = [...repairs, ...(browser ? asideKept.map((key) => ({ key, remove: true as const })) : [])];
    return { loaded: { drafts: merged.shown, browserWrites, browserHeld, browserUnsaved, browserRead: rows !== undefined }, hashes: merged.hashes };
  }

  /** Writes the window's changes, a composer's all or none; resolves with
   *  the drafts that could not be written (the window tries them again). One
   *  not written waits in a journal meanwhile (else is kept aside), so it is
   *  not only in the window. */
  write(writes: readonly ComposerDraftWrite[]): Promise<string[]> {
    return this.queue(async () => {
      const ops = writes.map((write) => this.fileOp(write));
      try {
        await this.recover();
      } catch {
        await this.keepPending(ops, new Map());
        return writes.map((write) => write.key);
      }
      const { blocked, removals } = await this.settleUnseen(writes, ops);
      const refused = ops.filter((op) => blocked.has(draftComposer(op.key)));
      await this.keepPending(refused, await this.basesOf(refused));
      const due = [...ops.filter((op) => !blocked.has(draftComposer(op.key))), ...removals];
      const failed = await this.apply(due);
      for (const op of due) {
        if (failed.includes(op.key)) continue;
        if ("remove" in op || op.deleted) this.seen.delete(op.key);
        else this.seen.set(op.key, op.hash ?? hashDraft(op.value));
      }
      return [...failed.filter((key) => writes.some((write) => write.key === key)), ...refused.map((op) => op.key)];
    });
  }

  /** A composer changed before the window showed its saved drafts
   *  (`unseen`): the first such change of a page keeps its saved version
   *  aside whole, and removes the saved parts the change does not include,
   *  so the composer stays as the User sees it, even when she quits before
   *  the drafts come. A composer whose saved version could not be kept aside
   *  is not changed (`blocked`). */
  private async settleUnseen(writes: readonly ComposerDraftWrite[], ops: readonly DraftFileOp[]): Promise<{ blocked: Set<string>; removals: DraftFileOp[] }> {
    const blocked = new Set<string>();
    const removals: DraftFileOp[] = [];
    const incoming = new Map(ops.map((op) => [op.key, "remove" in op || op.deleted ? null : op.hash ?? null]));
    const pages = new Map(writes.flatMap((write) => (write.unseen ? [[draftComposer(write.key), write.unseen] as const] : [])));
    // Before the load, which drafts have a file is known only by reading them.
    if (pages.size > 0 && !this.filesRead) await this.readFiles().catch(() => undefined);
    for (const [composer, page] of pages) {
      if (this.unseenSettled.get(composer) === page) continue;
      const parts: AsidePart[] = [];
      const left: string[] = [];
      for (const key of [...this.fileKeys].filter((each) => draftComposer(each) === composer)) {
        const file = this.file(key);
        const version = await this.currentVersion(file, key);
        if (version !== UNREADABLE && !version?.hash) continue;
        if (!incoming.has(key)) left.push(key);
        if (version !== UNREADABLE && version?.hash) parts.push({ key, hash: version.hash, file });
      }
      if (parts.length > 0 && !await this.keepSide({ composer, source: "profile" }, parts)) {
        blocked.add(composer);
        continue;
      }
      this.unseenSettled.set(composer, page);
      removals.push(...left.map((key) => this.fileOp({ key, remove: true, unseen: page })));
    }
    return { blocked, removals };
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
    const hash = removed ? undefined : hashDraft(write.value);
    if (write.browser === "committed") return removed ? { key: write.key, remove: true } : { key: write.key, value: write.value, synced: hash, hash };
    // What the copies agreed on is not trusted while IndexedDB's state is not known.
    const synced = write.browser === "unknown" || !this.browserKnown || this.unreadableFiles.has(path.basename(this.file(write.key))) ? undefined
      : this.synced.has(write.key) ? this.synced.get(write.key) : null;
    if (!removed) return { key: write.key, value: write.value, synced, hash };
    return synced === null ? { key: write.key, remove: true } : { key: write.key, deleted: true, synced };
  }

  /** Resolves once every change asked for so far is on disk (or failed). */
  idle(): Promise<void> {
    return this.chain;
  }

  /** Whether a change asked for is not on disk yet (or failed). */
  busy(): boolean {
    return this.queued > 0;
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    this.queued += 1;
    const next = this.chain.then(work).finally(() => { this.queued -= 1; });
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  private file(key: string): string {
    return path.join(this.dir, `${keyHash(key)}.json`);
  }

  /** `conflicts`, then the folder next to the drafts' one. */
  private asideDirs(): string[] {
    return [path.join(this.dir, CONFLICTS_DIR), path.join(path.dirname(this.dir), ASIDE_DIR)];
  }

  /** Applies every change it can, one failing composer not stopping the
   *  others, and returns the drafts it could not write: they wait in a
   *  journal of their own (else their values are kept aside). Several
   *  changes go through a journal first, so a stop halfway is finished at
   *  the next start; it is gone once every change is made or waits in its
   *  own. */
  private async apply(ops: readonly DraftFileOp[]): Promise<string[]> {
    if (ops.length === 0) return [];
    const bases = await this.basesOf(ops);
    const journal = ops.length > 1 ? await this.writeJournal(ops, bases, [this.dir]) : undefined;
    const failed = await this.applyEach(ops);
    for (const op of ops) if (!failed.includes(op.key)) await this.dropPending(op.key);
    const notKept = await this.keepPending(ops.filter((op) => failed.includes(op.key)), bases);
    if (journal && notKept.length === 0) await this.remove(journal).catch(() => { this.recovered = false; });
    else if (journal) this.leftJournals.add(journal);
    return failed;
  }

  /** Each composer's changes all or none: every new file is written next to
   *  its place first, and only then renamed into it. */
  private async applyEach(ops: readonly DraftFileOp[]): Promise<string[]> {
    const composers = new Map<string, DraftFileOp[]>();
    for (const op of ops) composers.set(draftComposer(op.key), [...composers.get(draftComposer(op.key)) ?? [], op]);
    const failed: string[] = [];
    for (const group of composers.values()) {
      const temporaries: string[] = [];
      try {
        const commits: Array<() => Promise<void>> = [];
        for (const op of group) commits.push(await this.prepare(op, temporaries));
        for (const commit of commits) await commit();
      } catch {
        failed.push(...group.map((op) => op.key));
      } finally {
        for (const file of temporaries) await rm(file, { force: true }).catch(() => undefined);
      }
    }
    return failed;
  }

  /** Readies one draft's change and returns what makes it; nothing the file
   *  holds is replaced unseen. A value the window did not show (`seen`) is
   *  kept aside first, and a file that cannot be read is moved aside: what
   *  IndexedDB holds for it is then not known, unless IndexedDB took this
   *  very change. */
  private async prepare(op: DraftFileOp, temporaries: string[]): Promise<() => Promise<void>> {
    const file = this.file(op.key);
    const current = await this.currentVersion(file, op.key);
    const value = "remove" in op || op.deleted ? undefined : op.value;
    const hash = value === undefined ? undefined : op.hash ?? hashDraft(value);
    let record = op;
    if (current === UNREADABLE) {
      await this.moveAside(file);
      if (!("remove" in op) && (hash === undefined || op.synced !== hash)) record = { ...op, synced: undefined };
    } else if (current?.hash && current.hash !== op.seen && current.hash !== hash) {
      if (!await this.keepPart({ key: op.key, hash: current.hash, file })) throw new Error("The draft's saved value could not be kept aside.");
    }
    this.unreadableFiles.delete(path.basename(file));
    if ("remove" in record) {
      return async () => {
        await this.remove(file);
        this.versions.delete(file);
        this.fileKeys.delete(op.key);
        this.synced.set(op.key, null);
      };
    }
    const temporary = await this.writeTemporary(file, recordJson(record, hash));
    temporaries.push(temporary);
    return async () => {
      await rename(temporary, file);
      temporaries.splice(temporaries.indexOf(temporary), 1);
      await this.noteVersion(file, hash ?? null);
      this.fileKeys.add(op.key);
      this.synced.set(op.key, record.synced);
    };
  }

  /** What each draft's file holds before the changes (JournalOp.base). */
  private async basesOf(ops: readonly DraftFileOp[]): Promise<Map<string, string | null | undefined>> {
    const bases = new Map<string, string | null | undefined>();
    for (const op of ops) {
      const current = await this.currentVersion(this.file(op.key), op.key);
      bases.set(op.key, current === UNREADABLE ? undefined : current?.hash ?? null);
    }
    return bases;
  }

  /** The changes that could not be made wait in a journal of their own, one
   *  per draft (its latest refused change replaces the earlier one), made at
   *  the next start; else their values are kept aside. Returns the drafts
   *  whose value is in no place. */
  private async keepPending(ops: readonly DraftFileOp[], bases: ReadonlyMap<string, string | null | undefined>): Promise<string[]> {
    const notKept: string[] = [];
    for (const op of ops) {
      const journal = await this.writeJournal([op], bases, [this.dir, this.asideDirs()[1]]);
      if (journal) {
        await this.dropPending(op.key);
        this.pending.set(op.key, journal);
        this.leftJournals.add(journal);
      } else if ((await this.keepValues([op])).length > 0) {
        notKept.push(op.key);
      }
    }
    return notKept;
  }

  /** A draft written since its refused change: that change is overtaken. */
  private async dropPending(key: string): Promise<void> {
    const journal = this.pending.get(key);
    if (journal === undefined) return;
    this.pending.delete(key);
    await this.remove(journal).catch(() => undefined);
  }

  /** Writes a journal into the first folder that takes it; undefined when
   *  none does, or it is too large even to build. */
  private async writeJournal(ops: readonly DraftFileOp[], bases: ReadonlyMap<string, string | null | undefined>, dirs: readonly string[]): Promise<string | undefined> {
    this.journalSequence += 1;
    const name = `${JOURNAL_PREFIX}${String(Date.now()).padStart(15, "0")}-${String(this.journalSequence).padStart(6, "0")}-${randomBytes(4).toString("hex")}.json`;
    let text: string;
    try {
      text = JSON.stringify(ops.map((op) => opJson(op, bases.get(op.key))));
    } catch {
      return undefined;
    }
    for (const dir of dirs) {
      if (await this.writeAtomically(path.join(dir, name), text).then(() => true, () => false)) return path.join(dir, name);
    }
    return undefined;
  }

  /** What the draft's file holds now: null when there is none. Read again
   *  only when it changed since this run last read or wrote it. */
  private async currentVersion(file: string, key: string): Promise<FileVersion | null | typeof UNREADABLE> {
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : UNREADABLE));
    if (info === null || info === UNREADABLE) return info;
    const known = this.versions.get(file);
    if (known && known.size === info.size && known.mtimeMs === info.mtimeMs && known.ino === info.ino) return known;
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : UNREADABLE));
    if (text === null || text === UNREADABLE) return text;
    const record = parseRecord(text);
    if (record?.key !== key) return UNREADABLE;
    const version = { hash: record.deleted ? null : record.hash ?? hashDraft(record.value), size: info.size, mtimeMs: info.mtimeMs, ino: info.ino };
    this.versions.set(file, version);
    return version;
  }

  private async noteVersion(file: string, hash: string | null): Promise<void> {
    const info = await stat(file).catch(() => undefined);
    if (info) this.versions.set(file, { hash, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino });
    else this.versions.delete(file);
  }

  /** The composers' versions kept aside, and those that could not be (sideId). */
  private async keepSides(sides: readonly DraftSide[]): Promise<{ kept: Set<string>; notKept: Set<string> }> {
    const kept = new Set<string>();
    const notKept = new Set<string>();
    for (const side of sides) {
      const parts = side.parts.map((part) => ({ ...part, ...(side.source === "profile" ? { file: this.file(part.key) } : {}) }));
      (await this.keepSide(side, parts) ? kept : notKept).add(sideId(side.composer, side.source));
    }
    return { kept, notKept };
  }

  /** Keeps every part of a composer's version, then what it is made of. */
  private async keepSide(side: Pick<DraftSide, "composer" | "source">, parts: readonly AsidePart[]): Promise<boolean> {
    let kept = true;
    for (const part of parts) kept = await this.keepPart(part) && kept;
    if (!kept || parts.length === 0) return kept;
    const list = parts.map(({ key, hash }) => ({ key, hash })).sort((a, b) => a.key.localeCompare(b.key));
    const name = `composer-${keyHash(side.composer)}-${createHash("sha256").update(JSON.stringify([side.source, list])).digest("hex")}.json`;
    return this.keepText(name, JSON.stringify({ composer: side.composer, source: side.source, parts: list }));
  }

  /** The keys of the values that could not be kept aside; each is tried. */
  private async keepValues(values: readonly ComposerDraftWrite[] | readonly DraftFileOp[]): Promise<string[]> {
    const notKept: string[] = [];
    for (const each of values) {
      if ("remove" in each || !("value" in each) || each.value === undefined) continue;
      const hash = ("hash" in each && typeof each.hash === "string" ? each.hash : undefined) ?? hashDraft(each.value);
      if (!await this.keepPart({ key: each.key, hash, value: each.value })) notKept.push(each.key);
    }
    return notKept;
  }

  /** Keeps one value aside, once: linked to the file that holds it, or
   *  written; in `conflicts`, else next to the drafts' folder. */
  private async keepPart(part: AsidePart): Promise<boolean> {
    const name = `${keyHash(part.key)}-${part.hash}.json`;
    if (this.keptAside.has(name)) return true;
    let kept = await this.keptBefore(name);
    for (const dir of this.asideDirs()) {
      if (kept || !part.file) break;
      kept = await this.linkInto(part.file, dir, name);
    }
    if (!kept) {
      const value = part.value !== undefined ? part.value : part.file ? await this.valueOf(part.file, part.key) : undefined;
      kept = value !== undefined && await this.keepText(name, JSON.stringify({ key: part.key, value: draftToJson(value) }));
    }
    if (kept) this.keptAside.add(name);
    return kept;
  }

  /** A value kept aside by an earlier run: its name says the draft and the value. */
  private async keptBefore(name: string): Promise<boolean> {
    for (const dir of this.asideDirs()) {
      if (await stat(path.join(dir, name)).then((info) => info.isFile(), () => false)) return true;
    }
    return false;
  }

  /** The values an Electron 31 window moved to rows of their own
   *  (draftAsideKey), kept aside here; returns the rows kept. */
  private async keepBrowserAside(rows: readonly ComposerDraftEntry[]): Promise<string[]> {
    const kept: string[] = [];
    for (const { key, value } of rows) {
      const draft = asideDraftOf(key);
      if (draft !== undefined && await this.keepPart({ key: draft, hash: hashDraft(value), value })) kept.push(key);
    }
    return kept;
  }

  private async keepText(name: string, text: string): Promise<boolean> {
    for (const dir of this.asideDirs()) {
      if (await this.writeAtomically(path.join(dir, name), text).then(() => true, () => false)) return true;
    }
    return false;
  }

  /** Whether `dir` holds `name` linked to `file`; one there already holds
   *  that value (names say the draft and the value's hash). */
  private async linkInto(file: string, dir: string, name: string): Promise<boolean> {
    try {
      await refuseWhenDataGone(this.dir, { folderOnly: true });
      await mkdir(dir, { recursive: true });
    } catch {
      return false;
    }
    return link(file, path.join(dir, name)).then(() => true, (error: NodeJS.ErrnoException) => error.code === "EEXIST");
  }

  private async valueOf(file: string, key: string): Promise<unknown> {
    const record = await readFile(file, "utf8").then(parseRecord, () => undefined);
    return record?.key === key && !record.deleted ? record.value : undefined;
  }

  /** Before the first read or write of a run, and after a journal could not
   *  be removed: removes half-written files and finishes the journals, oldest
   *  first. A change is made while its draft holds what the change replaced
   *  (or what an older journal just wrote there); one a later change overtook
   *  is kept aside instead. A journal that cannot be finished stays for the
   *  next start, one that cannot be read is tried again before the next
   *  change; neither stops a change. Throws only when the folder cannot be
   *  listed (tried again next time). */
  private async recover(): Promise<void> {
    if (this.recovered) return;
    const names = await readdir(this.dir).catch(missingAsEmpty);
    const listed = names.map((name) => path.join(this.dir, name));
    for (const dir of this.asideDirs()) listed.push(...(await readdir(dir).catch(() => [] as string[])).map((name) => path.join(dir, name)));
    for (const file of listed.filter((each) => each.endsWith(".tmp"))) await this.remove(file).catch(() => undefined);
    const journalDirs = new Set([this.dir, this.asideDirs()[1]]);
    const journals = listed.filter((file) => isJournal(path.basename(file)) && journalDirs.has(path.dirname(file)) && !this.leftJournals.has(file));
    const written = new Map<string, Set<string | null>>();
    let unread = false;
    for (const journal of journals.sort(byAge)) unread = !await this.finishJournal(journal, written) || unread;
    this.recovered = !unread;
  }

  /** False when the journal could not be read. */
  private async finishJournal(journal: string, written: Map<string, Set<string | null>>): Promise<boolean> {
    const ops = await readFile(journal, "utf8").then(journalOps, () => null);
    if (ops === null) return false;
    if (ops === undefined) {
      await this.moveAside(journal).catch(() => { this.leftJournals.add(journal); });
      return true;
    }
    const due: JournalOp[] = [];
    const overtaken: JournalOp[] = [];
    for (const op of ops) {
      const standing = await this.journalStanding(op, written);
      if (standing === "due") due.push(op);
      else if (standing === "overtaken") overtaken.push(op);
    }
    const failed = await this.applyEach(due);
    for (const op of due.filter((each) => !failed.includes(each.key))) {
      written.set(op.key, (written.get(op.key) ?? new Set()).add(targetHash(op)));
    }
    if ((await this.keepValues(overtaken)).length > 0) {
      this.leftJournals.add(journal);
      return true;
    }
    // A change still refused waits for the next start, in a journal that
    // says what its draft holds now.
    const left = due.filter((op) => failed.includes(op.key));
    const again = left.length > 0 ? await this.writeJournal(left, await this.basesOf(left), [path.dirname(journal)]) : undefined;
    if (left.length > 0 && !again) {
      this.leftJournals.add(journal);
      return true;
    }
    if (again) this.leftJournals.add(again);
    await this.remove(journal).catch(() => this.moveAside(journal)).catch(() => { this.leftJournals.add(journal); });

    return true;
  }

  /** Whether a journal's change is still to be made, made already, or
   *  overtaken by a later change of its draft. */
  private async journalStanding(op: JournalOp, written: ReadonlyMap<string, ReadonlySet<string | null>>): Promise<"due" | "done" | "overtaken"> {
    const current = await this.currentVersion(this.file(op.key), op.key);
    if (op.base === undefined || current === UNREADABLE) return "due";
    const now = current?.hash ?? null;
    if (now === targetHash(op)) return "done";
    return now === op.base || written.get(op.key)?.has(now) ? "due" : "overtaken";
  }

  /** Into `conflicts`, or next to the drafts' folder when that cannot be made. */
  private async moveAside(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const name = asideName(path.basename(file));
    const [conflicts, aside] = this.asideDirs();
    await mkdir(conflicts, { recursive: true })
      .then(() => rename(file, path.join(conflicts, name)))
      .catch(() => mkdir(aside, { recursive: true }).then(() => rename(file, path.join(aside, name))));
    this.versions.delete(file);
  }

  /** Throws when the folder cannot be listed: that is not an empty one. */
  private async readFiles(): Promise<FilesRead> {
    const names = (await readdir(this.dir).catch(missingAsEmpty))
      .filter((name) => name.endsWith(".json") && name !== STATE_FILE && !isJournal(name));
    const records = new Map<string, DraftRecord>();
    const unreadable = new Set<string>();
    for (let start = 0; start < names.length; start += READS_AT_ONCE) {
      await Promise.all(names.slice(start, start + READS_AT_ONCE).map(async (name) => {
        const file = path.join(this.dir, name);
        const info = await stat(file).catch(() => undefined);
        const record = await readFile(file, "utf8").then(parseRecord, (error: NodeJS.ErrnoException) => (
          error.code === "ENOENT" ? null : undefined
        ));
        if (record === null) return;
        if (!record || path.basename(this.file(record.key)) !== name) {
          unreadable.add(name);
          return;
        }
        const hash = record.deleted ? null : record.hash ?? hashDraft(record.value);
        records.set(record.key, hash === null ? record : { ...record, hash });
        if (info) this.versions.set(file, { hash, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino });
      }));
    }
    for (const record of records.values()) {
      this.synced.set(record.key, record.synced);
      this.fileKeys.add(record.key);
    }
    this.filesRead = true;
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
    const temporary = await this.writeTemporary(file, text);
    try {
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** Writes `text` next to `file`, to be renamed into its place. */
  private async writeTemporary(file: string, text: string): Promise<string> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, text, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }

    return temporary;
  }
}

function keyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function sideId(composer: string, source: DraftSide["source"]): string {
  return `${source}\u0000${composer}`;
}

function shownFromFiles(files: DraftFilesSnapshot): ComposerDraftEntry[] {
  return [...files.records.values()].filter((record) => !record.deleted).map((record) => ({ key: record.key, value: record.value }));
}

function opJson(op: DraftFileOp, base: string | null | undefined): unknown {
  const body = "remove" in op ? { key: op.key, remove: true } : JSON.parse(recordJson(op, op.hash)) as object;
  return { ...body, ...(op.seen === undefined ? {} : { seen: op.seen }), ...(base === undefined ? {} : { base }) };
}

/** The hash a change leaves its draft's file holding: null for none. */
function targetHash(op: DraftFileOp): string | null {
  return "remove" in op || op.deleted ? null : op.hash ?? hashDraft(op.value);
}

function isJournal(name: string): boolean {
  return name === LEGACY_JOURNAL || (name.startsWith(JOURNAL_PREFIX) && name.endsWith(".json"));
}

/** Oldest first: the one journal of older builds, then by the time in the name. */
function byAge(a: string, b: string): number {
  const age = (file: string): string => (path.basename(file) === LEGACY_JOURNAL ? "" : path.basename(file));
  return age(a).localeCompare(age(b));
}

/** Takes the values kept aside out of IndexedDB's rows. */
function takeAsideRows(rows: Map<string, unknown> | undefined): ComposerDraftEntry[] {
  const aside: ComposerDraftEntry[] = [];
  for (const [key, value] of rows ?? []) {
    if (asideDraftOf(key) === undefined) continue;
    aside.push({ key, value });
    rows?.delete(key);
  }
  return aside;
}

function parseRecord(text: string): DraftRecord | undefined {
  try {
    const raw = JSON.parse(text) as { key?: unknown; value?: unknown; deleted?: unknown; synced?: unknown; hash?: unknown };
    if (typeof raw.key !== "string") return undefined;
    if (raw.synced !== undefined && raw.synced !== null && typeof raw.synced !== "string") return undefined;
    const synced = raw.synced as string | null | undefined;
    if (raw.deleted === true) return { key: raw.key, deleted: true, ...(synced === undefined ? {} : { synced }) };
    if (!("value" in raw)) return undefined;
    const value = draftFromJson(raw.value);
    if (!validDraft({ key: raw.key, value })) return undefined;
    return { key: raw.key, value, ...(synced === undefined ? {} : { synced }), ...(typeof raw.hash === "string" ? { hash: raw.hash } : {}) };
  } catch {
    return undefined;
  }
}

function journalOps(text: string): JournalOp[] | undefined {
  try {
    const raw = JSON.parse(text) as unknown;
    if (!Array.isArray(raw)) return undefined;
    const ops = raw.map((item: unknown) => {
      const op = item as { key?: unknown; remove?: unknown; seen?: unknown; base?: unknown } | null;
      if (op?.seen !== undefined && typeof op.seen !== "string") return undefined;
      if (op?.base !== undefined && op.base !== null && typeof op.base !== "string") return undefined;
      const known = {
        ...(typeof op?.seen === "string" ? { seen: op.seen } : {}),
        ...(op?.base === undefined ? {} : { base: op.base as string | null })
      };
      if (op && typeof op.key === "string" && op.remove === true) return { key: op.key, remove: true as const, ...known };
      const record = parseRecord(JSON.stringify(item));
      return record && { ...record, ...known };
    });

    return ops.every((op) => op !== undefined) ? ops as JournalOp[] : undefined;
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
    if (!write || typeof write.key !== "string" || !write.key || write.key.length > KEY_MAX_LENGTH || browserOnlyDraftKey(write.key)) {
      throw new Error("Invalid composer draft key.");
    }
    if (write.browser !== undefined && write.browser !== "committed" && write.browser !== "unknown") throw new Error("Invalid composer draft state.");
    if (write.unseen !== undefined && (typeof write.unseen !== "string" || !write.unseen || write.unseen.length > PAGE_ID_MAX_LENGTH)) {
      throw new Error("Invalid composer draft state.");
    }
    const browser: { browser?: DraftBrowserState; unseen?: string } = {
      ...(write.browser === undefined ? {} : { browser: write.browser }),
      ...(typeof write.unseen === "string" ? { unseen: write.unseen } : {})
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
