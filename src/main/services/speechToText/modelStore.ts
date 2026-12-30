import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

import { formatSpeechBytes } from "../../../shared/speechToText";
import { freeDiskBytes } from "../diskFree";

export type SpeechFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

/** One file of a speech model, checked against its checksum before use. */
export interface SpeechModelFile {
  /** Where it goes, inside the speech-to-text folder. */
  path: string;
  url: string;
  bytes: number;
  sha256: string;
  /** Downloaded compressed and kept unpacked. */
  gzip?: boolean;
  /** One of several the model works with any of (a group of languages). */
  oneOf?: boolean;
}

export interface SpeechModelStoreOptions {
  dir: string;
  files: readonly SpeechModelFile[];
  /** A folder of its own, removed whole with the model. */
  folder?: string;
  fetch: SpeechFetch;
  freeBytes?: (dir: string) => Promise<number>;
  /** A download that gets no bytes for this long is stopped. */
  stallMs?: number;
  progressIntervalMs?: number;
  log?: (event: string, payload: Record<string, unknown>) => void;
  onChange: () => void;
  /** Every file is here and checked. */
  onComplete: () => void;
}

/** An error whose message is already a sentence for the User. */
class SpeechError extends Error {}

const DISK_MARGIN_BYTES = 200 * 1024 * 1024;
const DEFAULT_STALL_MS = 60_000;
const DEFAULT_PROGRESS_INTERVAL_MS = 250;

/**
 * One speech model on this disk: which of its files are here, and their
 * download (resumable, checked before use).
 */
export class SpeechModelStore {
  phase: "idle" | "downloading" | "verifying" = "idle";
  error?: string;
  /** Sizes on this disk of the files that are here and checked. */
  private readonly present = new Map<SpeechModelFile, number>();
  private readonly partialBytes = new Map<SpeechModelFile, number>();
  private download?: { controller: AbortController; done: Promise<void>; first: boolean };

  constructor(private readonly options: SpeechModelStoreOptions) {}

  /** Whether speech can be recognized with what is here. A first download is
   *  not usable until it ends, so its progress stays in sight. */
  get usable(): boolean {
    const { files } = this.options;
    return !this.download?.first
      && files.length > 0
      && files.every((file) => file.oneOf || this.present.has(file))
      && (!files.some((file) => file.oneOf) || files.some((file) => file.oneOf && this.present.has(file)));
  }

  /** Whether every file is here. */
  get complete(): boolean {
    return this.options.files.length > 0 && this.missing.length === 0;
  }

  /** The files that are not here, by their paths. */
  get missing(): string[] {
    return this.options.files.filter((file) => !this.present.has(file)).map((file) => file.path);
  }

  get totalBytes(): number {
    return this.options.files.reduce((sum, file) => sum + file.bytes, 0);
  }

  get downloadedBytes(): number {
    return this.options.files.reduce((sum, file) =>
      sum + (this.present.has(file) ? file.bytes : this.partialBytes.get(file) ?? 0), 0);
  }

  /** The space it takes on this disk. */
  get diskBytes(): number {
    return [...this.present.values()].reduce((sum, bytes) => sum + bytes, 0);
  }

  pathOf(file: SpeechModelFile): string {
    return path.join(this.options.dir, file.path);
  }

  has(file: SpeechModelFile): boolean {
    return this.present.has(file);
  }

  /** Looks at the disk again: files may be removed outside the app. */
  async refresh(): Promise<void> {
    for (const file of this.options.files) {
      const size = await fileSize(this.pathOf(file));
      // An unpacked file is put in place whole, so being there is enough.
      if (size !== undefined && (file.gzip ? size > 0 : size === file.bytes)) this.present.set(file, size);
      else this.present.delete(file);
      this.partialBytes.set(file, await fileSize(this.partialPath(file)) ?? 0);
    }
  }

  /** Downloads the files that are not here, but for those at `skip`. */
  start(skip: readonly string[] = []): void {
    if (this.download || this.complete) return;
    const controller = new AbortController();
    const first = !this.usable;
    this.phase = "downloading";
    this.error = undefined;
    const done = this.run(controller, skip).finally(() => {
      if (this.download?.controller === controller) this.download = undefined;
      this.phase = "idle";
      this.options.onChange();
      if (this.complete) this.options.onComplete();
    });
    this.download = { controller, done, first };
  }

  /** Stops a download and removes what arrived of unfinished files. */
  async cancel(): Promise<void> {
    if (this.download) {
      this.download.controller.abort(new Error("cancelled"));
      await this.download.done;
    }
    for (const file of this.options.files) await this.dropPartial(file);
    this.error = undefined;
  }

  async remove(): Promise<void> {
    await this.cancel();
    for (const file of this.options.files) await rm(this.pathOf(file), { force: true });
    if (this.options.folder) await rm(path.join(this.options.dir, this.options.folder), { recursive: true, force: true });
    this.present.clear();
  }

  private partialPath(file: SpeechModelFile): string {
    return `${this.pathOf(file)}.partial`;
  }

  private async dropPartial(file: SpeechModelFile): Promise<void> {
    await rm(this.partialPath(file), { force: true });
    this.partialBytes.set(file, 0);
  }

