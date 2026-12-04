import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SQLITE_MIGRATION_TIMEOUT_MS } from "../constants";
import { sqlString } from "./sqlText";
import type { StorageModules } from "../modules";
import type { StorageDependencies } from "../dependencies";

/** `pragma auto_vacuum` of a file that gives its free pages back to the disk
 *  on `pragma incremental_vacuum`. */
const INCREMENTAL = 2;
/** The most data a compaction copies: a few seconds' pause at a start (about
 *  3 s for 260 MB on the User's computer). A larger file is left as it is. */
const MOST_COMPACTED_BYTES = 1024 * 1024 * 1024;
/** Free space a file keeps for its next writes: less is not given back. */
const FREE_BYTES_KEPT = 16 * 1024 * 1024;
/** Pages given back by one step, one short write (16 MB in about 60 ms). */
const PAGES_PER_STEP = 4096;
const STEP_PAUSE_MS = 100;
/** The first pass waits for the start's own work. */
const FIRST_PASS_DELAY_MS = 60_000;
const PASS_INTERVAL_MS = 60 * 60_000;
/** A compaction that did not finish is not tried again before this: a
 *  database that cannot be compacted does not hold every start. */
const RETRY_AFTER_MS = 7 * 24 * 60 * 60_000;
const DISK_MARGIN_BYTES = 64 * 1024 * 1024;
const ATTEMPT_META_KEY = "storage.compaction.attemptedAt";

export interface DatabaseFileStats {
  autoVacuum: number;
  pageSize: number;
  pageCount: number;
  freePages: number;
}

function liveBytes(stats: DatabaseFileStats): number {
  return (stats.pageCount - stats.freePages) * stats.pageSize;
}

/** A file that keeps freed pages forever (made before it was set to give
 *  them back) is compacted once, unless it holds too much to copy at a
 *  start; one whose last attempt failed waits a week. */
export function compactionDue(stats: DatabaseFileStats, lastAttempt: string | undefined, now: number): boolean {
  if (stats.autoVacuum === INCREMENTAL || stats.pageCount === 0 || liveBytes(stats) > MOST_COMPACTED_BYTES) return false;
  const attempted = lastAttempt ? Date.parse(lastAttempt) : Number.NaN;
  return Number.isNaN(attempted) || now - attempted >= RETRY_AFTER_MS;
}

/** How many free pages the next step gives back. */
export function freePagesToReturn(stats: DatabaseFileStats): number {
  if (stats.autoVacuum !== INCREMENTAL) return 0;
  const surplus = stats.freePages - Math.floor(FREE_BYTES_KEPT / stats.pageSize);
  return surplus > 0 ? Math.min(surplus, PAGES_PER_STEP) : 0;
}

/**
 * Gives the disk back the space of deleted data. SQLite keeps a deleted
 * row's pages in the file for reuse, so without this the file only grows
 * (on the User's computer it reached 4.4 GB around 260 MB of data). Only
 * the process that keeps the database open (the app, the server, a
 * machine's runtime) does it, never a one-off command started beside it: a
 * file made before this is compacted once as that process starts, which
 * also sets it to give pages back (a new file is made that way, Schema);
 * then the free pages beyond a small reserve go back in short steps.
 */
