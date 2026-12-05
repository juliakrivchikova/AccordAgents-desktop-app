// Its own file: the data folder is one per process, and the told vanishes of
// databaseFileGuard.test.ts would refuse every write here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { anyDatabaseVanished, DatabaseVanishedError, noteDataFolder, onDatabaseVanished, refuseWhenDataGone, refuseWhenDataGoneSync } from "./databaseFileGuard";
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
    await refuseWhenDataGone(settingsPath); // the folder is noted now

    // Deleted while the app runs (an uninstaller): no settings.json comes back.
    await rename(profile, `${profile}.away`);
    await assert.rejects(store.writeStored(settings(2)), DatabaseVanishedError);
    assert.equal(existsSync(profile), false, "the folder is not made again");
    assert.throws(() => refuseWhenDataGoneSync(path.join(profile, "usage-milestones.json")), DatabaseVanishedError);
    assert.equal(anyDatabaseVanished(), true);
    assert.deepEqual(told, ["missing profile"], "told once, as a database file's vanish");

    // Back as itself (a network home away a moment): written again.
    await rename(`${profile}.away`, profile);
    await store.writeStored(settings(3));
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).roundLimitDefault, 3);
    assert.equal(anyDatabaseVanished(), false);

    // Deleted, then made again by another writer: not written into.
    await rm(profile, { recursive: true });
    await mkdir(profile);
    await assert.rejects(store.writeStored(settings(4)), (error: unknown) => error instanceof DatabaseVanishedError && error.how === "replaced");
    assert.equal(existsSync(settingsPath), false, "the made-again folder gets no settings");
    assert.deepEqual(told, ["missing profile", "replaced profile"]);
  } finally {
    stopListening();
    await rm(root, { recursive: true, force: true });
  }
});
