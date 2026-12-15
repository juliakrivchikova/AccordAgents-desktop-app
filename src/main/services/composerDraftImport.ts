import { createHash, randomBytes } from "node:crypto";
import { cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebContentsView, type WebContents } from "electron";
import type { ComposerDraftEntry } from "../../shared/types";
import { DRAFT_GENERATION_KEY, DRAFT_GENERATION_ROW, draftFromJson, UNDEFINED_MARK } from "../../shared/composerDraftCodec";
import type { BrowserDraftCopy, BrowserDraftImporter } from "./composerDrafts";
import { refuseWhenDataGone } from "./databaseFileGuard";

const ORIGIN_FOLDERS = ["file__0.indexeddb.leveldb", "file__0.indexeddb.blob"];
const PARTITION_PREFIX = "composer-drafts-import-";
const READ_TIMEOUT_MS = 15_000;
/** One page of rows sent from the page at a time: the drafts together may be
 *  longer than the longest string V8 makes. */
const PAGE_CHARS = 64 * 1024 * 1024;

/** Reads the drafts store of the window's IndexedDB in the page and keeps
 *  its rows there (`drafts`); returns how many. */
const READ_SCRIPT = `(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("accordagents-composer-drafts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    if (!db.objectStoreNames.contains("drafts")) return (globalThis.drafts = []).length;
    const store = db.transaction("drafts", "readonly").objectStore("drafts");
    const get = (request) => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const [keys, values] = await Promise.all([get(store.getAllKeys()), get(store.getAll())]);
    const generation = (key) => Array.isArray(key) && key.length === 1 && key[0] === ${JSON.stringify(DRAFT_GENERATION_ROW[0])};
    globalThis.drafts = keys.flatMap((key, index) => typeof key === "string" ? [[key, values[index]]]
      : generation(key) ? [[${JSON.stringify(DRAFT_GENERATION_KEY)}, values[index]]] : []);
    return globalThis.drafts.length;
  } finally {
    db.close();
  }
})()`;

/** The rows from `start` as JSON, each value with `undefined` kept
 *  (shared/composerDraftCodec.ts), about PAGE_CHARS long, and where the next
 *  page starts. */
function pageScript(start: number): string {
  return `(() => {
  const mark = ${JSON.stringify(UNDEFINED_MARK)};
  const toJson = (value) => value === undefined ? { [mark]: true }
    : Array.isArray(value) ? value.map(toJson)
    : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJson(item)]))
    : value;
  const parts = [];
  let size = 0;
  let next = ${start};
  while (next < globalThis.drafts.length && size < ${PAGE_CHARS}) {
    const [key, value] = globalThis.drafts[next++];
    parts.push(JSON.stringify({ key, value: toJson(value) }));
    size += parts[parts.length - 1].length;
  }
  return { next, text: "[" + parts.join(",") + "]" };
})()`;
}

/**
 * For a build on a newer Electron than 31: reads the drafts 1.11.23 and
 * older kept in the window's IndexedDB without ever opening that IndexedDB.
 * Opening it would change its format in place, and Electron 31 then deletes
 * it (the drafts of a return to 1.11.23 with it). The IndexedDB folders are
 * copied into a session of their own, read there by a page with no window,
 * and the copy is dropped. Unchanged since the last copy (same files, sizes
 * and times), it is not read again.
 */
export function createBrowserDraftImporter(storagePath: () => string): BrowserDraftImporter {
  const made = new Set<string>();
  return async (lastStamp) => {
    const source = path.join(storagePath(), "IndexedDB");
    const partitions = path.join(storagePath(), "Partitions");
    await refuseWhenDataGone(partitions, { folderOnly: true });
    await removeOldCopies(partitions, made);
    const stamp = await folderStamp(source);
    if (stamp === lastStamp) return { stamp };
    if (stamp === EMPTY_STAMP) return { stamp, entries: [] };
    const name = `${PARTITION_PREFIX}${randomBytes(6).toString("hex")}`;
    made.add(name);
    const copy = path.join(partitions, name);
    await refuseWhenDataGone(copy, { folderOnly: true });
    await mkdir(path.join(copy, "IndexedDB"), { recursive: true });
    for (const folder of ORIGIN_FOLDERS) {
      await cp(path.join(source, folder), path.join(copy, "IndexedDB", folder), { recursive: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    const page = path.join(copy, "drafts-import.html");
    await refuseWhenDataGone(copy, { folderOnly: true });
    await writeFile(page, "<!doctype html><title>drafts</title>");
    return readCopy(name, page, stamp);
  };
}

async function readCopy(partition: string, page: string, stamp: string): Promise<BrowserDraftCopy> {
  const view = new WebContentsView({ webPreferences: { partition: `persist:${partition}`, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("IndexedDB drafts read timed out.")), READ_TIMEOUT_MS); });
    const read = readPages(view.webContents, page);
    read.catch(() => undefined);
    return { stamp, entries: await Promise.race([read, timeout]) };
  } finally {
    clearTimeout(timer);
    view.webContents.close();
  }
}

async function readPages(contents: WebContents, page: string): Promise<ComposerDraftEntry[]> {
  await contents.loadFile(page);
  const count = await contents.executeJavaScript(READ_SCRIPT) as number;
  const entries: ComposerDraftEntry[] = [];
  for (let start = 0; start < count;) {
    const page = await contents.executeJavaScript(pageScript(start)) as { next: number; text: string };
    for (const row of JSON.parse(page.text) as ComposerDraftEntry[]) entries.push({ key: row.key, value: draftFromJson(row.value) });
    start = page.next;
  }
  return entries;
}

const EMPTY_STAMP = "none";

/** What the IndexedDB folders hold, by name, size and time of each file.
 *  Throws when a folder or file is there but cannot be read: that is not an
 *  empty IndexedDB. */
async function folderStamp(source: string): Promise<string> {
  const lines: string[] = [];
  for (const folder of ORIGIN_FOLDERS) {
    const files = await readdir(path.join(source, folder), { recursive: true }).catch(missingAs([] as string[]));
    for (const file of files) {
      const info = await stat(path.join(source, folder, file)).catch(missingAs(undefined));
      if (info?.isFile()) lines.push(`${folder}/${file}:${info.size}:${info.mtimeMs}`);
    }
  }
  return lines.length === 0 ? EMPTY_STAMP : createHash("sha256").update(lines.sort().join("\n")).digest("hex");
}

function missingAs<T>(value: T): (error: NodeJS.ErrnoException) => T {
  return (error) => {
    if (error.code === "ENOENT") return value;
    throw error;
  };
}

/** Removes the copies earlier runs left (a build on Electron 31 too, which
 *  makes none); one made by this run may still be open. */
export async function removeDraftImportCopies(storagePath: string, made: ReadonlySet<string> = new Set()): Promise<void> {
  const partitions = path.join(storagePath, "Partitions");
  await refuseWhenDataGone(partitions, { folderOnly: true });
  await removeOldCopies(partitions, made);
}

async function removeOldCopies(partitions: string, made: ReadonlySet<string>): Promise<void> {
  const names = await readdir(partitions).catch(() => [] as string[]);
  for (const name of names) {
    if (name.startsWith(PARTITION_PREFIX) && !made.has(name)) await rm(path.join(partitions, name), { recursive: true, force: true }).catch(() => undefined);
  }
}
