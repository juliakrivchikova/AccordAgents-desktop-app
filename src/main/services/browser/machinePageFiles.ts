import { open, stat } from "node:fs/promises";
import path from "node:path";
import type { PageViewAsk } from "../../../shared/pageView";

const PIECE_BYTES = 256 * 1024;
/** So many are on their way at most: her clicks go between them. */
const PIECES_AHEAD = 4;
const KEPT_WAIT_MS = 60_000;

/** Files the User gives a page of a machine, sent there piece by piece. */
export class PageFiles {
  private kept = 0;
  private sent = 0;
  private wake?: () => void;

  constructor(readonly id: number, private readonly send: (ask: PageViewAsk, bytes?: Uint8Array) => void, private readonly over: AbortSignal) {}

  /** So many pieces are there. */
  arrived(pieces: number): void {
    this.kept = pieces;
    this.wake?.();
  }

  /** Without the folders among them. */
  async give(paths: readonly string[]): Promise<void> {
    const { id } = this;
    const files: string[] = [];
    for (const file of paths) if ((await stat(file)).isFile()) files.push(file);
    for (const [index, file] of files.entries()) {
      const name = path.basename(file);
      const source = await open(file);
      try {
        for (let piece = 0; ; piece += 1) {
          const { bytesRead, buffer } = await source.read(Buffer.allocUnsafe(PIECE_BYTES), 0, PIECE_BYTES);
          // An empty file is a piece too.
          if (bytesRead === 0 && piece > 0) break;
          await this.hasRoom();
          this.sent += 1;
          this.send({ type: "file", id, index, name }, buffer.subarray(0, bytesRead));
          if (bytesRead === 0) break;
        }
      } finally {
        await source.close();
      }
    }
    this.send({ type: "files", id, count: files.length });
  }

  private async hasRoom(): Promise<void> {
    while (this.sent - this.kept >= PIECES_AHEAD) {
      this.over.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The machine did not take the file.")), KEPT_WAIT_MS);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
        this.over.addEventListener("abort", this.wake, { once: true });
      });
    }
    this.over.throwIfAborted();
  }
}
