import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** The folders a file a member names to an app tool may be in: the chat's
 *  project folder on this host and the temporary folder, where a member's
 *  own command writes. */
async function allowedRoots(repoPath: string | undefined): Promise<string[]> {
  const candidates = [repoPath, tmpdir(), "/tmp"].filter((item): item is string => Boolean(item && item.trim()));
  const roots: string[] = [];
  for (const candidate of candidates) {
    const resolved = await realpath(candidate).catch(() => undefined);
    if (resolved && !roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

/** A path as Git Bash on Windows names it (`/tmp/a.png`, `/c/app/a.png`), where a
 *  member's own command wrote the file, as Windows does. */
function fromGitBash(file: string): string {
  if (process.platform !== "win32") return file;
  return file.replace(/^\/tmp(?=\/)/, () => tmpdir()).replace(/^\/([A-Za-z])(?=\/)/, "$1:");
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** The file, resolved (links followed) and checked: inside the project
 *  folder or the temporary folder. */
export async function resolveMemberFile(fromFile: string, repoPath: string | undefined): Promise<string> {
  const file = fromGitBash(fromFile);
  const named = path.isAbsolute(file) ? file : repoPath ? path.join(repoPath, fromFile) : "";
  if (!named) throw new Error("This chat has no project folder: name the file by its absolute path in the temporary folder.");
  let resolved: string;
  try {
    resolved = await realpath(named);
  } catch {
    throw new Error(`There is no file ${fromFile}.`);
  }
  const roots = await allowedRoots(repoPath);
  if (!roots.some((root) => inside(root, resolved))) {
    throw new Error("The file must be in your project folder or the temporary folder.");
  }
  return resolved;
}

/** Opened without following a link and without waiting for a writer (a
 *  pipe would hold the read forever). */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The bytes of a resolved file, at most `maxBytes`. Only a file the
 *  member's own command could have written for this: a regular file of this
 *  computer's user with no other name (a hard link would let a file outside
 *  the allowed folders through), still at the checked path once open. */
export async function readMemberFile(file: string, repoPath: string | undefined, maxBytes: number, tooLong: string): Promise<Buffer> {
  const handle = await open(file, OPEN_FLAGS).catch(() => {
    throw new Error("The file cannot be read.");
  });
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("fromFile is not a regular file.");
    if (stats.nlink !== 1) throw new Error("The file has another name (a hard link): write it into a new file.");
    if (typeof process.getuid === "function" && stats.uid !== process.getuid()) throw new Error("The file belongs to another user of this computer.");
    const named = await stat(file).catch(() => undefined);
    if (!named || named.ino !== stats.ino || named.dev !== stats.dev || await resolveMemberFile(file, repoPath).catch(() => "") !== file) {
      throw new Error("The file changed while it was read: write it into a new file.");
    }
    if (stats.size > maxBytes) throw new Error(tooLong);
    const buffer = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(buffer, 0, stats.size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
}
