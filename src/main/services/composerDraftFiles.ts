import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import type { ComposerDraftEntry } from "../../shared/types";
import { draftComposer, draftFromJson, DRAFT_GENERATION_KEY } from "../../shared/composerDraftCodec";
import { hashDraft, recordJson, type DraftFileOp, type DraftFilesSnapshot, type DraftRecord, type DraftSide } from "./composerDraftMerge";

/** The profile files of composer drafts (composerDrafts.ts): what they hold and how they are named. */

/** The one journal of builds before 1.11.24-beta.3: finished first, as before. */
export const LEGACY_JOURNAL = "journal.json";
export const JOURNAL_PREFIX = "journal-";

export interface DraftState {
  generation?: string;
  importStamp?: string;
}

export interface FilesRead extends DraftFilesSnapshot {
  someUnreadable: boolean;
  state: DraftState;
  stateUnreadable: boolean;
}

/** What a draft's file held when this run last read or wrote it: the hash of
 *  its value (null for an emptied draft) and the file's identity then. */
export interface FileVersion {
  hash: string | null;
  size: number;
  mtimeMs: number;
  ino: number;
}

/** A journal's change, with what its draft held when it was written: the
 *  hash, null for none, absent when not known (journals of older builds). */
export type JournalOp = DraftFileOp & { base?: string | null };

export function keyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function byComposer<T extends { key: string }>(items: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(draftComposer(item.key), [...groups.get(draftComposer(item.key)) ?? [], item]);
  return [...groups.values()];
}

export function sideId(composer: string, source: DraftSide["source"]): string {
  return `${source}\u0000${composer}`;
}

export function shownFromFiles(files: DraftFilesSnapshot): ComposerDraftEntry[] {
  return [...files.records.values()].filter((record) => !record.deleted).map((record) => ({ key: record.key, value: record.value }));
}

export function opJson(op: DraftFileOp, base: string | null | undefined): unknown {
  const body = "remove" in op ? { key: op.key, remove: true } : JSON.parse(recordJson(op, op.hash)) as object;
  return { ...body, ...(op.seen === undefined ? {} : { seen: op.seen }), ...(base === undefined ? {} : { base }), ...(op.unseen ? { unseen: true } : {}) };
}

/** The hash a change leaves its draft's file holding: null for none. */
export function targetHash(op: DraftFileOp): string | null {
  return "remove" in op || op.deleted ? null : op.hash ?? hashDraft(op.value);
}

export function isJournal(name: string): boolean {
  return name === LEGACY_JOURNAL || (name.startsWith(JOURNAL_PREFIX) && name.endsWith(".json"));
}

/** Oldest first: the one journal of older builds, then by the time in the name. */
export function byAge(a: string, b: string): number {
  const age = (file: string): string => (path.basename(file) === LEGACY_JOURNAL ? "" : path.basename(file));
  return age(a).localeCompare(age(b));
}

/** Takes the rows `taken` names out of IndexedDB's rows. */
export function takeRows(rows: Map<string, unknown> | undefined, taken: (key: string) => boolean): ComposerDraftEntry[] {
  const took: ComposerDraftEntry[] = [];
  for (const [key, value] of rows ?? []) {
    if (!taken(key)) continue;
    took.push({ key, value });
    rows?.delete(key);
  }

  return took;
}

export function parseRecord(text: string): DraftRecord | undefined {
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

export function journalOps(text: string): JournalOp[] | undefined {
  try {
    const raw = JSON.parse(text) as unknown;
    if (!Array.isArray(raw)) return undefined;
    const ops = raw.map((item: unknown) => {
      const op = item as { key?: unknown; remove?: unknown; seen?: unknown; base?: unknown; unseen?: unknown } | null;
      if (op?.seen !== undefined && typeof op.seen !== "string") return undefined;
      if (op?.base !== undefined && op.base !== null && typeof op.base !== "string") return undefined;
      const known = {
        ...(typeof op?.seen === "string" ? { seen: op.seen } : {}),
        ...(op?.base === undefined ? {} : { base: op.base as string | null }),
        ...(op?.unseen === true ? { unseen: true as const } : {})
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
export function asideName(name: string): string {
  return `${Date.now()}-${randomBytes(4).toString("hex")}-${name}`;
}

/** Only a missing folder lists as empty; any other error is not an empty one. */
export function missingAsEmpty(error: NodeJS.ErrnoException): string[] {
  if (error.code === "ENOENT") return [];
  throw error;
}

export function parseState(text: string): DraftState | undefined {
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

/** A draft as the window makes it: a key, a value, text as text; the
 *  generation mark is a string. */
export function validDraft(item: unknown): item is ComposerDraftEntry {
  const entry = item as Partial<ComposerDraftEntry> | null;
  if (!entry || typeof entry.key !== "string" || !entry.key || !("value" in entry) || entry.value === undefined) return false;
  return entry.key === DRAFT_GENERATION_KEY || entry.key.startsWith("text|") ? typeof entry.value === "string" : true;
}

/** The page's own composers (changed before their drafts came) whose
 *  IndexedDB version differs from the one their files hold: kept aside
 *  whole, the files' version being the one shown. */
export function ownSides(rows: readonly ComposerDraftEntry[], records: ReadonlyMap<string, DraftRecord>): DraftSide[] {
  const sides: DraftSide[] = [];
  for (const group of byComposer(rows)) {
    const composer = draftComposer(group[0].key);
    const parts = group.map(({ key, value }) => ({ key, value, hash: hashDraft(value) }));
    const saved = [...records.values()].filter((record) => !record.deleted && draftComposer(record.key) === composer);
    const same = saved.length === parts.length && parts.every((part) => records.get(part.key)?.hash === part.hash);
    if (!same) sides.push({ composer, source: "indexeddb", parts });
  }

  return sides;
}

/** The changes that make IndexedDB hold the files' version of the page's
 *  own composers; `held` composers' rows are left as they are. */
export function ownBrowserWrites(rows: readonly ComposerDraftEntry[], saved: readonly DraftRecord[], held: ReadonlySet<string>): ComposerDraftEntry[] {
  const rowHashes = new Map(rows.map(({ key, value }) => [key, hashDraft(value)]));
  return saved
    .filter((record) => !held.has(draftComposer(record.key)) && rowHashes.get(record.key) !== record.hash)
    .map(({ key, value }) => ({ key, value }));
}
