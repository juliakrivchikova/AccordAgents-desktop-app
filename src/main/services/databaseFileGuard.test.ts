import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BackgroundFailureSeries } from "./backgroundFailures";
import { DatabaseFileGuard, DatabaseVanishedError, isDatabaseVanished, onDatabaseVanished, stillVanished } from "./databaseFileGuard";
import { SqliteSession } from "./sqliteSession";
import { ArtifactStore } from "./artifactStore";
import { NativeProcessRegistry } from "./nativeProcessRegistry";
import { StorageService } from "./storage";

async function tempDir(name: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), `accord-vanished-${name}-`));
}

test("a new database file may be created; once it existed, its absence stops every operation and nothing is re-created", async () => {
  const root = await tempDir("file");
  const dbPath = path.join(root, "profile", "accordagents.sqlite3");
  await mkdir(path.dirname(dbPath), { recursive: true });
  const db = new SqliteSession("sqlite3", dbPath, 1000);
  try {
    await db.run("create table kept(id integer);", 5000);
    assert.deepEqual(await db.rows("select count(*) as n from kept;", 5000), [{ n: 0 }]);
    await rm(dbPath);
    const error = await db.rows("select count(*) as n from kept;", 5000).then(() => undefined, (failure: unknown) => failure);
    assert.ok(error instanceof DatabaseVanishedError, `expected DatabaseVanishedError, got ${String(error)}`);
    assert.equal(error.how, "missing");
    assert.match(String(error.stack), /databaseFileGuard/, "it keeps the frames of the check that found the file gone");
    assert.equal(existsSync(dbPath), false, "no empty database is made where the file was");
    await assert.rejects(db.run("create table kept(id integer);", 5000), DatabaseVanishedError);
    assert.equal(existsSync(dbPath), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the profile folder deleted and made again by something else: the empty file in its place is refused", async () => {
  const root = await tempDir("folder");
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "accordagents.sqlite3");
  await mkdir(profile, { recursive: true });
  const db = new SqliteSession("sqlite3", dbPath, 1000);
  try {
    await db.run("create table hub_client_state(key text primary key, value text not null);", 5000);
    // Made while the old file still exists, so it cannot be given its inode.
    const other = path.join(root, "other.sqlite3");
    await writeFile(other, "");
    await rm(profile, { recursive: true });
    // What recreates the folder on a real computer: the error reporter's own
    // files, the debug log, another store opening the same path.
    await mkdir(path.join(profile, "sentry"), { recursive: true });
    await rename(other, dbPath);
    const error = await db.rows("select value from hub_client_state;", 5000).then(() => undefined, (failure: unknown) => failure);
    assert.ok(error instanceof DatabaseVanishedError);
    assert.equal(error.how, "replaced");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a file moved away while an operation runs is caught after it, with the operation's failure as the cause", async () => {
  const root = await tempDir("during");
  const dbPath = path.join(root, "accordagents.sqlite3");
  const guard = new DatabaseFileGuard(dbPath);
  try {
    await writeFile(dbPath, "");
    const failure = new Error("no such table: hub_client_state");
    const error = await guard.run(async () => {
      await rename(dbPath, `${dbPath}.moved`);
      throw failure;
    }).then(() => undefined, (caught: unknown) => caught);
    assert.ok(error instanceof DatabaseVanishedError);
    assert.equal((error as Error).cause, failure);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a new profile's first operation records the file it made: deleted right after, the next operation is refused before it runs", async () => {
  const root = await tempDir("first");
  const dbPath = path.join(root, "accordagents.sqlite3");
  const guard = new DatabaseFileGuard(dbPath);
  try {
    assert.equal(await guard.run(async () => { await writeFile(dbPath, ""); return "made"; }), "made");
    await rm(dbPath);
    let ran = false;
    await assert.rejects(guard.run(async () => { ran = true; }), DatabaseVanishedError);
    assert.equal(ran, false, "nothing runs against a path whose file went");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an operation that succeeded is never failed by what happened after it; the next one is refused", async () => {
  const root = await tempDir("after-success");
  const dbPath = path.join(root, "native-processes.sqlite3");
  const first = new DatabaseFileGuard(dbPath);
  const other = new DatabaseFileGuard(dbPath);
  try {
    // A new profile: while this operation runs, another store records the
    // file it made, and the file goes before this one's own look after it.
    const result = await first.run(async () => {
      await writeFile(dbPath, "");
      await other.run(async () => undefined);
      await rm(dbPath);
      return "started";
    });
    assert.equal(result, "started");
    await assert.rejects(first.run(async () => "again"), DatabaseVanishedError);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a file away a moment and back as the same file is used again, and a later vanish is told again", async () => {
  const root = await tempDir("back");
  const dbPath = path.join(root, "accordagents.sqlite3");
  const away = path.join(root, "away.sqlite3");
  const guard = new DatabaseFileGuard(dbPath);
  const heard: string[] = [];
  const stop = onDatabaseVanished((error) => { if (error.dbPath === dbPath) heard.push(error.how); });
  try {
    await guard.run(async () => { await writeFile(dbPath, "kept"); });
    await rename(dbPath, away);
    await assert.rejects(guard.run(async () => undefined), DatabaseVanishedError);
    assert.equal(await stillVanished(dbPath), true);
    await rename(away, dbPath);
    assert.equal(await stillVanished(dbPath), false, "back as the same file");
    assert.equal(await guard.run(async () => "used again"), "used again");
    await rename(dbPath, away);
    await assert.rejects(guard.run(async () => undefined), DatabaseVanishedError);
    assert.deepEqual(heard, ["missing", "missing"]);
  } finally {
    stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("the listener hears of a vanished file once, however many operations fail after it", async () => {
  const root = await tempDir("listener");
  const dbPath = path.join(root, "accordagents.sqlite3");
  const db = new SqliteSession("sqlite3", dbPath, 1000);
  const heard: DatabaseVanishedError[] = [];
  const stop = onDatabaseVanished((error) => { heard.push(error); });
  try {
    await db.run("create table t(x);", 5000);
    await rm(dbPath);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await assert.rejects(db.run("select * from t;", 5000), DatabaseVanishedError);
    }
    assert.equal(heard.length, 1);
    assert.equal(heard[0].dbPath, dbPath);
  } finally {
    stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("the documents store refuses a deleted database too, and does not make an empty one", async () => {
  const root = await tempDir("artifacts");
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "accordagents.sqlite3");
  const store = new ArtifactStore(dbPath, "sqlite3");
  try {
    await store.init();
    await rm(profile, { recursive: true });
    await mkdir(profile, { recursive: true });
    const error = await store.listByConversation("c1").then(() => undefined, (failure: unknown) => failure);
    assert.ok(isDatabaseVanished(error), `expected a vanished database, got ${String(error)}`);
    assert.equal(existsSync(dbPath), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a store that first opens after the database went makes neither the file nor its folder again", async () => {
  const root = await tempDir("late");
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "accordagents.sqlite3");
  await mkdir(profile, { recursive: true });
  const db = new SqliteSession("sqlite3", dbPath, 1000);
  try {
    await db.run("create table kept(id integer);", 5000);
    await rm(profile, { recursive: true });
    // The documents store opens on its first use; the native registry is made
    // again by each new guardian session.
    await assert.rejects(new ArtifactStore(dbPath, "sqlite3").init(), DatabaseVanishedError);
    assert.equal(existsSync(profile), false, "the documents store does not make the profile folder again");
    const registryPath = path.join(profile, "native-processes.sqlite3");
    const registry = new NativeProcessRegistry(registryPath);
    await mkdir(profile, { recursive: true });
    await registry.makeFolder(0o700);
    await registry.init();
    await rm(profile, { recursive: true });
    await assert.rejects(new NativeProcessRegistry(registryPath).makeFolder(0o700), DatabaseVanishedError);
    assert.equal(existsSync(profile), false, "a new registry session does not make the folder again");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a background loop failing on a vanished database is never reported", () => {
  const reports: string[] = [];
  const series = new BackgroundFailureSeries({ report: (area) => { reports.push(area); } });
  const vanished = new DatabaseVanishedError("/x/accordagents.sqlite3", "missing");
  for (let attempt = 0; attempt < 5; attempt += 1) series.failed("server-feed", vanished);
  for (let attempt = 0; attempt < 5; attempt += 1) series.failed("server-ops-send", new Error("wrapped", { cause: vanished }));
  assert.deepEqual(reports, []);
  for (let attempt = 0; attempt < 3; attempt += 1) series.failed("server-feed", new Error("no such table: hub_client_state"));
  assert.deepEqual(reports, ["server-feed"], "any other failure is still reported");
});

test("on a new profile the legacy clean-up clears the device's old places through the table's own store", async () => {
  const root = await tempDir("legacy");
  const storage = new StorageService({ dbPath: path.join(root, "accordagents.sqlite3"), sqliteExecutable: "sqlite3" });
  try {
    await storage.init();
    const before = await storage.sqlExecutor().queryJson<{ name: string }>("select name from sqlite_master where name = 'hub_client_state';");
    assert.deepEqual(before, [], "a new profile has no hub_client_state before HubStorage sets it up");
    const result = await storage.dropLegacyEventTables({ keepBodies: false });
    assert.equal(result.done, true);
    await storage.hub().setClientState("pulled-hub-seq", "12");
    await storage.hub().setClientState("feed-cursor-kept", "40");
    await storage.dropLegacyEventTables({ keepBodies: false });
    assert.equal(await storage.hub().clientState("pulled-hub-seq"), undefined);
    assert.equal(await storage.hub().clientState("feed-cursor-kept"), "40");
  } finally { await rm(root, { recursive: true, force: true }); }
});
