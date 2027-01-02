import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserDraftSnapshot, ComposerDraftEntry, ComposerDraftWrite, DraftBrowserState, LoadedComposerDrafts } from "../../shared/types";
import { asideDraftOf, asideIdOf, browserOnlyDraftKey, DRAFT_GENERATION_KEY, draftComposer, draftToJson } from "../../shared/composerDraftCodec";
import { refuseWhenDataGone } from "./databaseFileGuard";
import {
  asideName, byComposer, missingAsEmpty, ownBrowserWrites, ownSides, parseState, sideId, takeRows, UNREADABLE, validDraft, type DraftState, type FilesRead
} from "./composerDraftFiles";
import { mergeDrafts, type DraftFileOp, type DraftRecord, type DraftSide } from "./composerDraftMerge";
import { migratePartFiles } from "./composerDraftMigrate";
import {
  ASIDE_BLOB_PREFIX, BLOBS_DIR, blobName, blobText, encodeValue, hasValues, isJournalName, isLarge, journalName, JOURNALS_DIR, manifestName, parseBlob,
  parseJournal, parseParts, RECORDS_DIR, recordName, signature, UNKNOWN_BASE, versionText, type ComposerVersion, type JournalBody, type ParsedParts
} from "./composerDraftRecords";

const STATE_FILE = "state.json";
const CONFLICTS_DIR = "conflicts";
/** Where versions are kept aside, and changes wait, when the drafts' folder
 *  refuses: next to it, not in it. */
const ASIDE_DIR = "composer-drafts-aside";
const KEY_MAX_LENGTH = 100_000;
const PAGE_ID_MAX_LENGTH = 100;
const READS_AT_ONCE = 16;

/** A newer Electron's read of IndexedDB (composerDraftImport.ts): its rows,
 *  or none when it has not changed since the copy marked `stamp`. */
export interface BrowserDraftCopy {
  stamp: string;
  entries?: ComposerDraftEntry[];
}

export type BrowserDraftImporter = (lastStamp: string | undefined) => Promise<BrowserDraftCopy>;

/** A part as kept here: a large value lives in its blob (`blob`), its value
 *  not held in memory once written; `encoded` is a new value's JSON. */
type Part = DraftRecord & { blob?: true; encoded?: string };

/** A refused change waiting in a journal, and the pages it was shown to. */
interface Waiting {
  file: string;
  body: JournalBody;
  shownTo: Set<string>;
}

/** What a composer's record held when this run last read or wrote it. */
interface Cached {
  version: ComposerVersion | null;
  size: number;
  mtimeMs: number;
  ino: number;
}

/**
 * The composer's unsent drafts (renderer/app/composer-draft-store.ts), a
 * record per composer under userData/composer-drafts/records holding all its
 * parts (composerDraftRecords.ts): a composer changes by one rename, whole or
 * not at all. Every change is the composer's whole version, compared with
 * the record it replaces: a record the window did not see is kept aside
 * whole first. A change the profile refuses waits in a journal holding that
 * whole version and what it was based on; the next start makes it while the
 * record is still that, else keeps it aside whole, and a start that cannot
 * make it shows it.
 *
 * Until 1.11.24-beta.1 the drafts lived only in the window's IndexedDB, and
 * 1.11.23 and older read nothing else. Electron 45 changes that IndexedDB's
 * format in place, and Electron 31 then deletes it. So a build on Electron
 * 31 keeps IndexedDB current as well (the window writes it first), and a
 * newer Electron never opens it: it reads a copy (`importer`) and keeps only
 * the profile. The two copies are settled composer by composer at each
 * start (composerDraftMerge.ts); the version not shown is kept aside whole
 * (`conflicts`, else `composer-drafts-aside` next to the folder), as a list
 * of its parts with its large values linked, not copied. 1.11.24-beta.2's
 * file per draft becomes records at start (composerDraftMigrate.ts).
 */
export class ComposerDraftStore {
  private readonly dir: string;
  private readonly recordsDir: string;
  private readonly blobsDir: string;
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
  private recovered = false;
  private readonly runStart = Date.now();
  /** Whether IndexedDB's state is known for every draft without a record. */
  private browserKnown = false;
  /** Per composer, the version the window shows (as its load or its last
   *  change written left it; large values by blob) and the versions it has
   *  had since (its refused changes): a record holding none of them moved on
   *  under the window. */
  private readonly windowVersions = new Map<string, { version: ComposerVersion; had: Set<string> }>();
  private readonly cache = new Map<string, Cached>();
  /** Blobs this run read whole, by the file's identity then: only looked at while it stays the same. */
  private readonly validBlobs = new Map<string, string>();
  /** Per composer, its changes waiting in journals, oldest first. */
  private readonly waiting = new Map<string, Waiting[]>();
  private journalSequence = 0;
  /** Per composer, the page whose `unseen` change replaced its saved version. */
  private readonly unseenSettled = new Map<string, string>();
  /** Per composer, the version shown at load that its record does not hold
   *  (IndexedDB's, a journal's, or one its unreadable record had): its next
   *  change writes it whole. */
  private readonly unsettled = new Map<string, ComposerVersion>();
  /** Drafts whose IndexedDB value the copies do not agree on since the load
   *  (held, unsaved, or not written then): a change of theirs records it as not known. */
  private readonly notAgreed = new Set<string>();

  constructor(userDataPath: string, private readonly importer?: BrowserDraftImporter) {
    this.dir = path.join(userDataPath, "composer-drafts");
    this.recordsDir = path.join(this.dir, RECORDS_DIR);
    this.blobsDir = path.join(this.dir, BLOBS_DIR);
  }

  /** The drafts to show. An Electron 31 window passes what its IndexedDB
   *  holds and gets the changes that make it match; otherwise IndexedDB is
   *  read through the importer, when there is one. `page`: the window's, whose
   *  changes made before its drafts came (`unseen`) the profile already has. */
  load(browser?: BrowserDraftSnapshot, page?: string): Promise<LoadedComposerDrafts> {
    return this.queue(async () => {
      // The page's own composers keep the version it wrote (their record may not be read now).
      const own = this.ownComposers(page);
      for (const composer of [...this.windowVersions.keys()]) if (!own.has(composer)) this.windowVersions.delete(composer);
      const { loaded, hashes } = await this.settle(browser, page);
      this.rememberShown(loaded.drafts, hashes);
      return loaded;
    });
  }

