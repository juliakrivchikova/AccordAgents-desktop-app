import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite, LoadedComposerDrafts } from "../../shared/types";
import { DRAFT_GENERATION_KEY, draftFromJson, draftToJson } from "../../shared/composerDraftCodec";
import { refuseWhenDataGone } from "./databaseFileGuard";
import { hashDraft, mergeDrafts, recordJson, type DraftFileOp, type DraftFilesSnapshot, type DraftRecord } from "./composerDraftMerge";

const STATE_FILE = "state.json";
const JOURNAL_FILE = "journal.json";
const CONFLICTS_DIR = "conflicts";
const KEY_MAX_LENGTH = 100_000;
const READS_AT_ONCE = 16;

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
 * (composerDraftMerge.ts).
 */
export class ComposerDraftStore {
  private readonly dir: string;
  private chain: Promise<void> = Promise.resolve();
  private recovered = false;
  /** Per draft, what the copies last agreed IndexedDB held (DraftRecord.synced). */
  private readonly synced = new Map<string, string | null | undefined>();
  /** Whether IndexedDB's state is known for every draft without a record. */
  private browserKnown = false;

  constructor(userDataPath: string, private readonly importer?: BrowserDraftImporter) {
    this.dir = path.join(userDataPath, "composer-drafts");
  }

  /** The drafts to show. An Electron 31 window passes what its IndexedDB
   *  holds and gets the changes that make it match; otherwise IndexedDB is
   *  read through the importer, when there is one. */
  load(browser?: BrowserDraftSnapshot): Promise<LoadedComposerDrafts> {
    return this.queue(async () => {
      const files = await this.readFiles();
      let rows: Map<string, unknown> | undefined;
      let stamp: string | undefined;
      if (browser) {
        rows = "entries" in browser ? new Map(browser.entries.map((entry) => [entry.key, entry.value])) : undefined;
      } else if (this.importer) {
        const copy = await this.importer(files.state.importStamp).catch(() => undefined);
        stamp = copy?.stamp;
        if (copy && !copy.entries) {
          this.browserKnown = !files.stateUnreadable;
          return { drafts: shownFromFiles(files), browserWrites: [] };
        }
        rows = copy?.entries && new Map(copy.entries.map((entry) => [entry.key, entry.value]));
      }
      const generation = files.state.generation ?? (files.stateUnreadable ? undefined : randomUUID());
      const merged = mergeDrafts({ browser: rows, files, primary: browser !== undefined, generation });
      try {
        await this.apply(merged.fileOps);
        for (const conflict of merged.conflicts) await this.keepAside(conflict);
        const state: DraftState = { generation, importStamp: stamp ?? files.state.importStamp };
        if (rows && !files.stateUnreadable && JSON.stringify(state) !== JSON.stringify(files.state)) {
          await this.writeAtomically(path.join(this.dir, STATE_FILE), JSON.stringify(state));
        }
        this.browserKnown = rows !== undefined;
      } catch {
        // Settled again at the next start; the journal finishes what was begun.
      }
      return { drafts: merged.shown, browserWrites: merged.browserWrites };
    });
  }

  /** Writes the window's changes. `browserCommitted`: IndexedDB took them
   *  first (an Electron 31 window), so the copies agree on them. */
  write(writes: readonly ComposerDraftWrite[], browserCommitted: boolean): Promise<void> {
    return this.queue(async () => {
      await this.recover();
      const ops = writes.map((write): DraftFileOp => {
        if (browserCommitted) return "remove" in write ? write : { key: write.key, value: write.value, synced: hashDraft(write.value) };
        const synced = this.synced.has(write.key) ? this.synced.get(write.key) : this.browserKnown ? null : undefined;
        if (!("remove" in write)) return { key: write.key, value: write.value, synced };
        return synced === null ? write : { key: write.key, deleted: true, synced };
      });
      await this.apply(ops);
    });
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

  /** Several changes go through the journal: written whole first, so a stop
   *  halfway is finished at the next start (recover). */
  private async apply(ops: readonly DraftFileOp[]): Promise<void> {
    if (ops.length === 0) return;
    const journal = path.join(this.dir, JOURNAL_FILE);
    if (ops.length > 1) await this.writeAtomically(journal, JSON.stringify(ops.map(opJson)));
    for (const op of ops) await this.applyOne(op);
    if (ops.length > 1) await this.remove(journal);
  }

  private async applyOne(op: DraftFileOp): Promise<void> {
    if ("remove" in op) {
      await this.remove(this.file(op.key));
      this.synced.set(op.key, null);
    } else {
      await this.writeAtomically(this.file(op.key), recordJson(op));
      this.synced.set(op.key, op.synced);
    }
  }

  private async keepAside(conflict: ComposerDraftEntry): Promise<void> {
    const name = `${Date.now()}-${createHash("sha256").update(conflict.key).digest("hex")}.json`;
    await this.writeAtomically(path.join(this.dir, CONFLICTS_DIR, name), JSON.stringify({ key: conflict.key, value: draftToJson(conflict.value) }));
  }

  /** Once per run, before the first read or write: finishes a journal a stop
   *  left (one that cannot be read is kept), and removes half-written files. */
  private async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    const names = await readdir(this.dir).catch(() => [] as string[]);
    for (const name of names.filter((each) => each.endsWith(".tmp"))) await this.remove(path.join(this.dir, name)).catch(() => undefined);
    if (!names.includes(JOURNAL_FILE)) return;
    const ops = await readFile(path.join(this.dir, JOURNAL_FILE), "utf8").then(parseJournal).catch(() => undefined);
    if (!ops) return;
    for (const op of ops) await this.applyOne(op);
    await this.remove(path.join(this.dir, JOURNAL_FILE));
  }

