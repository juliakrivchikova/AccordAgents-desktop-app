import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
/** The last commit of `beta` with the phone app in plain JS. */
const LAST_COMMIT = "5d6132847fec25a4d07da4ec374b63bcd13e07c7";

/**
 * The phone app before the one in React, built from the repository's history.
 * What it leaves on a phone, a page of it that is still open and the way back
 * to it are tested with the app itself. `root` is the built site; `remove()`
 * takes it off the disk.
 */
export async function buildOldPhoneApp() {
  const checkout = await mkdtemp(path.join(tmpdir(), "aa-old-phone-app-"));
  const sources = execFileSync("git", ["archive", LAST_COMMIT, "src/mobile", "src/shared", "src/renderer/assets", "scripts/build-mobile-shell.mjs"], { cwd: repoRoot, maxBuffer: 256 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-", "-C", checkout], { input: sources });
  await symlink(path.join(repoRoot, "node_modules"), path.join(checkout, "node_modules"), "junction");
  execFileSync(process.execPath, ["scripts/build-mobile-shell.mjs"], { cwd: checkout });
  return { root: path.join(checkout, "dist/mobile"), remove: () => rm(checkout, { recursive: true, force: true }) };
}