  /** The saved drafts as they are now, for a window opened beside the one whose start settled them. */
  saved(): Promise<ComposerDraftEntry[]> {
    return this.queue(async () => [...(await this.readFiles()).records.values()].flatMap(({ key, value, deleted }) => (deleted ? [] : [{ key, value }])));
  }

  /** The composers this page changed before its drafts came, the profile then taking its version. */
  private ownComposers(page: string | undefined): Set<string> {
    return new Set(page === undefined ? [] : [...this.unseenSettled].filter(([, each]) => each === page).map(([composer]) => composer));
  }

  /** The composers as the window shows them: what its changes are based on. */
  private rememberShown(drafts: readonly ComposerDraftEntry[], hashes: ReadonlyMap<string, string>): void {
    for (const { key, value } of drafts) {
      const composer = draftComposer(key);
      const saved = this.cache.get(composer)?.version?.parts.get(key) as Part | undefined;
      const encoded = saved?.blob && saved.hash === hashes.get(key) ? undefined : encodeValue(value);
      const part: Part = encoded ? { key, value, hash: encoded.hash, ...(isLarge(encoded.text) ? { blob: true as const } : {}) } : { key, hash: saved?.hash, blob: true };
      const entry = this.windowVersions.get(composer) ?? { version: { composer, parts: new Map() }, had: new Set<string>() };
      entry.version.parts.set(key, part);
      this.windowVersions.set(composer, entry);
    }
  }

