import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import {
  COPY_WINDOW_PIECES, COPY_WINDOW_WIRE_BYTES, copyPieceWireBytes, type MachineCopyAckBody, type MachineCopyPieceBody, type MachineProjectCopy
} from "../../../shared/machineProjectCopy";

/** The link to one machine, as the sender needs it (machineLink/machineOperations.ts). */
export interface CopyLink {
  sendCopyPiece(machineId: string, piece: MachineCopyPieceBody): Promise<void>;
  onCopyAck(machineId: string, copyId: string, listener: (ack: MachineCopyAckBody) => void): () => void;
  copyBacklog(machineId: string): number;
}

export interface CopySendOptions {
  /** Bytes the machine has for good, as it says so. */
  onAcked?(received: number): void;
  /** A piece the machine has not answered for this long is sent again. */
  resendAfterMs?: number;
  /** How often it looks again while it waits. */
  tickMs?: number;
}

interface InFlight {
  offset: number;
  length: number;
  wire: number;
  sentAt: number;
}

/**
 * Sends a snapshot's pieces to a machine (shared/machineProjectCopy.ts): at
 * most a few unanswered at a time, counted by what they weigh in the room;
 * each only once the socket to the room has sent the one before, so a Stop or
 * a turn sent meanwhile is not queued behind the stream. It starts where the
 * machine says it has the snapshot up to, goes back there when the machine
 * says a piece was missing or says nothing for a while, and ends once the
 * machine has all of it. The operation that receives it (`project.copy`)
 * says how the copy ends; `stop()` ends the sending.
 */
export class ProjectCopySender {
  private acked = -1;
  private next = 0;
  private inFlight: InFlight[] = [];
  private stopped = false;
  /** Until the machine first says where it stands (or after it refused). */
  private paused = true;
  /** After a send failed (not connected): when to try again. */
  private holdUntil = 0;
  private wake?: () => void;

  constructor(private readonly link: CopyLink, private readonly machineId: string, private readonly copy: MachineProjectCopy,
    private readonly file: string, private readonly options: CopySendOptions = {}) {}

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  /** Resolves once the machine has every byte, or when stopped. */
  async run(): Promise<void> {
    const forget = this.link.onCopyAck(this.machineId, this.copy.copyId, (ack) => this.onAck(ack));
    const handle = await open(this.file, "r");
    const resendAfterMs = this.options.resendAfterMs ?? 30_000;
    try {
      while (!this.stopped && this.acked < this.copy.bytes) {
        const now = Date.now();
        if (this.inFlight.length && now - this.inFlight[0]!.sentAt > resendAfterMs) this.rewind(this.acked);
        if (!this.paused && now >= this.holdUntil && this.next < this.copy.bytes && this.room()
          && this.link.copyBacklog(this.machineId) <= copyPieceWireBytes(this.copy.pieceBytes)) {
          await this.sendNext(handle);
          continue;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, this.options.tickMs ?? 100);
          function done(): void { clearTimeout(timer); resolve(); }
          this.wake = done;
        });
        this.wake = undefined;
      }
    } finally {
      forget();
      await handle.close();
    }
  }

  private room(): boolean {
    const wire = this.inFlight.reduce((sum, piece) => sum + piece.wire, 0);
    return this.inFlight.length < COPY_WINDOW_PIECES && wire + copyPieceWireBytes(this.copy.pieceBytes) <= COPY_WINDOW_WIRE_BYTES;
  }

  private async sendNext(handle: Awaited<ReturnType<typeof open>>): Promise<void> {
    const offset = this.next;
    const length = Math.min(this.copy.pieceBytes, this.copy.bytes - offset);
    const data = Buffer.alloc(length);
    const { bytesRead } = await handle.read(data, 0, length, offset);
    if (bytesRead !== length) throw new Error("The project's snapshot on this computer changed while it was sent.");
    this.inFlight.push({ offset, length, wire: copyPieceWireBytes(length), sentAt: Date.now() });
    this.next = offset + length;
    try {
      await this.link.sendCopyPiece(this.machineId, {
        type: "machine.copy.piece", copyId: this.copy.copyId, offset, sha256: createHash("sha256").update(data).digest("hex"), data: data.toString("base64")
      });
    } catch {
      // Not connected: tried again in a moment, from what the machine has.
      this.holdUntil = Date.now() + 2_000;
      this.rewind(this.acked);
    }
  }

  private onAck(ack: MachineCopyAckBody): void {
    if (ack.refused) {
      this.paused = true;
      this.rewind(Math.max(0, this.acked));
      this.wake?.();
      return;
    }
    this.paused = false;
    if (ack.received < this.acked) {
      // The machine started over (its snapshot file went): so does this.
      this.acked = ack.received;
      this.rewind(ack.received);
    } else {
      this.acked = ack.received;
      this.inFlight = this.inFlight.filter((piece) => piece.offset >= ack.received);
      // An ack with no piece (where to start) or for a piece past what it
      // has: whatever is in flight beyond it is sent again from there.
      if (ack.offset === undefined || ack.offset > ack.received) this.rewind(ack.received);
      else if (this.next < ack.received) this.next = ack.received;
      try { this.options.onAcked?.(ack.received); } catch { /* a listener never stops the copy */ }
    }
    this.wake?.();
  }

  private rewind(to: number): void {
    this.next = Math.max(0, to);
    this.inFlight = [];
  }
}
