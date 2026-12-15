import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ComposerDraftEntry, ComposerDraftOwner, ComposerDraftWrite, StoredComposerDrafts } from "../../shared/types";
import { refuseWhenDataGone } from "./databaseFileGuard";

const OWNER_FILE = "owner";
const OWNERS: readonly ComposerDraftOwner[] = ["indexeddb", "files", "files-importing"];
const KEY_MAX_LENGTH = 1000;

/**
 * The composer's unsent drafts (renderer/app/composer-draft-store.ts), one
 * file per draft under userData/composer-drafts, written whole and renamed
 * into place, one change at a time.
 *
 * Until 1.11.24-beta.1 they lived only in the window's IndexedDB. Electron
 * 45 changes its format and Electron 31 then deletes it, so going back to a
 * stable on 31 wiped every draft (measured on 31.7.7 after 45.7.0,
 * 2026-12-14). Files in the profile are read the same by every Electron.
 * Builds on Electron 31 still keep IndexedDB current as well, because 1.11.23
 * and older read nothing else; the owner file says which copy the build that
 * ran last kept current.
 */
export class ComposerDraftStore {
  private readonly dir: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string, private readonly browserStorePrimary: boolean) {
    this.dir = path.join(userDataPath, "composer-drafts");
  }

  load(): Promise<StoredComposerDrafts> {
    return this.queue(async () => {
      const owner = (await readFile(path.join(this.dir, OWNER_FILE), "utf8").catch(() => "")).trim();
      return {
        drafts: [...(await this.readAll()).values()],
        ...(OWNERS.includes(owner as ComposerDraftOwner) ? { owner: owner as ComposerDraftOwner } : {}),
        browserStorePrimary: this.browserStorePrimary
      };
    });
  }

  /** Each draft is written on its own: one the disk refuses does not take
   *  the others with it. Rejects with the first failure once all are done. */
  write(writes: readonly ComposerDraftWrite[]): Promise<void> {
    return this.queue(async () => {
      const failures: unknown[] = [];
      for (const write of writes) {
        await ("remove" in write ? rm(this.file(write.key), { force: true }) : this.put(write)).catch((error: unknown) => failures.push(error));
      }
      if (failures.length > 0) throw failures[0];
    });
  }

  /** Makes the files exactly `drafts` (the copy the window found current),
   *  except the drafts in `leave` (changed in the window meanwhile, written
   *  by their own writes), then records who owns them. A draft the disk
   *  refuses leaves the owner as it was, so the next start compares again. */
  replaceAll(drafts: readonly ComposerDraftEntry[], owner: ComposerDraftOwner, leave: readonly string[] = []): Promise<void> {
    return this.queue(async () => {
      const kept = await this.readAll();
      const wanted = new Map(drafts.filter((entry) => !leave.includes(entry.key)).map((entry) => [entry.key, entry]));
      for (const key of kept.keys()) {
        if (!wanted.has(key) && !leave.includes(key)) await rm(this.file(key), { force: true });
      }
      for (const entry of wanted.values()) {
        if (JSON.stringify(kept.get(entry.key)?.value) !== JSON.stringify(entry.value)) await this.put(entry);
      }
      await this.writeAtomically(path.join(this.dir, OWNER_FILE), `${owner}\n`);
    });
  }

  setOwner(owner: ComposerDraftOwner): Promise<void> {
    return this.queue(() => this.writeAtomically(path.join(this.dir, OWNER_FILE), `${owner}\n`));
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(work);
    this.chain = next;
    return next;
  }

  private file(key: string): string {
    return path.join(this.dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  }

  private put(entry: ComposerDraftEntry): Promise<void> {
    return this.writeAtomically(this.file(entry.key), JSON.stringify({ key: entry.key, value: entry.value }));
  }

  private async writeAtomically(file: string, text: string): Promise<void> {
    // Kept while the profile is there; a profile deleted while the app runs
    // is not made again by a draft.
    await refuseWhenDataGone(this.dir, { folderOnly: true });
    await mkdir(this.dir, { recursive: true });
    const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temporary, text, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file).catch(async (error: unknown) => {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    });
  }

  private async readAll(): Promise<Map<string, ComposerDraftEntry>> {
    const names = (await readdir(this.dir).catch(() => [] as string[])).filter((name) => name.endsWith(".json"));
    const read = await Promise.all(names.map(async (name): Promise<ComposerDraftEntry | undefined> => {
      try {
        const record = JSON.parse(await readFile(path.join(this.dir, name), "utf8")) as Partial<ComposerDraftEntry>;
        return typeof record.key === "string" && "value" in record ? { key: record.key, value: record.value } : undefined;
      } catch {
        // A file that cannot be read is skipped, not deleted: it may be the User's only copy.
        return undefined;
      }
    }));
    return new Map(read.filter((entry): entry is ComposerDraftEntry => entry !== undefined).map((entry) => [entry.key, entry]));
  }
}

/** The writes the window sent, or an error for anything that is not one. */
export function parseComposerDraftWrites(raw: unknown): ComposerDraftWrite[] {
  if (!Array.isArray(raw)) throw new Error("Invalid composer drafts.");
  return raw.map((item: unknown) => {
    const write = item as Partial<ComposerDraftEntry & { remove: unknown }> | null;
    if (!write || typeof write.key !== "string" || !write.key || write.key.length > KEY_MAX_LENGTH) {
      throw new Error("Invalid composer draft key.");
    }
    if (write.remove === true) return { key: write.key, remove: true };
    if (!("value" in write) || write.value === undefined) throw new Error("A composer draft has no value.");
    return { key: write.key, value: write.value };
  });
}

/** Whole drafts (values only), as the window found them current. */
export function parseComposerDraftEntries(raw: unknown): ComposerDraftEntry[] {
  return parseComposerDraftWrites(raw).filter((write): write is ComposerDraftEntry => !("remove" in write));
}

export function parseComposerDraftKeys(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((key) => typeof key === "string")) throw new Error("Invalid composer draft keys.");
  return raw;
}

export function parseComposerDraftOwner(raw: unknown): ComposerDraftOwner {
  if (!OWNERS.includes(raw as ComposerDraftOwner)) throw new Error("Invalid composer drafts owner.");
  return raw as ComposerDraftOwner;
}

/** Electron 31 is the IndexedDB 1.11.23 and older read; a newer one may change its format. */
export function browserStoreIsPrimary(electronVersion: string): boolean {
  return electronVersion.split(".")[0] === "31";
}
