import { randomUUID } from "node:crypto";
import { appendFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { PageViewAsk, PageViewNews } from "../../../shared/pageView";
import type { ChromeTab } from "./chromeTab";

/** Linux takes so many bytes of a name, a Mac as many characters. */
const NAME_BYTES_MAX = 255;

/** With its ending. */
function fitting(given: string): string {
  const { name, ext } = path.parse(given);
  const stem = [...name];
  while (stem.length > 0 && Buffer.byteLength(stem.join("") + ext) > NAME_BYTES_MAX) stem.pop();
  return stem.join("") + ext;
}

/** Files on their way to a page that wants them. */
interface Upload {
  id: number;
  tab: ChromeTab;
  /** None: she gave none, or they did not come whole. False: the page did not take them. */
  give(paths: string[]): Promise<boolean | void>;
  /** Where each is, in her order. */
  paths: Promise<string[]>;
  pieces: number;
  /** Where its files are. */
  folders: string[];
  /** The page is no longer looked at. */
  over?: true;
}

export interface PageUploadsDependencies {
  /** Where they wait for the page. */
  dir: string;
  send(news: PageViewNews): void;
  log(event: string, payload: Record<string, unknown>): void;
}

/** What the User gives a page from her own computer: it comes piece by piece,
 *  and the page gets it once all of it is here. */
export class PageUploads {
  private readonly coming = new Map<number, Upload>();
  /** What a page was given stays until its tab closes: it reads the files as it sends them. */
  private readonly folders = new Map<ChromeTab, string[]>();

  constructor(private readonly deps: PageUploadsDependencies) {
    this.remove(deps.dir);
  }

  /** Files come with this number. */
  await(id: number, tab: ChromeTab, give: Upload["give"]): void {
    this.coming.set(id, { id, tab, give, paths: Promise.resolve([]), pieces: 0, folders: [] });
  }

  keep({ id, index, name }: Extract<PageViewAsk, { type: "file" }>, bytes: Uint8Array): void {
    const upload = this.coming.get(id);
    if (!upload) return this.deps.send({ type: "given", id, failed: "machine" });
    // What she gave stays in a folder of its own.
    const parts = name.split("/").filter((part) => part && part !== "." && part !== "..").map((part) => fitting(path.basename(part)));
    upload.paths = upload.paths.then(async (paths) => {
      if (upload.over) throw new Error("Nobody waits for the files.");
      if (!paths[index]) {
        const folder = path.join(this.deps.dir, randomUUID());
        upload.folders.push(folder);
        paths[index] = path.join(folder, parts[0] ?? "file");
      }
      const file = path.join(paths[index], ...parts.slice(1));
      await mkdir(name.endsWith("/") ? file : path.dirname(file), { recursive: true });
      if (!name.endsWith("/")) await appendFile(file, bytes);
      this.deps.send({ type: "kept", id, pieces: ++upload.pieces });
      return paths;
    });
    upload.paths.catch((error: Error) => {
      if (upload.over || this.coming.get(id) !== upload) return;
      this.deps.log("machine-browser.files-not-kept", { message: error.message });
      this.end(upload, [], "machine");
    });
  }

  /** So many files and folders were all of it. */
  async all(id: number, count: number): Promise<void> {
    const upload = this.coming.get(id);
    const paths = await upload?.paths.catch(() => undefined);
    if (paths && !upload!.over) this.end(upload!, paths.length === count ? paths : []);
  }

  /** She looks at another page. */
  left(): void {
    for (const upload of this.coming.values()) {
      upload.over = true;
      this.end(upload, []);
    }
  }

  closed(tab: ChromeTab): void {
    for (const upload of this.coming.values()) {
      if (upload.tab !== tab) continue;
      upload.over = true;
      this.coming.delete(upload.id);
      this.discard(upload);
    }
    this.folders.get(tab)?.forEach(this.remove);
    this.folders.delete(tab);
  }

  private end(upload: Upload, paths: string[], failed?: "machine"): void {
    this.coming.delete(upload.id);
    if (paths.length > 0) this.folders.set(upload.tab, [...this.folders.get(upload.tab) ?? [], ...upload.folders]);
    else this.discard(upload);
    const { id } = upload;
    void upload.give(paths).catch((error: Error) => {
      this.deps.log("machine-browser.files-not-given", { message: error.message });
      return false;
    }).then((given) => {
      if (given === false) this.discard(upload);
      this.deps.send({ type: "given", id, failed: failed ?? (given === false ? "page" : undefined) });
    });
  }

  /** A piece that is written now would make its folder again. */
  private discard({ paths, folders }: Upload): void {
    void paths.catch(() => undefined).then(() => folders.forEach(this.remove));
  }

  private readonly remove = (folder: string): void => void rm(folder, { recursive: true, force: true }).catch(() => undefined);
}
