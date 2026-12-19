import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { runCommand } from "../command";
import { isMirrorEntrySkipped } from "../remoteMirrorSync";
import { tarArchive } from "../tarArchive";
import { collectEntries, gitIndexModes } from "./entries";

/** A project as it is now, in one file on this computer, sent to a machine
 *  piece by piece (shared/machineProjectCopy.ts). */
export interface ProjectSnapshot {
  copyId: string;
  file: string;
  bytes: number;
  sha256: string;
  /** A Windows computer whose git writes CRLF (machineProjectCopy.ts). */
  lineEndsFromGit: boolean;
}

/** Room left on this computer's disk beside the snapshot. */
const SPACE_RESERVE_BYTES = 256 * 1024 * 1024;
/** A snapshot left by a copy that never finished is swept after a day. */
const STALE_MS = 24 * 60 * 60_000;

/**
 * Writes the snapshot of `localPath`: what the copy over rsync carried (the
 * working tree with `.git`, uncommitted and untracked files, modes and links,
 * the same excludes), as one tar file in `folder`. On Windows, which keeps no
 * modes, the modes and line ends are the ones its copy over SSH gave.
 */
export async function writeProjectSnapshot(localPath: string, folder: string, signal?: AbortSignal,
  onProgress?: (percent: number) => void): Promise<ProjectSnapshot> {
  const root = path.resolve(localPath);
  if (!(await stat(root)).isDirectory()) throw new Error(`${root} is not a folder.`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await sweepStale(folder);
  const windows = process.platform === "win32";
  const index = await gitIndexModes(root, signal);
  const { entries, totalBytes } = await collectEntries(root, isMirrorEntrySkipped, windows ? index : { ...index, tracked: new Set() }, signal, !windows);
  const space = await statfs(folder);
  const needed = totalBytes + entries.length * 1024 + SPACE_RESERVE_BYTES;
  if (space.bavail * space.bsize < needed) {
    throw new Error(`This computer needs about ${gib(needed)} free to copy the project and has ${gib(space.bavail * space.bsize)}. Free some space and try again.`);
  }
  const copyId = randomUUID();
  const file = path.join(folder, `${copyId}.tar`);
  const hash = createHash("sha256");
  let bytes = 0;
  let read = 0;
  let shown = -1;
  const counting = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    }
  });
  try {
    await pipeline(tarArchive(root, entries, (count) => {
      read += count;
      const percent = totalBytes ? Math.min(99, Math.floor(read / totalBytes * 100)) : 0;
      if (percent !== shown) { shown = percent; onProgress?.(percent); }
    }), counting, createWriteStream(file, { mode: 0o600 }), { signal });
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  }
  return { copyId, file, bytes, sha256: hash.digest("hex"), lineEndsFromGit: windows && await autocrlf(root) };
}

async function autocrlf(root: string): Promise<boolean> {
  try {
    return (await runCommand("git", ["-C", root, "config", "--type=bool", "--get", "core.autocrlf"], { timeoutMs: 10_000 })).stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function sweepStale(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!name.endsWith(".tar")) continue;
    const file = path.join(folder, name);
    const stats = await stat(file).catch(() => undefined);
    if (stats && Date.now() - stats.mtimeMs > STALE_MS) await rm(file, { force: true });
  }
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
