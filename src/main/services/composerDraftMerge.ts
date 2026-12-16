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
  /** The value's hash, written with it (absent in files of older builds). */
  hash?: string;
}

/** A change of one draft's file. `seen`: the hash of the value the window
 *  showed for it, which it replaces knowingly; any other value the file holds
 *  is kept aside first (composerDrafts.ts). `hash`: the new value's, when
 *  known. `unseen`: part of a composer changed before the window showed it,
 *  whose saved version was not settled yet: a journal makes it only with
 *  every saved part of that composer. */
export type DraftFileOp = (DraftRecord | { key: string; remove: true }) & { seen?: string; hash?: string; unseen?: true };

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

/** One copy's version of a composer, every part of it. */
export interface DraftSide {
  composer: string;
  source: "indexeddb" | "profile";
  parts: Array<{ key: string; value: unknown; hash: string }>;
}

/** Where a draft IndexedDB holds stands after the settling: whether its
 *  value is the one shown, and whether the profile's file already holds it. */
export interface BrowserDraftStanding {
  key: string;
  shown: boolean;
  inFiles: boolean;
}

export interface DraftMergeResult {
  shown: ComposerDraftEntry[];
  /** The hash of every value shown. */
  hashes: Map<string, string>;
  fileOps: DraftFileOp[];
  browserWrites: ComposerDraftWrite[];
  /** Per composer whose copies differ, the version not shown, whole: kept
   *  aside before either copy changes. */
  keepAside: DraftSide[];
  browser: BrowserDraftStanding[];
}

const ABSENT = Symbol("absent");

interface Part {
  key: string;
  record: DraftRecord | undefined;
  fromFiles: unknown;
  fromBrowser: unknown;
  filesHash: string | null;
  browserHash: string | null;
}

export function hashDraft(value: unknown): string {
  return createHash("sha256").update(encodeDraft(value)).digest("hex");
}

/**
 * Settles the two copies, composer by composer: a composer is shown whole
 * from one copy, never part from each. IndexedDB's counts where any of its
 * parts changed there since the two last agreed (1.11.23 or
 * 1.11.24-beta.1 ran in between and typed, cleared or added there), and
 * where a part's file cannot be read; otherwise the profile's does (written
 * while IndexedDB refused, or by a newer Electron, which never writes
 * IndexedDB). A draft missing from IndexedDB counts as cleared there only
 * when IndexedDB carries this profile's mark: a copy made anew (Chromium
 * deletes one it cannot read) clears nothing. What decides the side only
 * picks what is shown: the other copy's version of a composer, when it
 * differs, is kept aside whole, so a stale agreement can show the older
 * version but never lose the other; only a profile version that is all what
 * the copies agreed on goes without. A composer with a file that cannot
 * be read keeps its files as they are; IndexedDB's version, then in no file,
 * is kept aside too. IndexedDB that could not be read gets no mark: it gets
 * none of the drafts it lacks. Each value is hashed once.
 */