export class Compaction {
  private passes?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private readonly storage: Pick<StorageModules, "schema" | "sqlite">,
    private readonly deps: Pick<StorageDependencies, "dbPath">
  ) {}

  /** Compacts the file once if it needs it, then gives free pages back
   *  while the process runs. A compaction that fails leaves the file as it
   *  was; reads go on meanwhile, writes wait for it. */
  async keepCompact(): Promise<void> {
    await this.storage.schema.init();
    await this.compactOnce();
    this.stopped = false;
    if (!this.passes) this.schedulePass(FIRST_PASS_DELAY_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.passes) clearTimeout(this.passes);
    this.passes = undefined;
  }

  /** One pass: steps, each its own short write, until only the reserve is
   *  left (or a step gives nothing back). Returns how many pages went back. */
  async returnFreePages(): Promise<number> {
    let returned = 0;
    let before = await this.fileStats();
    for (;;) {
      const pages = freePagesToReturn(before);
      if (pages === 0 || this.stopped) return returned;
      await this.storage.sqlite.runSql(`pragma incremental_vacuum(${pages});`);
      const after = await this.fileStats();
      if (after.freePages >= before.freePages) return returned;
      returned += before.freePages - after.freePages;
      before = after;
      await new Promise((resolve) => setTimeout(resolve, STEP_PAUSE_MS));
    }
  }

  private async compactOnce(): Promise<void> {
    try {
      const stats = await this.fileStats();
      if (!compactionDue(stats, await this.storage.sqlite.getSchemaMeta(ATTEMPT_META_KEY), Date.now())) {
        if (stats.autoVacuum !== INCREMENTAL && liveBytes(stats) > MOST_COMPACTED_BYTES) {
          console.warn(`[StorageService] Database not compacted: it holds ${megabytes(liveBytes(stats))}, too much to copy at a start.`);
        }
        return;
      }
      // VACUUM copies the data into a temporary file, then into the file's log.
      const short = await this.diskShortOf([
        [path.dirname(this.deps.dbPath), liveBytes(stats) + DISK_MARGIN_BYTES],
        [process.env.SQLITE_TMPDIR || tmpdir(), liveBytes(stats) + DISK_MARGIN_BYTES]
      ]);
      if (short) {
        console.warn(`[StorageService] Database not compacted: ${short}.`);
        return;
      }
      await this.storage.sqlite.setSchemaMeta(ATTEMPT_META_KEY, new Date().toISOString());
      const started = Date.now();
      await this.storage.sqlite.runSql("pragma auto_vacuum = incremental; vacuum;", SQLITE_MIGRATION_TIMEOUT_MS);
      await this.storage.sqlite.runSql(`delete from schema_meta where key = ${sqlString(ATTEMPT_META_KEY)};`);
      // The log the copy went through is emptied; a reader still in it only
      // leaves it for the next checkpoint.
      await this.storage.sqlite.runSql("pragma wal_checkpoint(truncate);").catch(() => undefined);
      const after = await this.fileStats();
      console.info(`[StorageService] Database compacted from ${megabytes(stats.pageCount * stats.pageSize)} to ${
        megabytes(after.pageCount * after.pageSize)} in ${Date.now() - started} ms.`);
    } catch (error) {
      console.warn(`[StorageService] Database not compacted: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The first place without the room asked, said as a reason. A disk that
   *  cannot be read is not held against it. */
  private async diskShortOf(places: Array<[string, number]>): Promise<string | undefined> {
    for (const [place, needed] of places) {
      const available = await statfs(place).then((disk) => disk.bavail * disk.bsize, () => undefined);
      if (available !== undefined && available < needed) return `it needs ${megabytes(needed)} free in ${place}, ${megabytes(available)} is`;
    }
    return undefined;
  }

  private schedulePass(delayMs: number): void {
    this.passes = setTimeout(() => {
      void this.returnFreePages()
        .catch((error: unknown) => console.warn(`[StorageService] Free space not given back: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => {
          if (!this.stopped) this.schedulePass(PASS_INTERVAL_MS);
        });
    }, delayMs);
    this.passes.unref?.();
  }

  private async fileStats(): Promise<DatabaseFileStats> {
    const [stats] = await this.storage.sqlite.queryJson<DatabaseFileStats>(
      `select a.auto_vacuum as autoVacuum, s.page_size as pageSize, c.page_count as pageCount, f.freelist_count as freePages
       from pragma_auto_vacuum a, pragma_page_size s, pragma_page_count c, pragma_freelist_count f;`
    );
    if (!stats) throw new Error("SQLite did not say how the file is laid out.");
    return stats;
  }
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}
