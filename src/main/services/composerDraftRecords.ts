import { createHash } from "node:crypto";
import { draftComposer, draftFromJson, draftToJson, encodeDraft } from "../../shared/composerDraftCodec";
import { keyHash, validDraft } from "./composerDraftFiles";
import type { DraftRecord } from "./composerDraftMerge";

/**
 * The profile's composer drafts, a record per composer
 * (composerDrafts.ts): `records/<sha(composer)>.json` lists every part of
 * the composer; a value longer than INLINE_MAX is kept once in
 * `blobs/<hash>.json` and the record names it. A composer changes by one
 * rename of its record: all its parts or none.
 */

export const RECORDS_DIR = "records";
export const BLOBS_DIR = "blobs";
export const JOURNALS_DIR = "journals";
export const JOURNAL_PREFIX = "journal-";
export const MANIFEST_PREFIX = "composer-";
export const ASIDE_BLOB_PREFIX = "blob-";
/** A value longer than this (as JSON) is kept in a blob, written once, so a
 *  change of the composer's text does not write its pictures again. */
export const INLINE_MAX = 32 * 1024;

/** A composer as the profile keeps it: its parts by draft, each a value with
 *  its hash or an emptied draft (`deleted`), with what the copies agreed. */
export interface ComposerVersion {
  composer: string;
  parts: Map<string, DraftRecord>;
}

/** One part as written: inline, or naming its blob. */
interface StoredPart {
  key: string;
  hash?: string;
  value?: unknown;
  blob?: true;
  deleted?: true;
  synced?: string | null;
}

/** A parsed record or journal: its parts, those in blobs not read yet. */
export interface ParsedParts {
  composer: string;
  parts: StoredPart[];
}

/** A refused change of a composer, waiting for the next start: the whole
 *  version it makes (`parts`), what it replaces (`base`, a signature, or
 *  "unknown" when the record could not be read), whether that must be kept
 *  aside first, the page that made it, and the journals it supersedes. */
export interface JournalBody extends ParsedParts {
  base: string;
  keep: boolean;
  page?: string;
  supersedes: string[];
}

export const UNKNOWN_BASE = "unknown";

export function recordName(composer: string): string {
  return `${keyHash(composer)}.json`;
}

export function blobName(hash: string): string {
  return `${hash}.json`;
}

/** The values a version holds, as one hash: what a change is based on. */
export function signature(parts: Iterable<DraftRecord>): string {
  const list = [...parts].filter((part) => !part.deleted).map((part) => [part.key, part.hash as string]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(list)).digest("hex");
}

export function hasValues(version: ComposerVersion | undefined): boolean {
  return version !== undefined && [...version.parts.values()].some((part) => !part.deleted);
}

/** A value as JSON, once: its hash and whether it goes to a blob. */
export interface EncodedValue {
  text: string;
  hash: string;
}

export function encodeValue(value: unknown): EncodedValue {
  const text = encodeDraft(value);
  return { text, hash: createHash("sha256").update(text).digest("hex") };
}

export function isLarge(text: string): boolean {
  return text.length > INLINE_MAX;
}

export function blobText(encoded: string): string {
  return `{"value":${encoded}}`;
}

/** A version as written: large values name their blob (`large`), or are
 *  inline when `inline` says so (a journal whose blob could not be written). */
export function versionText(version: ComposerVersion, large: (part: DraftRecord) => boolean, extra: object = {}): string {
  const parts = [...version.parts.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((part): StoredPart => {
    const synced = part.synced === undefined ? {} : { synced: part.synced };
    if (part.deleted) return { key: part.key, deleted: true, ...synced };
    return large(part) ? { key: part.key, hash: part.hash, blob: true, ...synced } : { key: part.key, hash: part.hash, value: draftToJson(part.value), ...synced };
  });
  return JSON.stringify({ ...extra, composer: version.composer, parts });
}

/** A record's or journal's parts; undefined when it is not one. */
export function parseParts(text: string): (ParsedParts & Record<string, unknown>) | undefined {
  try {
    const raw = JSON.parse(text) as { composer?: unknown; parts?: unknown } & Record<string, unknown>;
    if (typeof raw?.composer !== "string" || !Array.isArray(raw.parts)) return undefined;
    const composer = raw.composer;
    const parts: StoredPart[] = [];
    for (const item of raw.parts as unknown[]) {
      const part = item as Partial<StoredPart> | null;
      if (!part || typeof part.key !== "string" || draftComposer(part.key) !== composer) return undefined;
      if (part.synced !== undefined && part.synced !== null && typeof part.synced !== "string") return undefined;
      const synced = part.synced === undefined ? {} : { synced: part.synced };
      if (part.deleted === true) parts.push({ key: part.key, deleted: true, ...synced });
      else if (typeof part.hash !== "string") return undefined;
      else if (part.blob === true) parts.push({ key: part.key, hash: part.hash, blob: true, ...synced });
      else if (!("value" in part)) return undefined;
      else {
        const value = draftFromJson(part.value);
        if (!validDraft({ key: part.key, value })) return undefined;
        parts.push({ key: part.key, hash: part.hash, value, ...synced });
      }
    }
    if (new Set(parts.map((part) => part.key)).size !== parts.length) return undefined;
    return { ...raw, composer, parts };
  } catch {
    return undefined;
  }
}

export function parseJournal(text: string): JournalBody | undefined {
  const parsed = parseParts(text);
  if (!parsed || typeof parsed.base !== "string" || typeof parsed.keep !== "boolean") return undefined;
  if (parsed.page !== undefined && typeof parsed.page !== "string") return undefined;
  const supersedes = Array.isArray(parsed.supersedes) ? parsed.supersedes.filter((name): name is string => typeof name === "string") : [];
  return { composer: parsed.composer, parts: parsed.parts, base: parsed.base, keep: parsed.keep, ...(typeof parsed.page === "string" ? { page: parsed.page } : {}), supersedes };
}

/** The blob's value; undefined when it is not one. */
export function parseBlob(text: string, key: string): { value: unknown } | undefined {
  try {
    const raw = JSON.parse(text) as { value?: unknown } | null;
    if (!raw || !("value" in raw)) return undefined;
    const value = draftFromJson(raw.value);
    return validDraft({ key, value }) ? { value } : undefined;
  } catch {
    return undefined;
  }
}

export function journalName(sequence: number): string {
  return `${JOURNAL_PREFIX}${String(Date.now()).padStart(15, "0")}-${String(sequence).padStart(6, "0")}-${Math.random().toString(16).slice(2, 10)}.json`;
}

export function isJournalName(name: string): boolean {
  return name.startsWith(JOURNAL_PREFIX) && name.endsWith(".json");
}

/** A kept-aside version's name: the composer, the copy it came from and its values. */
export function manifestName(composer: string, source: string, version: ComposerVersion): string {
  const id = createHash("sha256").update(JSON.stringify([source, signature(version.parts.values())])).digest("hex");
  return `${MANIFEST_PREFIX}${keyHash(composer)}-${id}.json`;
}
