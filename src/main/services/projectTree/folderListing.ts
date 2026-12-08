import type { Dirent } from "node:fs";
import { readdir, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { compareProjectTreeEntries } from "../../../shared/projectTree";
import type { ProjectTreeEntry, ProjectTreeListError } from "../../../shared/types";
import { isPathInside } from "../repoFile";

/** Never shown: git's own folder (VS Code's default `files.exclude`). */
const HIDDEN_NAMES = new Set([".git"]);

/** A folder of the project that now leads outside it (replaced by a link since it was opened). */
export class FolderOutsideProjectError extends Error {
  constructor() {
    super("That folder is outside the project.");
  }
}

/**
 * One folder of the project, sorted. Where it leads is checked on every read,
 * not only when it is opened: a folder replaced by a link to one outside the
 * project is refused, and the checked path is what is read.
 * Only links are looked at past `readdir`, all at once.
 */
export async function readFolderEntries(absoluteDir: string, rootRealPath: string): Promise<ProjectTreeEntry[]> {
  const dirRealPath = await realpath(absoluteDir);
  if (!isPathInside(rootRealPath, dirRealPath)) throw new FolderOutsideProjectError();
  const dirents = await readdir(dirRealPath, { withFileTypes: true });
  const entries = await Promise.all(
    dirents
      .filter((dirent) => !HIDDEN_NAMES.has(dirent.name))
      .map((dirent) => entryFor(dirRealPath, rootRealPath, dirent))
  );
  return entries.sort(compareProjectTreeEntries);
}

async function entryFor(dirRealPath: string, rootRealPath: string, dirent: Dirent): Promise<ProjectTreeEntry> {
  const name = dirent.name;
  if (dirent.isDirectory()) return { name, kind: "dir" };
  if (!dirent.isSymbolicLink()) return { name, kind: "file" };
  const linkPath = path.join(dirRealPath, name);
  const target = await readlink(linkPath).catch(() => undefined);
  const withTarget = target === undefined ? {} : { target };
  const real = await realpath(linkPath).catch(() => undefined);
  const info = real ? await stat(real).catch(() => undefined) : undefined;
  if (!real || !info) return { name, kind: "broken-link", ...withTarget };
  if (!info.isDirectory()) return { name, kind: "file-link", ...withTarget };
  if (!isPathInside(rootRealPath, real)) return { name, kind: "outside-link", ...withTarget };
  // A link to the folder it is in, or to one above it, would open forever.
  if (isPathInside(real, dirRealPath)) return { name, kind: "loop-link", ...withTarget };
  return { name, kind: "dir-link", ...withTarget };
}

/** Why a folder could not be read, as the row shows it. */
export function folderReadError(error: unknown): { error: ProjectTreeListError; message: string } {
  if (error instanceof FolderOutsideProjectError) return { error: "outside", message: error.message };
  const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case "ENOENT":
      return { error: "not-found", message: "This folder is no longer there." };
    case "EACCES":
    case "EPERM":
      return { error: "permission", message: "Cannot open: permission denied." };
    case "ENOTDIR":
      return { error: "not-a-folder", message: "This is not a folder." };
    default:
      return { error: "not-found", message: `Cannot open: ${error instanceof Error ? error.message : String(error)}` };
  }
}
