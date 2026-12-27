/**
 * A project copied to a machine through its owner's server (agreement «единый
 * механизм обслуживания машин через сервер», 2.5). The computer makes one tar
 * snapshot of the project, with what rsync copied (the working tree with
 * `.git`, uncommitted and untracked files, modes and links, the same
 * excludes), and sends it to the machine in sealed pieces through the room.
 * The server keeps nothing. The machine writes each piece and says how much it
 * has; after a break the computer goes on from there, within the same
 * snapshot. Only a whole snapshot is unpacked, inside a folder of its own, and
 * published where there is no copy yet: an existing copy, its uncommitted work
 * and its worktrees are never touched, and nothing comes back.
 */

/** The operation `project.copy` (shared/machineMaintenance.ts). */
export interface MachineProjectCopy {
  /** One snapshot on the computer: pieces of another snapshot never mix with it. */
  copyId: string;
  /** The project's folder among the machine's copies (remoteMirrorSlug). */
  slug: string;
  /** The snapshot's length and SHA-256 (hex). */
  bytes: number;
  sha256: string;
  /** Every piece but the last has this many bytes. */
  pieceBytes: number;
  /** A Windows computer whose git writes CRLF: the files git tracks get their
   *  line ends from git on the machine, as the copy over SSH gave them. */
  lineEndsFromGit?: boolean;
}

/** Computer → machine: one piece of a snapshot. */
export interface MachineCopyPieceBody {
  type: "machine.copy.piece";
  copyId: string;
  offset: number;
  /** SHA-256 (hex) of the piece's bytes. */
  sha256: string;
  /** The piece, base64. */
  data: string;
}

/** Machine → computer: how many bytes of the snapshot it has written for
 *  good. Sent as it starts (where to go on from) and after each piece. */
export interface MachineCopyAckBody {
  type: "machine.copy.ack";
  copyId: string;
  received: number;
  /** The piece this answers; one past `received` means a piece was missing,
   *  and the computer goes back to `received`. */
  offset?: number;
  /** The machine takes no pieces of this copy (it is not receiving one). */
  refused?: string;
}

/** A piece's bytes: with base64 inside the sealed body and the sealed body in
 *  base64 again, one piece goes as about 0.94 MB on the wire. */
export const COPY_PIECE_BYTES = 512 * 1024;
/** At most this many pieces wait for the machine's word… */
export const COPY_WINDOW_PIECES = 4;
/** …and at most this much of the room's frames: the server closes a socket
 *  with more than 8 MiB waiting, so control messages and Stop keep room. */
export const COPY_WINDOW_WIRE_BYTES = 4 * 1024 * 1024;

/** What one piece of `bytes` weighs in the room (base64 twice, and the
 *  envelope and seal around it). */
export function copyPieceWireBytes(bytes: number): number {
  return Math.ceil(Math.ceil(bytes / 3) * 4 / 3) * 4 + 4096;
}

const SLUG = /^[A-Za-z0-9._-]{1,60}$/;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** A snapshot larger than this is refused before anything is sent. */
export const COPY_MAX_BYTES = 512 * 1024 * 1024 * 1024;

export function isCopySlug(value: unknown): value is string {
  return typeof value === "string" && SLUG.test(value) && value !== "." && value !== "..";
}

export function isMachineProjectCopy(value: unknown): value is MachineProjectCopy {
  if (!value || typeof value !== "object") return false;
  const copy = value as Partial<MachineProjectCopy>;
  return typeof copy.copyId === "string" && ID.test(copy.copyId)
    && isCopySlug(copy.slug)
    && Number.isSafeInteger(copy.bytes) && copy.bytes! >= 1024 && copy.bytes! <= COPY_MAX_BYTES
    && typeof copy.sha256 === "string" && HEX64.test(copy.sha256)
    && Number.isSafeInteger(copy.pieceBytes) && copy.pieceBytes! >= 512 && copy.pieceBytes! <= 1024 * 1024
    && (copy.lineEndsFromGit === undefined || typeof copy.lineEndsFromGit === "boolean");
}

export function isMachineCopyPiece(value: unknown): value is MachineCopyPieceBody {
  if (!value || typeof value !== "object") return false;
  const piece = value as Partial<MachineCopyPieceBody>;
  return piece.type === "machine.copy.piece" && typeof piece.copyId === "string" && ID.test(piece.copyId)
    && Number.isSafeInteger(piece.offset) && piece.offset! >= 0
    && typeof piece.sha256 === "string" && HEX64.test(piece.sha256) && typeof piece.data === "string";
}

export function isMachineCopyAck(value: unknown): value is MachineCopyAckBody {
  if (!value || typeof value !== "object") return false;
  const ack = value as Partial<MachineCopyAckBody>;
  return ack.type === "machine.copy.ack" && typeof ack.copyId === "string"
    && Number.isSafeInteger(ack.received) && ack.received! >= 0
    && (ack.offset === undefined || (Number.isSafeInteger(ack.offset) && ack.offset >= 0))
    && (ack.refused === undefined || typeof ack.refused === "string");
}