  private async readFiles(): Promise<FilesRead> {
    await this.recover();
    const names = (await readdir(this.dir).catch(() => [] as string[]))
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
    const rawState = await readFile(path.join(this.dir, STATE_FILE), "utf8").catch((error: NodeJS.ErrnoException) => (
      error.code === "ENOENT" ? "{}" : undefined
    ));
    const state = rawState === undefined ? undefined : parseState(rawState);
    return {
      records,
      unreadable: (key) => unreadable.has(path.basename(this.file(key))),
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
  return "remove" in op ? op : JSON.parse(recordJson(op));
}

function parseRecord(text: string): DraftRecord | undefined {
  try {
    const raw = JSON.parse(text) as { key?: unknown; value?: unknown; deleted?: unknown; synced?: unknown };
    if (typeof raw.key !== "string") return undefined;
    if (raw.synced !== undefined && raw.synced !== null && typeof raw.synced !== "string") return undefined;
    const synced = raw.synced as string | null | undefined;
    if (raw.deleted === true) return { key: raw.key, deleted: true, ...(synced === undefined ? {} : { synced }) };
    if (!("value" in raw)) return undefined;
    return { key: raw.key, value: draftFromJson(raw.value), ...(synced === undefined ? {} : { synced }) };
  } catch {
    return undefined;
  }
}

function parseJournal(text: string): DraftFileOp[] {
  const raw = JSON.parse(text) as unknown;
  if (!Array.isArray(raw)) throw new Error("Invalid drafts journal.");
  return raw.map((item: unknown) => {
    const op = item as { key?: unknown; remove?: unknown } | null;
    if (op && typeof op.key === "string" && op.remove === true) return { key: op.key, remove: true };
    const record = parseRecord(JSON.stringify(item));
    if (!record) throw new Error("Invalid drafts journal.");
    return record;
  });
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
    const write = item as Partial<ComposerDraftEntry & { remove: unknown }> | null;
    if (!write || typeof write.key !== "string" || !write.key || write.key.length > KEY_MAX_LENGTH || write.key === DRAFT_GENERATION_KEY) {
      throw new Error("Invalid composer draft key.");
    }
    if (write.remove === true) return { key: write.key, remove: true };
    if (!("value" in write) || write.value === undefined) throw new Error("A composer draft has no value.");
    if (write.key.startsWith("text|") && typeof write.value !== "string") throw new Error("A composer draft's text is not text.");
    return { key: write.key, value: write.value };
  });
}

/** What an Electron 31 window read from its IndexedDB, or undefined. */
export function parseBrowserDraftSnapshot(raw: unknown): BrowserDraftSnapshot | undefined {
  if (raw === undefined) return undefined;
  const snapshot = raw as { unreadable?: unknown; entries?: unknown } | null;
  if (snapshot?.unreadable === true) return { unreadable: true };
  if (!snapshot || !Array.isArray(snapshot.entries)) throw new Error("Invalid IndexedDB drafts.");
  return {
    entries: snapshot.entries.map((item: unknown) => {
      const entry = item as Partial<ComposerDraftEntry> | null;
      if (!entry || typeof entry.key !== "string" || !("value" in entry)) throw new Error("Invalid IndexedDB drafts.");
      return { key: entry.key, value: entry.value };
    })
  };
}