  private async run(controller: AbortController, skip: readonly string[]): Promise<void> {
    const startedAt = Date.now();
    const stall = { hit: false };
    try {
      await mkdir(this.options.dir, { recursive: true });
      for (const file of this.options.files) {
        const have = await fileSize(this.partialPath(file)) ?? 0;
        if (have > file.bytes) await this.dropPartial(file);
        else this.partialBytes.set(file, have);
      }
      const free = await (this.options.freeBytes ?? freeDiskBytes)(this.options.dir);
      const needed = this.totalBytes - this.downloadedBytes + DISK_MARGIN_BYTES;
      if (free < needed) {
        throw new SpeechError(`Not enough free disk space: the speech model needs ${formatSpeechBytes(needed)} free, and ${formatSpeechBytes(free)} is free.`);
      }
      this.options.log?.("speech.download-started", { resumeFrom: this.downloadedBytes });
      this.options.onChange();
      for (const file of this.options.files) {
        if (this.present.has(file) || skip.includes(file.path)) continue;
        await mkdir(path.dirname(this.pathOf(file)), { recursive: true });
        await this.fetchFile(file, controller, stall);
        await this.install(file, controller.signal);
      }
      this.options.log?.("speech.download-finished", { seconds: Math.round((Date.now() - startedAt) / 1000) });
    } catch (error) {
      if (controller.signal.aborted && !stall.hit) {
        this.options.log?.("speech.download-cancelled", { downloadedBytes: this.downloadedBytes });
        return;
      }
      this.error = stall.hit
        ? "The download stopped: no data was arriving. Check the connection and resume."
        : error instanceof SpeechError
          ? error.message
          : (error as NodeJS.ErrnoException)?.code === "ENOSPC"
            ? "The disk is full. Free some space and resume the download."
            : "The download stopped. Resume continues from where it stopped.";
      this.options.log?.("speech.download-failed", {
        message: this.error,
        cause: error instanceof Error ? error.message : String(error),
        downloadedBytes: this.downloadedBytes
      });
    }
  }

  /** Brings one file's download to its full length, from where it stopped. */
  private async fetchFile(file: SpeechModelFile, controller: AbortController, stall: { hit: boolean }): Promise<void> {
    let have = this.partialBytes.get(file) ?? 0;
    if (have === file.bytes) return;
    let stallTimer: NodeJS.Timeout | undefined;
    const armStallTimer = (): void => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stall.hit = true;
        controller.abort(new Error("stalled"));
      }, this.options.stallMs ?? DEFAULT_STALL_MS);
    };
    try {
      armStallTimer();
      const response = await this.options.fetch(file.url, {
        headers: have > 0 ? { Range: `bytes=${have}-` } : {},
        signal: controller.signal
      });
      let append = false;
      if (response.status === 206 && have > 0 && contentRangeStart(response.headers.get("content-range")) === have) {
        append = true;
      } else if (response.status === 200) {
        have = 0;
      } else {
        await response.body?.cancel().catch(() => undefined);
        // It did not continue where this download stopped: start over next time.
        if (response.status === 206 || response.status === 416) await this.dropPartial(file);
        throw new SpeechError(`The download failed: the server answered ${response.status}. Try again.`);
      }
      if (!response.body) throw new SpeechError("The download failed: the server sent nothing.");
      const target = await open(this.partialPath(file), append ? "a" : "w");
      this.partialBytes.set(file, have);
      let lastProgressAt = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          armStallTimer();
          have += value.byteLength;
          if (have > file.bytes) throw new SpeechError("The download failed: the file is larger than expected.");
          await target.write(value);
          this.partialBytes.set(file, have);
          const now = Date.now();
          if (now - lastProgressAt >= (this.options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS)) {
            lastProgressAt = now;
            this.options.onChange();
          }
        }
      } finally {
        await target.close();
      }
      if (have !== file.bytes) throw new SpeechError("The download stopped before it finished.");
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
    }
  }

  /** Checks a downloaded file and puts it in place, unpacked if need be. */
  private async install(file: SpeechModelFile, signal: AbortSignal): Promise<void> {
    // Shown for the last file only: between files it would come and go.
    if (this.downloadedBytes >= this.totalBytes) this.phase = "verifying";
    this.options.onChange();
    const partial = this.partialPath(file);
    if (await sha256File(partial, signal) !== file.sha256) {
      await this.dropPartial(file);
      throw new SpeechError("The downloaded model is damaged and was removed. Try again.");
    }
    if (file.gzip) {
      const unpacked = `${this.pathOf(file)}.unpacked`;
      await pipeline(createReadStream(partial), createGunzip(), createWriteStream(unpacked), { signal });
      await rename(unpacked, this.pathOf(file));
      await rm(partial, { force: true });
    } else {
      await rename(partial, this.pathOf(file));
    }
    this.present.set(file, await fileSize(this.pathOf(file)) ?? file.bytes);
    this.partialBytes.set(file, 0);
  }
}

async function fileSize(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).size;
  } catch {
    return undefined;
  }
}

function contentRangeStart(header: string | null): number | undefined {
  const match = /^bytes (\d+)-\d+\/\d+$/.exec(header?.trim() ?? "");
  return match ? Number(match[1]) : undefined;
}

function sha256File(file: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file, { signal });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
