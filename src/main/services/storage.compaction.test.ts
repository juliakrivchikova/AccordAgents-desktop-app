import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StorageService } from "./storage";
import { compactionDue } from "./storage/database/compaction";
import { storageParts } from "./storage/test/storageParts";
import { resolveSqliteExecutable } from "./sqliteCli";

const SQLITE_EXECUTABLE = resolveSqliteExecutable({ appPath: process.cwd() });
const ATTEMPT_META_KEY = "storage.compaction.attemptedAt";
/** The free space a file keeps for its next writes, in 4 KB pages. */
const RESERVE_PAGES = 4096;

function sqlite(dbPath: string, sql: string): string {
  return execFileSync(SQLITE_EXECUTABLE, ["-batch", dbPath], { input: sql, encoding: "utf8" }).trim();
}

function fileLayout(dbPath: string): { autoVacuum: number; freePages: number } {
  const [autoVacuum, freePages] = sqlite(dbPath, "pragma auto_vacuum;\npragma freelist_count;\n").split("\n").map(Number);
  return { autoVacuum, freePages };
}

/** Fills a table with about 4 KB per row and deletes all but `kept` rows. */
function fillAndDelete(dbPath: string, rows: number, kept = 0): void {
  sqlite(dbPath, `
    create table if not exists filler (id integer primary key, body blob);
    with recursive n(i) as (select 1 union all select i + 1 from n where i < ${rows})
      insert into filler (body) select randomblob(4000) from n;
    delete from filler where id > (select min(id) from filler) + ${kept - 1};
  `);
}

/** A file made the way every file was before compaction: it keeps the pages
 *  of deleted rows forever. */
async function oldFile(): Promise<{ directory: string; dbPath: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-compaction-"));
  const dbPath = path.join(directory, "accordagents.sqlite3");
  sqlite(dbPath, "pragma auto_vacuum = none;\npragma journal_mode = wal;\n");
  fillAndDelete(dbPath, 10_000, 3);
  return { directory, dbPath };
}

async function fileBytes(dbPath: string): Promise<number> {
  return (await stat(dbPath)).size;
}

test("a file that kept freed pages is compacted once by the process that keeps it open, never by a one-off command, and keeps its rows", async () => {
  const { directory, dbPath } = await oldFile();
  const storage = new StorageService({ dbPath, sqliteExecutable: SQLITE_EXECUTABLE });
  try {
    const before = await fileBytes(dbPath);
    await storage.init();
    assert.equal(fileLayout(dbPath).autoVacuum, 0, "a one-off command's start leaves the file as it is");

    await storage.keepFileCompact();

    assert.deepEqual(fileLayout(dbPath), { autoVacuum: 2, freePages: 0 });
    assert.ok(await fileBytes(dbPath) < before / 10, `the file stayed ${await fileBytes(dbPath)} bytes of ${before}`);
    assert.equal(sqlite(dbPath, "select count(*) from filler;"), "3");
    assert.equal(sqlite(dbPath, `select count(*) from schema_meta where key = '${ATTEMPT_META_KEY}';`), "0");
  } finally {
    storage.stopKeepingFileCompact();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a compaction that did not finish is tried again only after a week", async () => {
  const { directory, dbPath } = await oldFile();
  try {
    sqlite(dbPath, `
      create table schema_meta (key text primary key, value text not null);
      insert into schema_meta values ('${ATTEMPT_META_KEY}', '${new Date(Date.now() - 60_000).toISOString()}');
    `);
    const first = new StorageService({ dbPath, sqliteExecutable: SQLITE_EXECUTABLE });
    await first.keepFileCompact();
    first.stopKeepingFileCompact();
    assert.equal(fileLayout(dbPath).autoVacuum, 0, "a start right after a failed attempt does not try again");

    sqlite(dbPath, `update schema_meta set value = '${new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString()}' where key = '${ATTEMPT_META_KEY}';`);
    const later = new StorageService({ dbPath, sqliteExecutable: SQLITE_EXECUTABLE });
    await later.keepFileCompact();
    later.stopKeepingFileCompact();
    assert.deepEqual(fileLayout(dbPath), { autoVacuum: 2, freePages: 0 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a new file gives the pages of deleted rows back, keeping a reserve", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "accordagents-storage-compaction-"));
  const dbPath = path.join(directory, "accordagents.sqlite3");
  const storage = new StorageService({ dbPath, sqliteExecutable: SQLITE_EXECUTABLE });
  try {
    await storage.keepFileCompact();
    assert.equal(fileLayout(dbPath).autoVacuum, 2);
    fillAndDelete(dbPath, 10_000);
    const freed = fileLayout(dbPath).freePages;
    assert.ok(freed > 2 * RESERVE_PAGES, `only ${freed} pages were freed`);
    const before = await fileBytes(dbPath);

    const returned = await storageParts(storage).compaction.returnFreePages();

    assert.equal(returned, freed - RESERVE_PAGES);
    assert.equal(fileLayout(dbPath).freePages, RESERVE_PAGES);
    sqlite(dbPath, "pragma wal_checkpoint(truncate);");
    assert.ok(await fileBytes(dbPath) < before, "the file did not shrink");
    assert.equal(await storageParts(storage).compaction.returnFreePages(), 0, "the reserve stays");
  } finally {
    storage.stopKeepingFileCompact();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a file holding more than a start may copy is left as it is; a failed attempt waits a week", () => {
  const page = 4096;
  const old = (megabytes: number) => ({ autoVacuum: 0, pageSize: page, pageCount: megabytes * 256 + 1000, freePages: 1000 });
  const now = Date.parse("2026-12-05T10:00:00.000Z");
  assert.equal(compactionDue(old(260), undefined, now), true);
  assert.equal(compactionDue(old(1024), undefined, now), true);
  assert.equal(compactionDue(old(1025), undefined, now), false);
  assert.equal(compactionDue(old(260), "2026-11-30T10:00:00.000Z", now), false);
  assert.equal(compactionDue(old(260), "2026-11-27T10:00:00.000Z", now), true);
  assert.equal(compactionDue({ ...old(260), autoVacuum: 2 }, undefined, now), false);
});
