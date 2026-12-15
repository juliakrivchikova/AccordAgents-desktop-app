import { createHash } from "node:crypto";
import type { ComposerDraftEntry, ComposerDraftWrite } from "../../shared/types";
import { DRAFT_GENERATION_KEY, draftComposer, draftToJson, encodeDraft } from "../../shared/composerDraftCodec";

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

/** A change of one draft's file. `seen`: the hash of the value the window
 *  showed for it, which it replaces knowingly; any other value the file holds
 *  is kept aside first (composerDrafts.ts). */
export type DraftFileOp = (DraftRecord | { key: string; remove: true }) & { seen?: string };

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
  /** The value of a draft changed in both copies since they agreed, that is
   *  not shown: kept aside (the profile's when IndexedDB's is shown, and
   *  IndexedDB's when what it held was not known), with the parts of its
   *  composer not shown. */
  conflicts: ComposerDraftEntry[];
  /** Drafts whose IndexedDB value only IndexedDB holds until `fileOps` and
   *  `conflicts` are written: the window must not replace it before. */
  browserOnly: string[];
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
 * deletes one it cannot read) clears nothing. A draft changed in both is
 * shown as IndexedDB holds it (the older build ran last), the profile's
 * value kept aside, and with it every other part of that composer either
 * copy held and is not shown (its text, pictures and files stay together). A draft whose file cannot be read is shown from
 * IndexedDB and left as it is. IndexedDB that could not be read gets no
 * mark: it gets none of the drafts it lacks. Each value is hashed once.
 */
export function mergeDrafts({ browser, files, primary, generation }: DraftMergeInput): DraftMergeResult {
  const result: DraftMergeResult = { shown: [], fileOps: [], browserWrites: [], conflicts: [], browserOnly: [] };
  const marked = browser !== undefined && files.generation !== undefined && browser.get(DRAFT_GENERATION_KEY) === files.generation;
  const keys = new Set([...(browser?.keys() ?? []), ...files.records.keys()]);
  keys.delete(DRAFT_GENERATION_KEY);
  const parts: Array<{ key: string; copies: Array<[unknown, string | null]>; settledHash: string | null }> = [];
  const divergent = new Set<string>();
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
    const filesHash = fromFiles === ABSENT ? null : hashDraft(fromFiles);
    const fromIndexedDb = !record || (record.synced !== undefined && browserHash !== record.synced && (marked || fromBrowser !== ABSENT));
    const [settled, settledHash] = fromIndexedDb ? [fromBrowser, browserHash] : [fromFiles, filesHash];
    const [other, otherHash] = fromIndexedDb ? [fromFiles, filesHash] : [fromBrowser, browserHash];
    const otherChanged = record !== undefined && (fromIndexedDb ? filesHash !== record.synced : record.synced === undefined);
    if (otherChanged && other !== ABSENT && otherHash !== settledHash) divergent.add(draftComposer(key));
    parts.push({ key, copies: [[fromFiles, filesHash], [fromBrowser, browserHash]], settledHash });
    if (settled !== ABSENT) result.shown.push({ key, value: settled });
    if (fromIndexedDb && settled !== ABSENT && settledHash !== filesHash) result.browserOnly.push(key);
    // IndexedDB is made to match by the window, which then says it took it:
    // until then what it holds is not known.
    const repaired = primary && settledHash !== browserHash;
    const synced = repaired ? undefined : browserHash;
    const wanted: DraftRecord | undefined = settled === ABSENT
      ? fromBrowser === ABSENT ? undefined : { key, deleted: true, synced }
      : { key, value: settled, synced };
    const seen = filesHash === null ? {} : { seen: filesHash };
    if (!sameRecord(record, filesHash, wanted, settledHash)) result.fileOps.push({ ...wanted ?? { key, remove: true as const }, ...seen });
    if (repaired) result.browserWrites.push(settled === ABSENT ? { key, remove: true } : { key, value: settled });
  }
  for (const { key, copies, settledHash } of parts) {
    if (!divergent.has(draftComposer(key))) continue;
    for (const [index, [value, hash]] of copies.entries()) {
      if (value === ABSENT || hash === settledHash) continue;
      result.conflicts.push({ key, value });
      if (index === 1 && !result.browserOnly.includes(key)) result.browserOnly.push(key);
    }
  }
  if (primary && browser !== undefined && generation !== undefined && browser.get(DRAFT_GENERATION_KEY) !== generation) {
    result.browserWrites.push({ key: DRAFT_GENERATION_KEY, value: generation });
  }
  return result;
}

export function recordJson(record: DraftRecord): string {
  return JSON.stringify({
    key: record.key,
    ...(record.deleted ? { deleted: true } : { value: draftToJson(record.value) }),
    ...(record.synced === undefined ? {} : { synced: record.synced })
  });
}

/** Records compared by their values' hashes. */
function sameRecord(record: DraftRecord | undefined, recordHash: string | null, wanted: DraftRecord | undefined, wantedHash: string | null): boolean {
  if (!record || !wanted) return record === wanted;
  return Boolean(record.deleted) === Boolean(wanted.deleted) && record.synced === wanted.synced && recordHash === wantedHash;
}
