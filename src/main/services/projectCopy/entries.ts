import { lstat, readdir, readlink, stat } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "../command";
import type { TarEntry } from "../tarArchive";

/** Which entries are left out: (folder relative to the root, name, is it a folder). */
export type EntrySkip = (relativeDir: string, name: string, isDirectory: boolean) => boolean;

/** Windows keeps no POSIX modes. A file is executable when git records it so
 *  (or, elsewhere, when its own mode says so); everything else is 644/755, and
 *  the archive marks scripts by their "#!". A script git does not track goes
 *  with LF; the ones it tracks get their line ends from it on the machine.
 *  Entries deleted while the walk runs are left out, as rsync leaves them. */
export async function collectEntries(
  root: string,
  skip: EntrySkip | undefined,
  index: GitIndexModes,
  signal: AbortSignal | undefined,
  /** The modes as they are on disk, as rsync -a copies them (not on Windows,
   *  which keeps none): no script rules, no line ends changed. */
  exactModes = false
): Promise<{ entries: TarEntry[]; totalBytes: number }> {
  const rootStats = await stat(root);
  const entries: TarEntry[] = [{ path: "", kind: "directory", mode: exactModes ? rootStats.mode & 0o7777 : 0o755, mtimeMs: rootStats.mtimeMs }];
  let totalBytes = 0;
  const walk = async (relativeDir: string): Promise<void> => {
    signal?.throwIfAborted();
    const absoluteDir = relativeDir ? path.join(root, ...relativeDir.split("/")) : root;
    const names = (await walkStep(relativeDir, () => readdir(absoluteDir)) ?? []).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const stats = await Promise.all(names.map((name) => walkStep(`${relativeDir}/${name}`, () => lstat(path.join(absoluteDir, name)))));
    for (const [position, name] of names.entries()) {
      const entryStats = stats[position];
      if (!entryStats || skip?.(relativeDir, name, entryStats.isDirectory())) continue;
      const relative = relativeDir ? `${relativeDir}/${name}` : name;
      if (entryStats.isSymbolicLink()) {
        const linkTarget = await walkStep(relative, () => readlink(path.join(absoluteDir, name)));
        if (linkTarget === undefined) continue;
        entries.push({ path: relative, kind: "symlink", mode: 0o777, mtimeMs: entryStats.mtimeMs, linkTarget: linkTarget.replace(/\\/g, "/") });
      } else if (entryStats.isDirectory()) {
        entries.push({ path: relative, kind: "directory", mode: exactModes ? entryStats.mode & 0o7777 : 0o755, mtimeMs: entryStats.mtimeMs });
        await walk(relative);
      } else if (entryStats.isFile()) {
        const executable = index.executables.has(relative) || (entryStats.mode & 0o111) !== 0;
        entries.push(exactModes
          ? { path: relative, kind: "file", mode: entryStats.mode & 0o7777, mtimeMs: entryStats.mtimeMs, size: entryStats.size, exactMode: true }
          : {
            path: relative, kind: "file", mode: executable ? 0o755 : 0o644, mtimeMs: entryStats.mtimeMs, size: entryStats.size,
            scriptToLf: !index.tracked.has(relative)
          });
        totalBytes += entryStats.size;
      }
    }
  };
  await walk("");
  return { entries, totalBytes };
}

/** One look at the disk during the walk: nothing for an entry deleted since
 *  it was listed, a plain sentence for one this computer will not show. */
export async function walkStep<T>(relative: string, step: () => Promise<T>): Promise<T | undefined> {
  try {
    return await step();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "EPERM" || code === "EACCES") {
      throw new Error(`Could not copy ${relative.replace(/^\//, "") || "the project"}: this computer does not allow reading it.`, { cause: error });
    }
    throw error;
  }
}

export interface GitIndexModes {
  tracked: ReadonlySet<string>;
  executables: ReadonlySet<string>;
}

/** The paths git tracks and those it records as executable ("<mode> <object>
 *  <stage>\t<path>"), relative to `localDir` (a repository or a folder in
 *  one, submodules included), read as the listing arrives. */
export async function gitIndexModes(localDir: string, signal: AbortSignal | undefined): Promise<GitIndexModes> {
  const tracked = new Set<string>();
  const executables = new Set<string>();
  let partial = "";
  try {
    await runCommand("git", ["-C", localDir, "ls-files", "--recurse-submodules", "--stage", "-z"], {
      timeoutMs: 60_000,
      signal,
      maxOutputChars: 1,
      onStdout: (chunk) => {
        const records = `${partial}${chunk}`.split("\0");
        partial = records.pop() ?? "";
        for (const record of records) {
          const file = record.slice(record.indexOf("\t") + 1);
          tracked.add(file);
          if (record.startsWith("100755 ")) executables.add(file);
        }
      }
    });
  } catch {
    return { tracked: new Set(), executables: new Set() };
  }
  return { tracked, executables };
}
