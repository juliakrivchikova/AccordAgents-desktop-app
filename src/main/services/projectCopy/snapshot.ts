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
  file: string;
  bytes: number;
  sha256: string;
  /** A Windows computer whose git writes CRLF (machineProjectCopy.ts). */
  lineEndsFromGit: boolean;
}

/** Room left on this computer's disk beside the snapshot. */
const SPACE_RESERVE_BYTES = 256 * 1024 * 1024;
/** The snapshots copies of this app are sending now. */
const sending = new Set<string>();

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
  await sweepProjectSnapshots(folder);
  const windows = process.platform === "win32";
  const index = await gitIndexModes(root, signal);
  const { entries, totalBytes } = await collectEntries(root, isMirrorEntrySkipped, windows ? index : { ...index, tracked: new Set() }, signal, !windows);
  const space = await statfs(folder);
  const needed = totalBytes + entries.length * 1024 + SPACE_RESERVE_BYTES;
  if (space.bavail * space.bsize < needed) {
    throw new Error(`This computer needs about ${gib(needed)} free to copy the project and has ${gib(space.bavail * space.bsize)}. Free some space and try again.`);
  }
  const file = path.join(folder, `${randomUUID()}.tar`);
  sending.add(file);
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
    return { file, bytes, sha256: hash.digest("hex"), lineEndsFromGit: windows && await autocrlf(root) };
  } catch (error) {
    await removeProjectSnapshot(file);
    throw error;
  }
}

/** The snapshot was sent, or its copy ended. */
export async function removeProjectSnapshot(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => undefined);
  sending.delete(file);
}

/**
 * Removes the snapshots no copy of this app is sending: ones left when the
 * app quit or stopped in the middle of a copy (the folder is this profile's
 * own). Run as the app starts and before each snapshot.
 */
export async function sweepProjectSnapshots(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    const file = path.join(folder, name);
    if (name.endsWith(".tar") && !sending.has(file)) await rm(file, { force: true }).catch(() => undefined);
  }
}

async function autocrlf(root: string): Promise<boolean> {
  try {
    return (await runCommand("git", ["-C", root, "config", "--type=bool", "--get", "core.autocrlf"], { timeoutMs: 10_000 })).stdout.trim() === "true";
  } catch {
    return false;
  }
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
