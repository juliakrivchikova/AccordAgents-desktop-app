// Its own file: the data folder is one per process, and the told vanishes of
// databaseFileGuard.test.ts would refuse every write here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseFileGuard, DatabaseVanishedError, noteDataFolder, onDatabaseVanished, refuseWhenDataGone, refuseWhenDataGoneSync } from "./databaseFileGuard";
import { SettingsStore } from "./settings/stored/settingsStore";
import { DEFAULT_PROVIDERS } from "./settings/providers/defaultProviders";
import type { StoredSettings } from "./settings/types";

const settings = (round: number): StoredSettings => ({ settingsVersion: 1, roundLimitDefault: round, providers: DEFAULT_PROVIDERS }) as StoredSettings;

test("the profile folder deleted, away a moment, and made again by something else: writes refused while it is not itself", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "accord-data-folder-"));
  const profile = path.join(root, "profile");
  const settingsPath = path.join(profile, "settings.json");
  const told: string[] = [];
  const stopListening = onDatabaseVanished((error) => { told.push(`${error.how} ${path.basename(error.dbPath)}`); });
  try {
    // A new profile: the folder is not there yet, and the first write makes it.
    noteDataFolder(profile);
    const store = new SettingsStore({ settingsPath });
    await store.writeStored(settings(1));
    assert.equal(existsSync(settingsPath), true);
    await refuseWhenDataGone(settingsPath); // the check after something made it sees it

    // Deleted while the app runs (an uninstaller): no settings.json comes back.
    await rename(profile, `${profile}.away`);
    await assert.rejects(store.writeStored(settings(2)), (error: unknown) =>
      error instanceof DatabaseVanishedError && error.message === "The app's data folder was deleted while the app was running.");
    assert.equal(existsSync(profile), false, "the folder is not made again");
    assert.throws(() => refuseWhenDataGoneSync(path.join(profile, "usage-milestones.json")), DatabaseVanishedError);
    assert.deepEqual(told, ["missing profile"], "told once, as a database file's vanish");

    // Back as itself (a network home away a moment): written again.
    await rename(`${profile}.away`, profile);
    await store.writeStored(settings(3));
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).roundLimitDefault, 3);

    // Deleted, then made again by another writer: not written into. Made
    // while the old folder still exists, so it cannot be given its inode.
    await mkdir(`${profile}.new`);
    await rm(profile, { recursive: true });
    await rename(`${profile}.new`, profile);
    await assert.rejects(store.writeStored(settings(4)), (error: unknown) => error instanceof DatabaseVanishedError && error.how === "replaced");
    assert.equal(existsSync(settingsPath), false, "the made-again folder gets no settings");
    assert.deepEqual(told, ["missing profile", "replaced profile"]);
  } finally {
    stopListening();
    await rm(root, { recursive: true, force: true });
  }
});

test("a database of the profile gone: its writes wait for it, and files outside the profile are not the app's to refuse", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "accord-data-folder-db-"));
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "embedded-server", "hub.sqlite3");
  await mkdir(path.dirname(dbPath), { recursive: true });
  await writeFile(dbPath, "");
  try {
    noteDataFolder(profile);
    const inside = new SettingsStore({ settingsPath: path.join(profile, "settings.json") });
    const outside = new SettingsStore({ settingsPath: path.join(root, "elsewhere", "settings.json") });
    const guard = new DatabaseFileGuard(dbPath);
    await guard.run(async () => undefined);

    await rename(dbPath, `${dbPath}.away`);
    await assert.rejects(guard.run(async () => undefined), DatabaseVanishedError);
    await assert.rejects(inside.writeStored(settings(1)), (error: unknown) =>
      error instanceof DatabaseVanishedError && error.dbPath === dbPath && error.how === "missing");
    assert.throws(() => refuseWhenDataGoneSync(path.join(profile, "usage-milestones.json")), DatabaseVanishedError);
    await outside.writeStored(settings(1));
    assert.equal(existsSync(path.join(root, "elsewhere", "settings.json")), true);

    // The database back as itself: the profile is written again.
    await rename(`${dbPath}.away`, dbPath);
    await guard.run(async () => undefined);
    await inside.writeStored(settings(2));
    refuseWhenDataGoneSync(path.join(profile, "usage-milestones.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the profile's contents deleted with the folder kept: a database not yet read again still stops the writes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "accord-data-folder-contents-"));
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "accordagents.sqlite3");
  const settingsPath = path.join(profile, "settings.json");
  await mkdir(profile, { recursive: true });
  await writeFile(dbPath, "");
  try {
    noteDataFolder(profile);
    await new DatabaseFileGuard(dbPath).run(async () => undefined);
    const store = new SettingsStore({ settingsPath });
    await store.writeStored(settings(1));

    // rm -rf profile/*: the folder is the same, its database is gone, and no
    // store has read it since.
    await rm(dbPath);
    await rm(settingsPath);
    await assert.rejects(store.writeStored(settings(2)), (error: unknown) =>
      error instanceof DatabaseVanishedError && error.dbPath === dbPath && error.how === "missing");
    assert.throws(() => refuseWhenDataGoneSync(path.join(profile, "usage-milestones.json")), DatabaseVanishedError);
    assert.equal(existsSync(settingsPath), false, "no settings.json comes back");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a check begun before a new profile's database was made never counts that database as deleted", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "accord-data-folder-race-"));
  const profile = path.join(root, "profile");
  const dbPath = path.join(profile, "accordagents.sqlite3");
  await mkdir(profile, { recursive: true });
  const fsPromises = require("node:fs/promises") as { stat: typeof import("node:fs/promises").stat };
  const realStat = fsPromises.stat;
  const told: string[] = [];
  const stopListening = onDatabaseVanished((error) => { told.push(path.basename(error.dbPath)); });
  try {
    noteDataFolder(profile);
    await refuseWhenDataGone(path.join(profile, "settings.json"));
    const guard = new DatabaseFileGuard(dbPath);
    await guard.run(async () => undefined); // a new profile: no database yet
    // The folder's next stat answers late, so the write's checks are judged
    // after the database's own first operation made and saw its file.
    let slow = true;
    fsPromises.stat = (async (file: Parameters<typeof realStat>[0], options?: Parameters<typeof realStat>[1]) => {
      const result = await realStat(file, options);
      if (slow && path.resolve(String(file)) === profile) {
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return result;
    }) as typeof realStat;
    const write = refuseWhenDataGone(path.join(profile, "settings.json"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    await writeFile(dbPath, "");
    await guard.run(async () => undefined);
    await write;
    assert.deepEqual(told, [], "nothing told as deleted");
  } finally {
    fsPromises.stat = realStat;
    stopListening();
    await rm(root, { recursive: true, force: true });
  }
});
