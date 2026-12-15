import { createHash } from "node:crypto";
import type { ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { DRAFT_GENERATION_KEY, draftToJson, encodeDraft } from "../../shared/composerDraftCodec";

/**
 * One draft as the profile keeps it. `synced` is what the two copies last
 * agreed IndexedDB held for it: the hash of that value, or null for none.
 * Absent when that is not known (written while IndexedDB could not be read).
 * A `deleted` record is a draft emptied here while IndexedDB may still hold
 * it.
 */
export interface DraftRecord {
  key: string;
  value?: unknown;
  deleted?: true;
  synced?: string | null;
}

export type DraftFileOp = DraftRecord | { key: string; remove: true };

export interface DraftFilesSnapshot {
  records: Map<string, DraftRecord>;
  /** Whether the draft's file is there but could not be read. */
  unreadable: (key: string) => boolean;
  generation?: string;
}

export interface DraftMergeInput {
  /** IndexedDB's rows, or undefined when it could not be read. */
  browser: Map<string, unknown> | undefined;
  files: DraftFilesSnapshot;
  /** An Electron 31 window, whose IndexedDB is then made to match. */
  primary: boolean;
  /** The mark this profile's copy carries (DRAFT_GENERATION_KEY). */
  generation: string | undefined;
}

export interface DraftMergeResult {
  shown: ComposerDraftEntry[];
  fileOps: DraftFileOp[];
  browserWrites: ComposerDraftWrite[];
  /** IndexedDB's value of a draft also changed here while IndexedDB was not
   *  known: the profile's is shown, this one is kept aside. */
  conflicts: ComposerDraftEntry[];
}

const ABSENT = Symbol("absent");

export function hashDraft(value: unknown): string {
  return createHash("sha256").update(encodeDraft(value)).digest("hex");
}

/**
 * Settles the two copies, draft by draft. IndexedDB counts where it changed
 * since the two last agreed (1.11.23 or 1.11.24-beta.1 ran in between and
 * typed, cleared or added there); otherwise the profile's copy does (written
 * while IndexedDB refused, or by a newer Electron, which never writes
 * IndexedDB). A draft missing from IndexedDB counts as cleared there only
 * when IndexedDB carries this profile's mark: a copy made anew (Chromium
 * deletes one it cannot read) clears nothing. A draft whose file cannot be
 * read is shown from IndexedDB and left as it is.
 */
export function mergeDrafts({ browser, files, primary, generation }: DraftMergeInput): DraftMergeResult {
  const result: DraftMergeResult = { shown: [], fileOps: [], browserWrites: [], conflicts: [] };
  const marked = browser !== undefined && files.generation !== undefined && browser.get(DRAFT_GENERATION_KEY) === files.generation;
  const keys = new Set([...(browser?.keys() ?? []), ...files.records.keys()]);
  keys.delete(DRAFT_GENERATION_KEY);
  for (const key of keys) {
    const record = files.records.get(key);
    const fromFiles = !record || record.deleted ? ABSENT : record.value;
    const fromBrowser = browser?.has(key) ? browser.get(key) : ABSENT;
    if (files.unreadable(key) || !browser) {
      const value = files.unreadable(key) ? fromBrowser : fromFiles;
      if (value !== ABSENT) result.shown.push({ key, value });
      continue;
    }
    const browserHash = fromBrowser === ABSENT ? null : hashDraft(fromBrowser);
    let settled: unknown;
    if (!record) {
      settled = fromBrowser;
    } else if (record.synced === undefined) {
      settled = fromFiles;
      if (fromBrowser !== ABSENT && !sameValue(fromBrowser, fromFiles)) result.conflicts.push({ key, value: fromBrowser });
    } else {
      settled = browserHash !== record.synced && (marked || fromBrowser !== ABSENT) ? fromBrowser : fromFiles;
    }
    if (settled !== ABSENT) result.shown.push({ key, value: settled });
    const wanted: DraftRecord | undefined = settled === ABSENT
      ? fromBrowser === ABSENT ? undefined : { key, deleted: true, synced: browserHash }
      : { key, value: settled, synced: browserHash };
    if (!sameRecord(record, wanted)) result.fileOps.push(wanted ?? { key, remove: true });
    if (primary && !sameValue(settled, fromBrowser)) {
      result.browserWrites.push(settled === ABSENT ? { key, remove: true } : { key, value: settled });
    }
  }
  if (primary && generation !== undefined && browser?.get(DRAFT_GENERATION_KEY) !== generation) {
    result.browserWrites.push({ key: DRAFT_GENERATION_KEY, value: generation });
  }
  return result;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === ABSENT || b === ABSENT) return a === b;
  return encodeDraft(a) === encodeDraft(b);
}

export function recordJson(record: DraftRecord): string {
  return JSON.stringify({
    key: record.key,
    ...(record.deleted ? { deleted: true } : { value: draftToJson(record.value) }),
    ...(record.synced === undefined ? {} : { synced: record.synced })
  });
}

function sameRecord(a: DraftRecord | undefined, b: DraftRecord | undefined): boolean {
  return a === undefined || b === undefined ? a === b : recordJson(a) === recordJson(b);
}
