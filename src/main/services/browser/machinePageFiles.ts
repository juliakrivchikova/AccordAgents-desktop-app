import type { Dirent } from "node:fs";
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { PageViewAsk } from "../../../shared/pageView";

const PIECE_BYTES = 256 * 1024;
/** So much is on its way at most: her clicks go between. */
const BYTES_AHEAD = 4 * PIECE_BYTES;
const PIECES_AHEAD = 64;
const KEPT_WAIT_MS = 60_000;

/** The machine or its page did not take them. */
export class NotGiven extends Error {
  constructor(readonly failed: "machine" | "page") {
    super(`The files were not given: ${failed}.`);
  }
}

interface GivenFile {
  /** Its path in what she gave, with that one's own name first; a folder's ends with a `/`. */
  name: string;
  /** None: a folder. */
  file?: string;
}

/** A whole drive has no name but its letter. */
const nameOf = (given: string): string => path.basename(given) || given.replace(/\W/g, "") || "files";

/** A page cannot open one that is chosen as a file. */
export async function withoutFolders(paths: readonly string[]): Promise<string[]> {
  const folders = await Promise.all(paths.map((given) => stat(given).then((about) => about.isDirectory(), () => false)));
  return paths.filter((_, at) => !folders[at]);
}

const list = (folder: string): Promise<Dirent[]> => readdir(folder, { withFileTypes: true });

/** All that is in a folder. `unread`: a folder in it could not be opened. */
async function* filesIn(folder: string, name: string, entries: Dirent[], unread: () => void): AsyncGenerator<GivenFile> {
  yield { name: `${name}/` };
  for (const entry of entries) {
    const inside = { name: `${name}/${entry.name}`, file: path.join(folder, entry.name) };
    // A link may lead nowhere, or back to a folder it is in.
    if (entry.isFile() || entry.isSymbolicLink() && await stat(inside.file).then((about) => about.isFile(), () => false)) yield inside;
    else if (entry.isDirectory()) {
      const more = await list(inside.file).catch(unread);
      if (more) yield* filesIn(inside.file, inside.name, more, unread);
    }
  }
}

/** Files the User gives a page of a machine, sent there piece by piece. */
export class PageFiles {
  /** How large each piece is that is not there yet. */
  private readonly ahead: number[] = [];
  private kept = 0;
  private given?: { failed?: "machine" | "page" };
  private wake?: () => void;

  constructor(private readonly send: (ask: PageViewAsk, bytes?: Uint8Array) => void, private readonly over: AbortSignal, private readonly id: number) {
    over.addEventListener("abort", () => this.wake?.(), { once: true });
  }

  /** So many pieces are there. */
  arrived(pieces: number): void {
    this.ahead.splice(0, pieces - this.kept);
    this.kept = pieces;
    this.wake?.();
  }

  /** The page has them, or none of them. */
  ended(given: { failed?: "machine" | "page" }): void {
    this.given = given;
    this.wake?.();
  }

  /** Until the page has all of it; false: but for some of a folder that could not be read. */
  async give(paths: readonly string[]): Promise<boolean> {
    const { id } = this;
    let whole = true;
    const unread = (): void => { whole = false; };
    for (const [index, given] of paths.entries()) {
      const name = nameOf(given);
      if (!(await stat(given)).isDirectory()) {
        await this.giveFile(await open(given), { type: "file", id, index, name });
        continue;
      }
      for await (const { name: inside, file } of filesIn(given, name, await list(given), unread)) {
        const ask = { type: "file" as const, id, index, name: inside };
        const source = file && await open(file).catch(unread);
        if (source) await this.giveFile(source, ask);
        else if (!file) await this.givePiece(ask, new Uint8Array());
      }
    }
    this.send({ type: "files", id, count: paths.length });
    while (paths.length > 0 && this.going() && !this.given) await this.moved();
    return whole;
  }

  private async giveFile(source: FileHandle, ask: PageViewAsk): Promise<void> {
    try {
      for (let first = true; ; first = false) {
        const { bytesRead, buffer } = await source.read(Buffer.allocUnsafe(PIECE_BYTES), 0, PIECE_BYTES);
        // An empty file is a piece too.
        if (bytesRead > 0 || first) await this.givePiece(ask, buffer.subarray(0, bytesRead));
        if (bytesRead === 0) return;
      }
    } finally {
      await source.close();
    }
  }

  private async givePiece(ask: PageViewAsk, bytes: Uint8Array): Promise<void> {
    const full = (): boolean => this.ahead.length >= PIECES_AHEAD || this.ahead.reduce((sum, size) => sum + size, 0) + bytes.length > BYTES_AHEAD;
    while (this.ahead.length > 0 && full() && this.going()) await this.moved();
    this.going();
    this.ahead.push(bytes.length);
    this.send(ask, bytes);
  }

  private going(): true {
    this.over.throwIfAborted();
    if (this.given?.failed) throw new NotGiven(this.given.failed);
    return true;
  }

  private moved(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Once all of it is there the page may have others to take first.
      const timer = this.ahead.length > 0 ? setTimeout(() => reject(new NotGiven("machine")), KEPT_WAIT_MS) : undefined;
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}