export function mergeDrafts({ browser, files, primary, generation }: DraftMergeInput): DraftMergeResult {
  const result: DraftMergeResult = { shown: [], hashes: new Map(), fileOps: [], browserWrites: [], keepAside: [], browser: [] };
  const marked = browser !== undefined && files.generation !== undefined && browser.get(DRAFT_GENERATION_KEY) === files.generation;
  const composers = new Map<string, string[]>();
  for (const key of new Set([...(browser?.keys() ?? []), ...files.records.keys()])) {
    if (key === DRAFT_GENERATION_KEY) continue;
    const composer = draftComposer(key);
    composers.set(composer, [...composers.get(composer) ?? [], key]);
  }
  for (const [composer, keys] of composers) {
    if (!browser) {
      for (const key of keys) {
        const record = files.records.get(key);
        if (record && !record.deleted) show(result, key, record.value);
      }
      continue;
    }
    const parts = keys.map((key) => readPart(key, files.records.get(key), browser));
    const unreadable = keys.some((key) => files.unreadable(key));
    const fromIndexedDb = unreadable || parts.some((part) => changedInBrowser(part, marked));
    const settledOf = (part: Part): [unknown, string | null] => fromIndexedDb ? [part.fromBrowser, part.browserHash] : [part.fromFiles, part.filesHash];
    const otherOf = (part: Part): [unknown, string | null] => fromIndexedDb ? [part.fromFiles, part.filesHash] : [part.fromBrowser, part.browserHash];
    // The profile's version goes when every part of it is what the copies
    // agreed on and IndexedDB carries this profile's mark (its changes
    // replaced it knowingly; a copy made anew lacks parts it never cleared);
    // IndexedDB's never on that ground: a value typed again in 1.11.23 can
    // look agreed.
    const differs = parts.some((part) => settledOf(part)[1] !== otherOf(part)[1]);
    if (differs && (!fromIndexedDb || unreadable || !marked || parts.some(changedInFiles))) {
      pushSide(result, side(composer, fromIndexedDb ? "profile" : "indexeddb", parts, otherOf));
    }
    if (unreadable) pushSide(result, side(composer, "indexeddb", parts, (part) => [part.fromBrowser, part.browserHash]));
    for (const part of parts) {
      const [settled, settledHash] = settledOf(part);
      if (settled !== ABSENT) show(result, part.key, settled, settledHash ?? undefined);
      if (part.fromBrowser !== ABSENT) result.browser.push({ key: part.key, shown: fromIndexedDb, inFiles: part.browserHash === part.filesHash });
      if (unreadable) continue;
      // IndexedDB is made to match by the window, which then says it took it:
      // until then what it holds is not known.
      const repaired = primary && settledHash !== part.browserHash;
      const synced = repaired ? undefined : part.browserHash;
      const wanted: DraftRecord | undefined = settled === ABSENT
        ? part.fromBrowser === ABSENT ? undefined : { key: part.key, deleted: true, synced }
        : { key: part.key, value: settled, synced };
      const seen = part.filesHash === null ? {} : { seen: part.filesHash };
      if (!sameRecord(part.record, part.filesHash, wanted, settledHash)) {
        result.fileOps.push({ ...wanted ?? { key: part.key, remove: true as const }, ...seen, ...(settledHash === null ? {} : { hash: settledHash }) });
      }
      if (repaired) result.browserWrites.push(settled === ABSENT ? { key: part.key, remove: true } : { key: part.key, value: settled });
    }
  }
  if (primary && browser !== undefined && generation !== undefined && browser.get(DRAFT_GENERATION_KEY) !== generation) {
    result.browserWrites.push({ key: DRAFT_GENERATION_KEY, value: generation });
  }
  return result;
}

function readPart(key: string, record: DraftRecord | undefined, browser: Map<string, unknown>): Part {
  const fromFiles = !record || record.deleted ? ABSENT : record.value;
  const fromBrowser = browser.has(key) ? browser.get(key) : ABSENT;
  return {
    key,
    record,
    fromFiles,
    fromBrowser,
    filesHash: fromFiles === ABSENT ? null : record?.hash ?? hashDraft(fromFiles),
    browserHash: fromBrowser === ABSENT ? null : hashDraft(fromBrowser)
  };
}

/** IndexedDB changed this draft since the copies last agreed on it. */
function changedInBrowser(part: Part, marked: boolean): boolean {
  if (!part.record) return part.fromBrowser !== ABSENT;
  return part.record.synced !== undefined && part.browserHash !== part.record.synced && (marked || part.fromBrowser !== ABSENT);
}

/** The profile changed this draft since the copies last agreed on it, or
 *  what they agreed is not known. */
function changedInFiles(part: Part): boolean {
  return part.record === undefined ? part.fromFiles !== ABSENT : part.record.synced === undefined || part.filesHash !== part.record.synced;
}

function pushSide(result: DraftMergeResult, kept: DraftSide): void {
  if (kept.parts.length > 0) result.keepAside.push(kept);
}

function side(composer: string, source: DraftSide["source"], parts: Part[], copyOf: (part: Part) => [unknown, string | null]): DraftSide {
  const kept: DraftSide["parts"] = [];
  for (const part of parts) {
    const [value, hash] = copyOf(part);
    if (value !== ABSENT && hash !== null) kept.push({ key: part.key, value, hash });
  }
  return { composer, source, parts: kept };
}

function show(result: DraftMergeResult, key: string, value: unknown, hash?: string): void {
  result.shown.push({ key, value });
  result.hashes.set(key, hash ?? hashDraft(value));
}

export function recordJson(record: DraftRecord, hash?: string): string {
  return JSON.stringify({
    key: record.key,
    ...(record.deleted ? { deleted: true } : { value: draftToJson(record.value), ...(hash === undefined ? {} : { hash }) }),
    ...(record.synced === undefined ? {} : { synced: record.synced })
  });
}

/** Records compared by their values' hashes. */
function sameRecord(record: DraftRecord | undefined, recordHash: string | null, wanted: DraftRecord | undefined, wantedHash: string | null): boolean {
  if (!record || !wanted) return record === wanted;
  return Boolean(record.deleted) === Boolean(wanted.deleted) && record.synced === wanted.synced && recordHash === wantedHash;
}
