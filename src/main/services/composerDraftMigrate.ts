import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { draftComposer } from "../../shared/composerDraftCodec";
import { journalOps, keyHash, LEGACY_JOURNAL, missingAsEmpty, parseRecord, UNREADABLE } from "./composerDraftFiles";
import { hashDraft, type DraftRecord } from "./composerDraftMerge";
import { hasValues, signature, type ComposerVersion } from "./composerDraftRecords";

/** What the migration needs of the store (composerDrafts.ts). */
export interface PartFilesHost {
  dir: string;
  /** The composer's record; null for none. */
  record(composer: string): Promise<ComposerVersion | null | typeof UNREADABLE>;
  /** Makes the record this version (an unreadable one moved aside first); throws when it cannot. */
  replace(version: ComposerVersion): Promise<void>;
  keep(version: ComposerVersion, source: string): Promise<boolean>;
  moveAside(file: string): Promise<void>;
  remove(file: string): Promise<void>;
}

const PART_FILE = /^[0-9a-f]{64}\.json$/;
/** Journals of builds between beta.2 and this one (never released): kept aside. */
const UNRELEASED_JOURNAL = /^journal-.+\.json$/;

/**
 * 1.11.24-beta.2 kept one file per draft in the drafts' folder, and a
 * journal (`journal.json`), finished into them first. A composer's part
 * files become its record when it has none (or one that cannot be read,
 * moved aside). When it has one, the part files are what beta.2 wrote after
 * a rollback: the record stays, and their version, when it differs, is kept
 * aside whole; what beta.2 typed is in IndexedDB too (it is on Electron 31),
 * which the start settles with the records as always. Returns whether
 * nothing is left; throws when the folder cannot be listed.
 */
export async function migratePartFiles(host: PartFilesHost): Promise<boolean> {
  const names = await readdir(host.dir).catch(missingAsEmpty);
  const partNames = names.filter((name) => PART_FILE.test(name));
  const journal = names.includes(LEGACY_JOURNAL) ? path.join(host.dir, LEGACY_JOURNAL) : undefined;
  let finished = true;
  for (const name of names.filter((each) => UNRELEASED_JOURNAL.test(each))) await host.moveAside(path.join(host.dir, name)).catch(() => { finished = false; });
  if (partNames.length === 0 && !journal) return finished;
  const parts = new Map<string, { record: DraftRecord; files: string[] }>();
  for (const name of partNames) {
    const file = path.join(host.dir, name);
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : undefined));
    if (text === null) continue;
    const record = text === undefined ? undefined : parseRecord(text);
    if (!record || `${keyHash(record.key)}.json` !== name) {
      await host.moveAside(file).catch(() => { finished = false; });
      continue;
    }
    parts.set(record.key, { record: withHash(record), files: [file] });
  }
  if (journal) {
    const ops = await readFile(journal, "utf8").then(journalOps, () => null);
    if (ops === null) return false;
    for (const op of ops ?? []) {
      const files = parts.get(op.key)?.files ?? [];
      if ("remove" in op) parts.set(op.key, { record: { key: op.key, deleted: true }, files });
      else parts.set(op.key, { record: withHash({ key: op.key, ...(op.deleted ? { deleted: true as const } : { value: op.value }), ...(op.synced === undefined ? {} : { synced: op.synced }) }), files });
    }
    if (ops === undefined) await host.moveAside(journal).catch(() => { finished = false; });
  }
  const composers = new Map<string, Array<{ record: DraftRecord; files: string[] }>>();
  for (const part of parts.values()) composers.set(draftComposer(part.record.key), [...composers.get(draftComposer(part.record.key)) ?? [], part]);
  for (const [composer, group] of composers) {
    const version: ComposerVersion = { composer, parts: new Map(group.map(({ record }) => [record.key, record])) };
    if (!await settleComposer(host, version)) {
      finished = false;
      continue;
    }
    for (const file of group.flatMap((part) => part.files)) await host.remove(file).catch(() => { finished = false; });
  }
  if (journal && finished) await host.remove(journal).catch(() => undefined);

  return finished;
}

async function settleComposer(host: PartFilesHost, partFiles: ComposerVersion): Promise<boolean> {
  const record = await host.record(partFiles.composer);
  if (record === null || record === UNREADABLE) return host.replace(partFiles).then(() => true, () => false);

  return !hasValues(partFiles) || signature(partFiles.parts.values()) === signature(record.parts.values()) || host.keep(partFiles, "profile");
}

function withHash(record: DraftRecord): DraftRecord {
  return record.deleted ? record : { ...record, hash: record.hash ?? hashDraft(record.value) };
}