  private async settle(browser: BrowserDraftSnapshot | undefined, page: string | undefined): Promise<{ loaded: LoadedComposerDrafts; hashes: Map<string, string> }> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    // A window's load (a new window, a reload) starts afresh: the journals an
    // earlier window of this run left are made first, its own included.
    this.recovered = false;
    this.waiting.clear();
    this.unsettled.clear();
    this.notAgreed.clear();
    this.browserKnown = false;
    const recovered = await this.recover().then(() => true, () => false);
    const files = await this.readFiles();
    // A composer whose change waits is shown as that change makes it.
    const overlaid = await this.overlayWaiting(files);
    let rows: Map<string, unknown> | undefined;
    let stamp: string | undefined;
    if (browser) {
      rows = "entries" in browser ? new Map(browser.entries.map((entry) => [entry.key, entry.value])) : undefined;
    } else if (this.importer) {
      // A composer whose record cannot be read is shown from IndexedDB: read it again.
      const copy = await this.importer(files.someUnreadable ? undefined : files.state.importStamp).catch(() => undefined);
      stamp = copy?.stamp;
      if (copy && !copy.entries) {
        this.browserKnown = !files.stateUnreadable;
        const drafts = [...files.records.values()].filter((record) => !record.deleted).map(({ key, value }) => ({ key, value }));
        this.unsettleShown(drafts, [...overlaid.keys()]);
        await this.collectBlobs(recovered && !files.someUnreadable);
        const hashes = new Map(drafts.map(({ key }) => [key, files.records.get(key)?.hash as string]));
        this.markShown(overlaid, drafts, hashes, page);
        return { loaded: { drafts, browserWrites: [], browserHeld: [], browserUnsaved: [], browserRead: false }, hashes };
      }
      rows = copy?.entries?.every(validDraft) ? new Map(copy.entries.map((entry) => [entry.key, entry.value])) : undefined;
    }
    const asideRows = takeRows(rows, (key) => asideDraftOf(key) !== undefined);
    // The composers this page changed before its drafts came are as it has
    // them: their records stay, and IndexedDB's version, when it differs, is
    // kept aside whole (else held: the window moves it aside itself).
    const own = this.ownComposers(page);
    // A composer whose record cannot be read is shown from IndexedDB: its next change writes that version.
    const unreadableShown = [...new Set([...rows?.keys() ?? []].map(draftComposer))].filter((composer) => !own.has(composer) && files.unreadableNames.has(recordName(composer)));
    const ownRows = takeRows(rows, (key) => own.has(draftComposer(key)));
    const ownRecords = [...files.records.values()].filter((record) => own.has(draftComposer(record.key)) && !record.deleted);
    const generation = files.state.generation ?? (files.stateUnreadable ? undefined : randomUUID());
    // IndexedDB gets the mark only from a profile read whole: with it, a
    // draft missing there counts as cleared.
    const merged = mergeDrafts({
      browser: rows,
      files: { ...files, records: new Map([...files.records].filter(([key]) => !own.has(draftComposer(key)))) },
      primary: browser !== undefined,
      generation: files.someUnreadable ? undefined : generation
    });
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const { kept, notKept } = await this.keepSides([...merged.keepAside, ...ownSides(ownRows, files.records)]);
    const asideKept = await this.keepBrowserAside(asideRows);
    // Each composer's record is made the version shown; one whose saved
    // version could not be kept aside, or whose change waits, stays as it is:
    // its next change writes the version shown.
    const failed: string[] = [];
    for (const group of byComposer(merged.fileOps)) {
      const composer = draftComposer(group[0].key);
      const due = recovered && !overlaid.has(composer) && !notKept.has(sideId(composer, "profile"));
      if (!due || !await this.applyOps(composer, group)) failed.push(...group.map((op) => op.key));
    }
    const written = new Set(merged.fileOps.map((op) => op.key).filter((key) => !failed.includes(key)));
    const shown = [...merged.shown, ...ownRecords.map(({ key, value }) => ({ key, value }))];
    this.unsettleShown(shown, [...failed.map(draftComposer), ...overlaid.keys(), ...unreadableShown]);
    const settledWhole = failed.length === 0 && notKept.size === 0 && asideKept.length === asideRows.length;
    const state: DraftState = { generation, importStamp: settledWhole && !files.someUnreadable ? stamp ?? files.state.importStamp : files.state.importStamp };
    if (rows && !files.stateUnreadable && JSON.stringify(state) !== JSON.stringify(files.state)) {
      await this.writeAtomically(path.join(this.dir, STATE_FILE), JSON.stringify(state)).catch(() => undefined);
    }
    this.browserKnown = rows !== undefined;
    // IndexedDB's values in no other place: the window leaves those it does
    // not show as they are, and those it shows in composers changed before.
    // A record written with the profile's value does not hold IndexedDB's.
    const unsaved = merged.browser.filter((draft) => !draft.inFiles && !(draft.shown && written.has(draft.key))
      && !kept.has(sideId(draftComposer(draft.key), "indexeddb")));
    const heldComposers = new Set([...own].filter((composer) => notKept.has(sideId(composer, "indexeddb"))));
    const ownHeld = ownRows.filter(({ key }) => heldComposers.has(draftComposer(key))).map(({ key }) => key);
    const browserHeld = [...unsaved.filter((draft) => !draft.shown).map((draft) => draft.key), ...ownHeld];
    const browserUnsaved = unsaved.filter((draft) => draft.shown).map((draft) => draft.key);
    for (const key of [...failed, ...browserHeld, ...browserUnsaved]) this.notAgreed.add(key);
    const repairs = !recovered ? [] : merged.browserWrites.filter((write) => (write.key === DRAFT_GENERATION_KEY ? settledWhole : !browserHeld.includes(write.key)));
    // IndexedDB gets the records' version of the page's own composers: its own was kept aside or is held.
    const ownRemovals = ownRows.filter(({ key }) => !heldComposers.has(draftComposer(key)) && !ownRecords.some((record) => record.key === key)).map(({ key }) => key);
    const ownWrites = recovered ? ownBrowserWrites(ownRows, ownRecords, heldComposers) : [];
    const removals = browser ? [...ownWrites, ...[...asideKept, ...ownRemovals].map((key) => ({ key, remove: true as const }))] : [];
    await this.collectBlobs(recovered && !files.someUnreadable && failed.length === 0);
    const hashes = new Map([...merged.hashes, ...ownRecords.map((record) => [record.key, record.hash as string] as const)]);
    this.markShown(overlaid, shown, hashes, page);
    return { loaded: { drafts: shown, browserWrites: [...repairs, ...removals], browserHeld, browserUnsaved, browserRead: rows !== undefined }, hashes };
  }

  /** These composers' records do not hold the version shown: their next change writes it. */
  private unsettleShown(shown: readonly ComposerDraftEntry[], composers: readonly string[]): void {
    for (const composer of new Set(composers)) {
      const parts = shown.filter(({ key }) => draftComposer(key) === composer).map(({ key, value }): [string, Part] => [key, { key, value, hash: encodeValue(value).hash }]);
      this.unsettled.set(composer, { composer, parts: new Map(parts) });
    }
  }

  /** The waiting changes' versions in place of their records: per composer, the latest and its signature. */
  private async overlayWaiting(files: FilesRead & { unreadableNames: Set<string> }): Promise<Map<string, { latest: Waiting; signature: string }>> {
    const overlaid = new Map<string, { latest: Waiting; signature: string }>();
    for (const [composer, list] of this.waiting) {
      const latest = list[list.length - 1];
      const version = await this.loadVersion(latest.body).catch(() => undefined);
      if (!version) continue;
      for (const key of [...files.records.keys()].filter((each) => draftComposer(each) === composer)) files.records.delete(key);
      for (const [key, part] of version.parts) files.records.set(key, { ...part, synced: undefined });
      files.unreadableNames.delete(recordName(composer));
      overlaid.set(composer, { latest, signature: signature(version.parts.values()) });
    }

    return overlaid;
  }

  /** The page saw a waiting change only when its composer was shown as that
   *  change makes it (IndexedDB's version can be shown instead): a write of
   *  the page then makes the change, else keeps it aside first. */
  private markShown(overlaid: ReadonlyMap<string, { latest: Waiting; signature: string }>, shown: readonly ComposerDraftEntry[], hashes: ReadonlyMap<string, string>, page: string | undefined): void {
    if (page === undefined) return;
    for (const [composer, { latest, signature: wanted }] of overlaid) {
      const parts = shown.filter(({ key }) => draftComposer(key) === composer).map(({ key }) => ({ key, hash: hashes.get(key) }));
      if (signature(parts) === wanted) latest.shownTo.add(page);
    }
  }

  /** Writes the window's changes, each composer whole or not at all;
   *  resolves with the drafts that could not be written (the window tries
   *  them again). One not written waits in a journal meanwhile (else is kept
   *  aside), so it is not only in the window. */
  write(writes: readonly ComposerDraftWrite[], page?: string): Promise<string[]> {
    return this.queue(async () => {
      // Waiting journals first when the folder can be listed; a change is
      // compared with its record either way.
      await this.recover().catch(() => undefined);
      const failed: string[] = [];
      for (const group of byComposer(writes)) failed.push(...await this.writeComposer(draftComposer(group[0].key), group, page));
      return failed;
    });
  }

  /** The composer's version with the changes, based on what the window
   *  shows: its record when that is a version the window has had (keeping
   *  what the copies agreed), else the window's version (for one changed
   *  before the window showed its saved drafts, `unseen`, exactly the
   *  window's). A record the window did not see is kept aside whole first (an
   *  unreadable one moved aside); when that cannot be done, or the record not
   *  written, the change waits in a journal. Returns the drafts the window is
   *  to send again: all of them when it waits, else those whose large value
   *  is gone from here. */
  private async writeComposer(composer: string, writes: readonly ComposerDraftWrite[], page: string | undefined): Promise<string[]> {
    let current = await this.readRecord(composer);
    // A page that changed the composer before its drafts came did not see the changes waiting for it, whatever its load returned.
    if (page !== undefined && writes.some((write) => write.unseen !== undefined)) for (const each of this.waiting.get(composer) ?? []) each.shownTo.delete(page);
    const unseen = writes.find((write) => write.unseen !== undefined && this.unseenSettled.get(composer) !== write.unseen)?.unseen;
    const empty: ComposerVersion = { composer, parts: new Map() };
    const windowHas = this.windowVersions.get(composer);
    const shown = unseen !== undefined ? empty : this.unsettled.get(composer) ?? windowHas?.version ?? empty;
    const had = new Set(unseen !== undefined ? [] : [signature(shown.parts.values()), ...windowHas?.had ?? []]);
    const onRecord = current !== UNREADABLE && unseen === undefined && !this.unsettled.has(composer) && had.has(signature(current?.parts.values() ?? []));
    const target = this.changed(onRecord ? (current as ComposerVersion | null) ?? empty : shown, writes, current === UNREADABLE ? undefined : current, !onRecord);
    const resend = await this.valuesToResend(target);
    const targetSignature = signature(target.parts.values());
    let blocked = false;
    if (current === UNREADABLE) {
      blocked = !await this.moveAsideWithBlobs(path.join(this.recordsDir, recordName(composer))).then(() => true, () => false);
      if (!blocked) current = null;
    }
    const base = current === UNREADABLE ? UNKNOWN_BASE : signature(current?.parts.values() ?? []);
    const unseenByWindow = current !== UNREADABLE && current !== null && hasValues(current) && base !== targetSignature && !had.has(base);
    if (!blocked && unseenByWindow) blocked = !await this.keepVersion(current as ComposerVersion, "profile");
    // A page that changed the composer before its drafts came saw none of its waiting changes.
    const sawWaiting = unseen === undefined;
    const refused = async (keep: boolean): Promise<string[]> => {
      this.windowVersions.set(composer, { version: windowHas?.version ?? shown, had: new Set([...windowHas?.had ?? [], targetSignature]) });
      await this.wait(target, base, keep, page, sawWaiting);
      return [...writes.map((write) => write.key), ...resend];
    };
    if (blocked) return refused(true);
    if (!sameRecord(current === UNREADABLE ? null : current, target)) {
      try {
        await this.writeVersion(target);
      } catch {
        return refused(false);
      }
    }
    for (const write of writes) if (write.browser === "committed") this.notAgreed.delete(write.key);
    this.windowVersions.set(composer, { version: { composer, parts: new Map([...target.parts].map(([key, part]) => [key, lean(part as Part)])) }, had: new Set() });
    this.unsettled.delete(composer);
    if (unseen !== undefined) this.unseenSettled.set(composer, unseen);
    await this.supersede(composer, page, sawWaiting);
    return resend;
  }

  /** The large parts not held here whose blob cannot be read now: they
   *  stay named (a blob refused for a moment is not lost), and the window
   *  sends them again. */
  private async valuesToResend(target: ComposerVersion): Promise<string[]> {
    const resend: string[] = [];
    for (const part of target.parts.values() as Iterable<Part>) {
      if (part.blob && part.value === undefined && !await this.blobReadable(part)) resend.push(part.key);
    }

    return resend;
  }

  /** `base` with the window's changes; what IndexedDB holds after each
   *  decides what the copies agree on (`synced`): the change itself when it
   *  took it, nothing known when it holds a value the profile never heard of
   *  or the version is not the record's, otherwise what they agreed before. */
  private changed(base: ComposerVersion, writes: readonly ComposerDraftWrite[], record: ComposerVersion | null | undefined, notRecord: boolean): ComposerVersion {
    const parts = new Map<string, Part>([...base.parts].map(([key, part]) => [key, notRecord ? { ...part, synced: undefined } : part]));
    // The parts the version shown lacks are emptied, IndexedDB's not known: the record's, and those of the version shown when the record did not hold it.
    const lacking = notRecord ? [...record?.parts.keys() ?? [], ...this.unsettled.get(base.composer)?.parts.keys() ?? []] : [];
    for (const key of lacking) if (!parts.has(key)) parts.set(key, { key, deleted: true });
    for (const write of writes) {
      const removed = "remove" in write;
      const encoded = removed ? undefined : encodeValue(write.value);
      if (write.browser === "committed") {
        if (removed) parts.delete(write.key);
        else parts.set(write.key, { key: write.key, value: write.value, hash: encoded?.hash, synced: encoded?.hash, encoded: encoded?.text });
        continue;
      }
      const agreed = record?.parts.get(write.key);
      const unknown = write.browser === "unknown" || !this.browserKnown || notRecord || record === undefined || this.notAgreed.has(write.key);
      const synced = unknown ? undefined : agreed ? agreed.synced : null;
      if (!removed) parts.set(write.key, { key: write.key, value: write.value, hash: encoded?.hash, synced, encoded: encoded?.text });
      else if (synced === null) parts.delete(write.key);
      else parts.set(write.key, { key: write.key, deleted: true, synced });
    }
    for (const part of parts.values()) if (!part.deleted && part.encoded !== undefined && isLarge(part.encoded)) part.blob = true;

    return { composer: base.composer, parts };
  }

  /** The load's changes of a composer's record (the version shown). */
  private async applyOps(composer: string, ops: readonly DraftFileOp[]): Promise<boolean> {
    const current = await this.readRecord(composer);
    if (current === UNREADABLE) return false;
    const parts = new Map<string, Part>(current?.parts ?? []);
    for (const op of ops) {
      if ("remove" in op) parts.delete(op.key);
      else if (op.deleted) parts.set(op.key, { key: op.key, deleted: true, ...(op.synced === undefined ? {} : { synced: op.synced }) });
      else {
        const encoded = encodeValue(op.value);
        parts.set(op.key, { key: op.key, value: op.value, hash: encoded.hash, encoded: encoded.text, blob: isLarge(encoded.text) ? true : undefined, synced: op.synced });
      }
    }

    return this.writeVersion({ composer, parts }).then(() => true, () => false);
  }

  /** Waits in a journal: the whole version, what it replaces, and the
   *  journals of the composer this page saw, which it supersedes; else the
   *  version is kept aside. False: the window tries again. */
  private async wait(target: ComposerVersion, base: string, keep: boolean, page: string | undefined, sawWaiting: boolean): Promise<false> {
    const seenBy = (this.waiting.get(target.composer) ?? []).filter((each) => seenByPage(each, page, sawWaiting));
    // Large values written stay named; one not held here is named too (it cannot go in whole).
    const large = await this.durableBlobs(target);
    for (const part of target.parts.values() as Iterable<Part>) if (part.blob && part.value === undefined) large.add(part.key);
    const extra = { base, keep, ...(page === undefined ? {} : { page }), supersedes: seenBy.map((each) => path.basename(each.file)) };
    this.journalSequence += 1;
    const name = journalName(this.journalSequence);
    let text: string | undefined;
    try {
      text = versionText(target, (part) => large.has(part.key), extra);
    } catch {
      text = undefined;
    }
    for (const dir of text === undefined ? [] : [path.join(this.dir, JOURNALS_DIR), path.join(path.dirname(this.dir), ASIDE_DIR)]) {
      if (!await this.writeAtomically(path.join(dir, name), text as string).then(() => true, () => false)) continue;
      const body: JournalBody = { composer: target.composer, parts: storedParts(target, large), ...extra };
      const left = (this.waiting.get(target.composer) ?? []).filter((each) => !seenBy.includes(each));
      this.waiting.set(target.composer, [...left, { file: path.join(dir, name), body, shownTo: new Set() }]);
      for (const each of seenBy) await this.remove(each.file).catch(() => undefined);
      return false;
    }
    await this.keepVersion(target, "window");
    return false;
  }

  /** The composer's large parts whose blob is on disk: named in a journal; the others go in it whole. */
  private async durableBlobs(version: ComposerVersion): Promise<Set<string>> {
    const durable = new Set<string>();
    for (const part of version.parts.values() as Iterable<Part>) {
      if (part.blob && await this.blobReadable(part)) durable.add(part.key);
    }
    return durable;
  }

  /** A change of the composer was written: the journals this page saw are
   *  made by it; one another page left is kept aside whole first. */
  private async supersede(composer: string, page: string | undefined, sawWaiting: boolean): Promise<void> {
    const left: Waiting[] = [];
    for (const each of this.waiting.get(composer) ?? []) {
      const seen = seenByPage(each, page, sawWaiting);
      const version = seen ? undefined : await this.loadVersion(each.body).catch(() => undefined);
      if (!seen && (!version || !await this.keepVersion(version, "journal"))) {
        left.push(each);
        continue;
      }
      await this.remove(each.file).catch(() => left.push(each));
    }
    if (left.length > 0) this.waiting.set(composer, left);
    else this.waiting.delete(composer);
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

  /** `conflicts`, then the folder next to the drafts' one. */
  private asideDirs(): string[] {
    return [path.join(this.dir, CONFLICTS_DIR), path.join(path.dirname(this.dir), ASIDE_DIR)];
  }

  /** The composer's record: null for none. Read again only when it changed
   *  since this run last read or wrote it; large values are not read. */
  private async readRecord(composer: string): Promise<ComposerVersion | null | typeof UNREADABLE> {
    const file = path.join(this.recordsDir, recordName(composer));
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : UNREADABLE));
    if (info === UNREADABLE) return UNREADABLE;
    if (info === null) {
      this.cache.set(composer, { version: null, size: 0, mtimeMs: 0, ino: 0 });
      return null;
    }
    const known = this.cache.get(composer);
    let version = known?.version && known.size === info.size && known.mtimeMs === info.mtimeMs && known.ino === info.ino ? known.version : undefined;
    if (!version) {
      const text = await readFile(file, "utf8").catch(() => undefined);
      const parsed = text === undefined ? undefined : parseParts(text);
      version = parsed?.composer === composer ? { composer, parts: new Map(parsed.parts.map((part) => [part.key, part])) } : undefined;
    }
    if (!version || !await this.blobsReadable(version)) {
      // Read again next time; the large values it named stay named meanwhile.
      if (known?.version) this.cache.set(composer, { version: known.version, size: -1, mtimeMs: -1, ino: -1 });
      else this.cache.delete(composer);
      return UNREADABLE;
    }
    this.cache.set(composer, { version, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino });
    return version;
  }

  /** Whether every large value of the version is in its blob. */
  private async blobsReadable(version: ComposerVersion): Promise<boolean> {
    for (const part of version.parts.values() as Iterable<Part>) if (part.blob && !await this.blobReadable(part)) return false;
    return true;
  }

  /** Whether a large value's blob holds it (the value its name says): read whole once, then only looked at while the file stays the same. */
  private async blobReadable(part: DraftRecord): Promise<boolean> {
    const hash = part.hash as string;
    const identity = await stat(path.join(this.blobsDir, blobName(hash))).then(fileIdentity, () => undefined);
    if (identity !== undefined && this.validBlobs.get(hash) === identity) return true;

    return await this.readBlob(part) !== undefined;
  }

  /** A large value read whole from its blob; remembered as checked only when the file stayed the same through the read. */
  private async readBlob(part: DraftRecord): Promise<{ value: unknown } | undefined> {
    const hash = part.hash as string;
    const file = path.join(this.blobsDir, blobName(hash));
    this.validBlobs.delete(hash);
    const before = await stat(file).then(fileIdentity, () => undefined);
    const blob = await readFile(file, "utf8").then((text) => blobOf(text, part), () => undefined);
    const after = blob && before !== undefined ? await stat(file).then(fileIdentity, () => undefined) : undefined;
    if (after !== undefined && after === before) this.validBlobs.set(hash, after);

    return blob;
  }

  /** A record's or journal's version with every value read. */
  private async loadVersion(parsed: ParsedParts): Promise<ComposerVersion> {
    const parts = new Map<string, Part>();
    for (const part of parsed.parts) {
      if (!part.blob) {
        parts.set(part.key, part);
        continue;
      }
      const blob = await this.readBlob(part);
      if (!blob) throw new Error("A draft's value could not be read.");
      parts.set(part.key, { ...part, value: blob.value });
    }
    return { composer: parsed.composer, parts };
  }

  /** Writes the large values not written yet, then the record. A large
   *  value not held here (the window's version names it) stays named even
   *  when its blob cannot be read now: the window is asked to send it again. */
  private async writeVersion(version: ComposerVersion): Promise<void> {
    for (const part of version.parts.values() as Iterable<Part>) {
      if (!part.blob || part.value === undefined || await this.blobReadable(part)) continue;
      await this.writeAtomically(path.join(this.blobsDir, blobName(part.hash as string)), blobText(part.encoded ?? JSON.stringify(draftToJson(part.value))));
    }
    const file = path.join(this.recordsDir, recordName(version.composer));
    await this.writeAtomically(file, versionText(version, (part) => (part as Part).blob === true));
    const info = await stat(file).catch(() => undefined);
    const kept: ComposerVersion = { composer: version.composer, parts: new Map([...version.parts].map(([key, part]) => [key, lean(part as Part)])) };
    // Not looked at: read again next time, its large values still named meanwhile.
    this.cache.set(version.composer, { version: kept, size: info?.size ?? -1, mtimeMs: info?.mtimeMs ?? -1, ino: info?.ino ?? -1 });
  }

  /** The composers' versions kept aside, and those that could not be (sideId). */
  private async keepSides(sides: readonly DraftSide[]): Promise<{ kept: Set<string>; notKept: Set<string> }> {
    const kept = new Set<string>();
    const notKept = new Set<string>();
    for (const side of sides) {
      const version = { composer: side.composer, parts: new Map(side.parts.map((part) => [part.key, part])) };
      (await this.keepVersion(version, side.source) ? kept : notKept).add(sideId(side.composer, side.source));
    }
    return { kept, notKept };
  }

  /** Keeps a composer's version aside whole, once: a list of its parts, its
   *  large values linked from their blobs (or written) next to it; in
   *  `conflicts`, else next to the drafts' folder. */
  private async keepVersion(version: ComposerVersion, source: string): Promise<boolean> {
    if (!hasValues(version)) return true;
    const name = manifestName(version.composer, source, version);
    for (const dir of this.asideDirs()) if (await this.keptIn(dir, name, version) || await this.keepIn(dir, name, version, source)) return true;

    return false;
  }

  /** Whether `dir` keeps the version already: its list names every part, and each value there is that part's (checked, never trusted by name). */
  private async keptIn(dir: string, name: string, version: ComposerVersion): Promise<boolean> {
    const listed = await readFile(path.join(dir, name), "utf8").then((text) => (JSON.parse(text) as { parts?: unknown }).parts).catch(() => undefined);
    if (!Array.isArray(listed)) return false;
    for (const part of [...version.parts.values()].filter((each) => !each.deleted)) {
      const entry = (listed as Array<{ key?: unknown; hash?: unknown; file?: unknown; value?: unknown } | null>).find((each) => each?.key === part.key && each?.hash === part.hash);
      const file = `${ASIDE_BLOB_PREFIX}${blobName(part.hash as string)}`;
      const text = entry?.file === undefined ? JSON.stringify({ value: entry?.value }) : entry.file === file ? await readFile(path.join(dir, file), "utf8").catch(() => "") : "";
      if (!entry || !blobOf(text, part)) return false;
    }

    return true;
  }

  private async keepIn(dir: string, name: string, version: ComposerVersion, source: string): Promise<boolean> {
    try {
      await refuseWhenDataGone(this.dir, { folderOnly: true });
      await mkdir(dir, { recursive: true });
      const parts: unknown[] = [];
      for (const part of [...version.parts.values() as Iterable<Part>].filter((each) => !each.deleted)) {
        const encoded = part.blob || part.value === undefined ? undefined : part.encoded ?? JSON.stringify(draftToJson(part.value));
        if (encoded !== undefined && !isLarge(encoded)) {
          parts.push({ key: part.key, hash: part.hash, value: draftToJson(part.value) });
          continue;
        }
        const file = `${ASIDE_BLOB_PREFIX}${blobName(part.hash as string)}`;
        if (!await this.placeBlob(path.join(dir, file), part, encoded)) throw new Error("A draft's value could not be kept aside.");
        parts.push({ key: part.key, hash: part.hash, file });
      }
      await this.writeAtomically(path.join(dir, name), JSON.stringify({ composer: version.composer, source, parts }));
      return true;
    } catch {
      return false;
    }
  }

  /** Makes `target`, a large value's copy kept aside, hold that value: as it
   *  is when it does, else linked from its blob when that holds it, else
   *  written from the value held here. False when nothing here holds it. */
  private async placeBlob(target: string, part: Part, encoded?: string): Promise<boolean> {
    const holds = (): Promise<boolean> => readFile(target, "utf8").then((text) => blobOf(text, part) !== undefined, () => false);
    if (await holds()) return true;
    if (await this.blobReadable(part)) {
      const source = path.join(this.blobsDir, blobName(part.hash as string));
      await this.linkOver(source, target).catch(() => this.copyAtomically(source, target)).catch(() => undefined);
      if (await holds()) return true;
    }
    if (part.value === undefined) return false;
    await this.writeAtomically(target, blobText(encoded ?? JSON.stringify(draftToJson(part.value))));

    return true;
  }

  /** The versions an Electron 31 window moved to rows of their own
   *  (draftAsideKey: a version's parts share an id), each kept aside here
   *  whole; returns the rows kept. */
  private async keepBrowserAside(rows: readonly ComposerDraftEntry[]): Promise<string[]> {
    const versions = new Map<string, ComposerDraftEntry[]>();
    for (const row of rows) {
      const version = `${asideIdOf(row.key)}\u0000${draftComposer(asideDraftOf(row.key) as string)}`;
      versions.set(version, [...versions.get(version) ?? [], row]);
    }
    const kept: string[] = [];
    for (const group of versions.values()) {
      const parts = group.map(({ key, value }): [string, Part] => {
        const encoded = encodeValue(value);
        return [asideDraftOf(key) as string, { key: asideDraftOf(key) as string, value, hash: encoded.hash, encoded: encoded.text }];
      });
      if (await this.keepVersion({ composer: draftComposer(parts[0][0]), parts: new Map(parts) }, "indexeddb")) kept.push(...group.map(({ key }) => key));
    }

    return kept;
  }

  /** Before the first read or write of a run: beta.2's files become records,
   *  half-written files go, and the waiting journals are made, oldest first
   *  (those a later one of their page supersedes are dropped). A journal is
   *  made while its record is still what it was based on; one a later change
   *  overtook is kept aside whole. A journal that cannot be made waits (and
   *  is shown); one that cannot be read is tried again before the next
   *  change. Throws when the folders cannot be listed. */
  private async recover(): Promise<void> {
    if (this.recovered) return;
    const migrated = await migratePartFiles({
      dir: this.dir,
      record: (composer) => this.readRecord(composer),
      replace: (version, read) => this.replaceRecord(version, read),
      keep: (version, source) => this.keepVersion(version, source),
      moveAside: (file) => this.moveAside(file),
      remove: (file) => this.remove(file)
    });
    const dirs = [path.join(this.dir, JOURNALS_DIR), path.join(path.dirname(this.dir), ASIDE_DIR)];
    const listed: string[] = [];
    // A folder next to the drafts' one that cannot be listed holds journals not read yet.
    let unread = false;
    const asideUnlisted = (error: NodeJS.ErrnoException): string[] => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") unread = true;
      return [];
    };
    for (const dir of [...dirs, this.recordsDir, this.blobsDir]) {
      const names = await readdir(dir).catch(dir === dirs[1] ? asideUnlisted : missingAsEmpty);
      listed.push(...names.map((name) => path.join(dir, name)));
    }
    for (const file of listed.filter((each) => each.endsWith(".tmp"))) await this.remove(file).catch(() => undefined);
    const journals = listed.filter((file) => dirs.includes(path.dirname(file)) && isJournalName(path.basename(file)))
      .sort((a, b) => (path.basename(a) < path.basename(b) ? -1 : 1));
    const bodies: Array<{ file: string; body: JournalBody }> = [];
    for (const file of journals) {
      const text = await readFile(file, "utf8").catch(() => undefined);
      const body = text === undefined ? undefined : parseJournal(text);
      if (text === undefined) unread = true;
      else if (!body) await this.moveAsideWithBlobs(file).catch(() => { unread = true; });
      else bodies.push({ file, body });
    }
    const superseded = new Set(bodies.flatMap(({ body }) => body.supersedes));
    const shownTo = new Map([...this.waiting.values()].flat().map((each) => [each.file, each.shownTo]));
    this.waiting.clear();
    for (const { file, body } of bodies) {
      const done = superseded.has(path.basename(file)) || await this.finishJournal(body);
      if (done && await this.remove(file).then(() => true, () => false)) continue;
      if (!done) this.waiting.set(body.composer, [...this.waiting.get(body.composer) ?? [], { file, body, shownTo: shownTo.get(file) ?? new Set() }]);
    }
    this.recovered = migrated && !unread;
  }

  /** Makes a waiting change, or keeps it aside when the record moved on; false when neither could be done. */
  private async finishJournal(body: JournalBody): Promise<boolean> {
    const target = await this.loadVersion(body).catch(() => undefined);
    if (!target) return false;
    // A record that cannot be read is not compared: it is moved aside as it is, and the change made.
    const current = await this.readRecord(body.composer);
    const now = current === UNREADABLE ? UNKNOWN_BASE : signature(current?.parts.values() ?? []);
    // Made already: its values, and its emptied parts (IndexedDB's not known) too.
    const emptiedToo = current !== UNREADABLE && [...target.parts.values()].every((part) => !part.deleted || current?.parts.get(part.key)?.deleted);
    if (now === signature(target.parts.values()) && emptiedToo) return true;
    if (body.base !== UNKNOWN_BASE && current !== UNREADABLE && now !== body.base) return this.keepVersion(target, "journal");
    if (current !== UNREADABLE && current && (body.keep || body.base === UNKNOWN_BASE) && !await this.keepVersion(current, "profile")) return false;
    return this.replaceRecord(target, current).then(() => true, () => false);
  }

  /** Makes the record this version, `read` being the record its caller
   *  decided on: one that could not be read then, or cannot now, is moved
   *  aside first (never replaced because a later read succeeded). */
  private async replaceRecord(version: ComposerVersion, read: ComposerVersion | null | typeof UNREADABLE): Promise<void> {
    const file = path.join(this.recordsDir, recordName(version.composer));
    if (read === UNREADABLE || await this.readRecord(version.composer) === UNREADABLE) {
      await this.moveAsideWithBlobs(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    }
    const parts = new Map<string, Part>();
    for (const [key, part] of version.parts as Map<string, Part>) {
      const encoded = part.deleted || part.blob ? undefined : part.encoded ?? JSON.stringify(draftToJson(part.value));
      parts.set(key, encoded !== undefined && isLarge(encoded) ? { ...part, encoded, blob: true } : part);
    }
    await this.writeVersion({ composer: version.composer, parts });
  }

  /** Into `conflicts`, or next to the drafts' folder when that cannot be made. */
  private async moveAside(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const name = asideName(path.basename(file));
    const [conflicts, aside] = this.asideDirs();
    await mkdir(conflicts, { recursive: true })
      .then(() => rename(file, path.join(conflicts, name)))
      .catch(() => mkdir(aside, { recursive: true }).then(() => rename(file, path.join(aside, name))));
  }

  /** A record or journal moved aside keeps the large values it names: they
   *  are linked next to it first (every blob, when it cannot be read; it
   *  stays when the blobs cannot be listed), so none goes with the blobs
   *  nothing names any more. */
  private async moveAsideWithBlobs(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const parsed = await readFile(file, "utf8").then(parseParts, () => undefined);
    const blobs: Array<{ key?: string; hash?: string }> = parsed ? parsed.parts.filter((part) => part.blob)
      : (await readdir(this.blobsDir).catch(missingAsEmpty)).filter((name) => name.endsWith(".json")).map((name) => ({ hash: name.slice(0, -".json".length) }));
    let failure: unknown;
    for (const dir of this.asideDirs()) {
      try {
        await mkdir(dir, { recursive: true });
        for (const part of blobs) {
          // A copy there already is checked like a kept-aside one; a blob that holds nothing checkable is still linked when nothing is there.
          const target = path.join(dir, `${ASIDE_BLOB_PREFIX}${blobName(part.hash as string)}`);
          if (part.key !== undefined && await this.placeBlob(target, part as Part)) continue;
          await link(path.join(this.blobsDir, blobName(part.hash as string)), target)
            .catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST" && error.code !== "ENOENT") throw error; });
        }
        await rename(file, path.join(dir, asideName(path.basename(file))));
        return;
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  /** Every record with its values (remembered without its large ones).
   *  Throws when the records' folder cannot be listed: that is not an empty one. */
  private async readFiles(): Promise<FilesRead & { unreadableNames: Set<string> }> {
    const names = (await readdir(this.recordsDir).catch(missingAsEmpty)).filter((name) => name.endsWith(".json"));
    const records = new Map<string, DraftRecord>();
    const unreadable = new Set<string>();
    for (let start = 0; start < names.length; start += READS_AT_ONCE) {
      await Promise.all(names.slice(start, start + READS_AT_ONCE).map(async (name) => {
        const file = path.join(this.recordsDir, name);
        const info = await stat(file).catch(() => undefined);
        const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : undefined));
        if (text === null) return;
        const parsed = text === undefined ? undefined : parseParts(text);
        const version = parsed && recordName(parsed.composer) === name ? await this.loadVersion(parsed).catch(() => undefined) : undefined;
        if (!version || !info) {
          unreadable.add(name);
          return;
        }
        const kept = new Map([...version.parts].map(([key, part]) => [key, lean(part as Part)]));
        this.cache.set(version.composer, { version: { composer: version.composer, parts: kept }, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino });
        for (const [key, part] of version.parts) records.set(key, part);
      }));
    }
    const rawState = await readFile(path.join(this.dir, STATE_FILE), "utf8").catch((error: NodeJS.ErrnoException) => (
      error.code === "ENOENT" ? "{}" : undefined
    ));
    const state = rawState === undefined ? undefined : parseState(rawState);
    return {
      records,
      unreadable: (key) => unreadable.has(recordName(draftComposer(key))),
      unreadableNames: unreadable,
      someUnreadable: unreadable.size > 0,
      generation: state?.generation,
      state: state ?? {},
      stateUnreadable: state === undefined
    };
  }

  /** Removes the blobs no record or waiting journal names, written before this run. */
  private async collectBlobs(whole: boolean): Promise<void> {
    if (!whole || !this.recovered) return;
    const named = new Set<string>();
    for (const cached of this.cache.values()) for (const part of cached.version?.parts.values() ?? []) if ((part as Part).blob) named.add(blobName(part.hash as string));
    for (const list of this.waiting.values()) for (const each of list) for (const part of each.body.parts) if (part.blob) named.add(blobName(part.hash as string));
    const names = await readdir(this.blobsDir).catch(() => [] as string[]);
    for (const name of names.filter((each) => each.endsWith(".json") && !named.has(each))) {
      const info = await stat(path.join(this.blobsDir, name)).catch(() => undefined);
      if (info && info.mtimeMs < this.runStart) await this.remove(path.join(this.blobsDir, name)).catch(() => undefined);
    }
  }

  /** Every change checks first that the profile folder is still the one this
   *  run began with: a folder deleted or replaced meanwhile is not touched. */
  private async remove(file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    await rm(file, { force: true });
  }

  /** A hard link to `source` at `file`, replacing what is there. */
  private async linkOver(source: string, file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await link(source, temporary);
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async copyAtomically(source: string, file: string): Promise<void> {
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await copyFile(source, temporary);
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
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

/** A waiting change the page made, or was shown when it saw the composer's saved version. */
function seenByPage(each: Waiting, page: string | undefined, sawWaiting: boolean): boolean {
  return page !== undefined && (each.body.page === page || (sawWaiting && each.shownTo.has(page)));
}

function fileIdentity(info: { size: number; mtimeMs: number; ino: number; isFile(): boolean }): string | undefined {
  return info.isFile() ? `${info.size}:${info.mtimeMs}:${info.ino}` : undefined;
}

/** The blob's value, when it is the one its name says. */
function blobOf(text: string, part: DraftRecord): { value: unknown } | undefined {
  const blob = parseBlob(text, part.key);
  return blob && encodeValue(blob.value).hash === part.hash ? blob : undefined;
}

/** A part as remembered after it is written: a large value not held. */
function lean(part: Part): Part {
  const { encoded: _encoded, ...rest } = part;
  if (!rest.blob) return rest;
  const { value: _value, ...blob } = rest;
  return blob;
}

/** Whether the record already holds the version (values and what the copies agreed). */
function sameRecord(record: ComposerVersion | null, version: ComposerVersion): boolean {
  const parts = record?.parts ?? new Map<string, DraftRecord>();
  if (parts.size !== version.parts.size) return false;
  return [...version.parts].every(([key, part]) => {
    const saved = parts.get(key);
    return saved !== undefined && Boolean(saved.deleted) === Boolean(part.deleted) && saved.hash === part.hash && saved.synced === part.synced;
  });
}

/** A version's parts as a journal names them (large ones by blob when it is on disk). */
function storedParts(version: ComposerVersion, durable: ReadonlySet<string>): JournalBody["parts"] {
  return [...version.parts.values()].map((part) => {
    const synced = part.synced === undefined ? {} : { synced: part.synced };
    if (part.deleted) return { key: part.key, deleted: true as const, ...synced };
    return durable.has(part.key) ? { key: part.key, hash: part.hash, blob: true as const, ...synced } : { key: part.key, hash: part.hash, value: part.value, ...synced };
  });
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

/** The window's page id (ComposerDraftWrite.unseen), or undefined. */
export function parseDraftPage(raw: unknown): string | undefined {
  return typeof raw === "string" && raw !== "" && raw.length <= PAGE_ID_MAX_LENGTH ? raw : undefined;
}

/** What an Electron 31 window read from its IndexedDB, or undefined; one
 *  with a row that is not a draft counts as not read. */
export function parseBrowserDraftSnapshot(raw: unknown): BrowserDraftSnapshot | undefined {
  if (raw === undefined) return undefined;
  const snapshot = raw as { entries?: unknown } | null;
  const entries = Array.isArray(snapshot?.entries) ? snapshot.entries as unknown[] : undefined;
  return entries?.every(validDraft) ? { entries: entries.map(({ key, value }) => ({ key, value })) } : { unreadable: true };
}
