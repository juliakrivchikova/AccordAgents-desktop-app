import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ArtifactStore } from "./artifactStore";
import {
  BundledSqliteInstallationError,
  DAMAGED_SQLITE_INSTALLATION_MESSAGE,
  MACOS_SQLITE_EXECUTABLE,
  resolveSqliteExecutable,
  validateSqliteExecutable
} from "./sqliteCli";

test("resolveSqliteExecutable takes the system's sqlite3 on macOS and the one on PATH on Linux", () => {
  assert.equal(resolveSqliteExecutable({ platform: "darwin", arch: "arm64" }), MACOS_SQLITE_EXECUTABLE);
  assert.equal(resolveSqliteExecutable({ platform: "linux", arch: "x64" }), "sqlite3");
});

// Sentry ACCORDAGENTS-DESKTOP-N: PATH changes once the login shell is read, so
// a `sqlite3` looked up on PATH made the documents' tables with one binary (one
// that skipped its whole input and exited 0) and read them with another.
test("on macOS the documents' tables are made and read by one sqlite3 whatever PATH holds",
  { skip: process.platform !== "darwin" }, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "accordagents-sqlite-path-"));
    const savedPath = process.env.PATH;
    t.after(async () => {
      process.env.PATH = savedPath;
      await rm(dir, { recursive: true, force: true });
    });
    // A sqlite3 first on PATH that reads its input and runs none of it, as
    // macOS's 3.54 and Homebrew's 3.53 did with `-bail` and an SQL `-cmd`.
    const skipping = path.join(dir, "bin");
    await mkdir(skipping);
    await writeFile(path.join(skipping, "sqlite3"), "#!/bin/sh\ncat >/dev/null\nexit 0\n");
    await chmod(path.join(skipping, "sqlite3"), 0o755);
    const original = "/usr/bin:/bin:/usr/sbin:/sbin";

    const read = async (executable: string, dbFile: string): Promise<number> => {
      const store = new ArtifactStore(path.join(dir, dbFile), executable);
      process.env.PATH = `${skipping}:${original}`;
      try {
        await store.init();
      } finally {
        process.env.PATH = original;
      }
      return (await store.listByConversation("chat-1")).length;
    };

    await assert.rejects(read("sqlite3", "looked-up.sqlite3"), /no such table: artifacts/);
    assert.equal(await read(resolveSqliteExecutable(), "system.sqlite3"), 0);
  });

test("resolveSqliteExecutable resolves the unpackaged Windows runtime", () => {
  const appPath = "C:\\work\\AccordAgents";
  const expected = path.join(appPath, "assets", "sqlite", "win32-x64", "sqlite3.exe");

  assert.equal(resolveSqliteExecutable({
    platform: "win32",
    arch: "x64",
    appPath
  }), expected);
});

test("resolveSqliteExecutable resolves the packaged Windows runtime", () => {
  const resourcesPath = "C:\\Program Files\\AccordAgents\\resources";
  const expected = path.join(resourcesPath, "sqlite", "win32-x64", "sqlite3.exe");

  assert.equal(resolveSqliteExecutable({
    platform: "win32",
    arch: "x64",
    resourcesPath,
    isPackaged: true
  }), expected);
});

test("resolveSqliteExecutable does not inspect the bundle during module initialization", () => {
  assert.equal(
    resolveSqliteExecutable({ platform: "win32", arch: "arm64", appPath: "C:\\work\\AccordAgents" }),
    path.join("C:\\work\\AccordAgents", "assets", "sqlite", "win32-arm64", "sqlite3.exe")
  );
});

test("validateSqliteExecutable ignores the external macOS sqlite3 command", async () => {
  await validateSqliteExecutable({ executable: MACOS_SQLITE_EXECUTABLE, platform: "darwin", arch: "arm64" });
});

test("validateSqliteExecutable reports a missing Windows bundle as a damaged installation", async () => {
  await assert.rejects(
    validateSqliteExecutable({
      executable: path.join(tmpdir(), "accordagents-missing-sqlite3.exe"),
      platform: "win32",
      arch: "x64"
    }),
    (error: unknown) =>
      error instanceof BundledSqliteInstallationError &&
      error.message.includes(DAMAGED_SQLITE_INSTALLATION_MESSAGE)
  );
});

test("validateSqliteExecutable reports a damaged Windows bundle and recommends reinstalling", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "accordagents-damaged-sqlite-"));
  const executable = path.join(root, "sqlite3.exe");
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(executable, "not sqlite");

  await assert.rejects(
    validateSqliteExecutable({ executable, platform: "win32", arch: "x64" }),
    (error: unknown) =>
      error instanceof BundledSqliteInstallationError &&
      /missing or damaged/.test(error.message) &&
      /Reinstall AccordAgents/.test(error.message)
  );
});
