import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/** A CLI's own newest records say the format it writes now, whatever its
 *  version: a session is written into its files only while they show the
 *  format its adapter writes (decisions-for-review.md item 6). */

/** The files `accept` takes, `depth` folders below `folder`, last written first (or last made first, where the file system keeps that). */
export async function newestFiles(folder: string, depth: number, accept: (name: string) => boolean, order: "written" | "made" = "written"): Promise<string[]> {
  const files = await filesBelow(folder, depth, accept);
  const dated = await Promise.all(files.map(async (file) => {
    const info = await stat(file).catch(() => undefined);
    return { file, time: (order === "made" ? info?.birthtimeMs || info?.mtimeMs : info?.mtimeMs) ?? 0 };
  }));
  return dated.sort((a, b) => b.time - a.time).map((item) => item.file);
}

async function filesBelow(folder: string, depth: number, accept: (name: string) => boolean): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  if (depth === 0) return entries.filter((entry) => entry.isFile() && accept(entry.name)).map((entry) => path.join(folder, entry.name));
  const nested = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => filesBelow(path.join(folder, entry.name), depth - 1, accept)));
  return nested.flat();
}
