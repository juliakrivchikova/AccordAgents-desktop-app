import { constants } from "node:fs";
import { chmod, lstat, lutimes, mkdir, open, symlink, utimes, type FileHandle } from "node:fs/promises";
import path from "node:path";

/** A project snapshot that may not be unpacked as it is (shared/machineProjectCopy.ts). */
export class TarRefused extends Error {}

const BLOCK = 512;
const READ_BYTES = 1 << 20;

interface Header {
  path: string;
  type: string;
  mode: number;
  size: number;
  mtime: number;
  linkTarget: string;
}

/**
 * Unpacks a project snapshot (the archive tarArchive.ts writes) into `into`,
 * an empty folder, and only there (agreement «единый механизм…», 2.5: paths
 * and links do not lead out of it). Every entry's folder must be one this
 * archive made: nothing is written through a link, an absolute path or "..".
 * Links are made as they are, pointing wherever they point, as rsync copied
 * them, and never followed. Only files, folders and links are taken; an entry
 * twice, a hard link or a device refuses the whole snapshot. Modes and times
 * are the archive's, folders' set last so a read-only one does not stop its
 * own files.
 */
export async function extractProjectTar(archive: string, into: string, signal?: AbortSignal): Promise<{ entries: number }> {
  const reader = await TarReader.open(archive);
  const folders = new Set<string>([""]);
  const folderTimes: Array<{ relative: string; mode: number; mtime: number }> = [];
  let entries = 0;
  try {
    let pax: Map<string, string> | undefined;
    for (;;) {
      signal?.throwIfAborted();
      const block = await reader.read(BLOCK);
      if (block.every((byte) => byte === 0)) break;
      const header = parseHeader(block);
      if (header.type === "x" || header.type === "g") {
        const records = parsePax((await reader.read(roundUp(header.size))).subarray(0, header.size));
        if (header.type === "x") pax = records;
        continue;
      }
      const entry = withPax(header, pax);
      pax = undefined;
      const relative = entryPath(entry.path);
      entries += 1;
      if (relative === "") {
        if (entry.type !== "5") throw new TarRefused("The snapshot's root is not a folder.");
        folderTimes.push({ relative, mode: entry.mode, mtime: entry.mtime });
        continue;
      }
      const parent = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "";
      if (!folders.has(parent)) throw new TarRefused(`${relative} is not inside a folder of the snapshot.`);
      const target = path.join(into, ...relative.split("/"));
      if (await lstat(target).then(() => true, () => false)) throw new TarRefused(`${relative} is in the snapshot twice.`);
      switch (entry.type) {
        case "5":
          await mkdir(target, { mode: 0o700 });
          folders.add(relative);
          folderTimes.push({ relative, mode: entry.mode, mtime: entry.mtime });
          break;
        case "0":
        case "\0":
          await writeFile(reader, target, entry);
          break;
        case "2":
          if (!entry.linkTarget || entry.linkTarget.includes("\0")) throw new TarRefused(`${relative} is a link to nothing.`);
          await symlink(entry.linkTarget, target);
          await lutimes(target, entry.mtime, entry.mtime).catch(() => undefined);
          break;
        default:
          throw new TarRefused(`${relative} is neither a file, a folder nor a link.`);
      }
    }
    for (const folder of folderTimes.reverse()) {
      const target = folder.relative ? path.join(into, ...folder.relative.split("/")) : into;
      await chmod(target, folder.mode & 0o7777);
      await utimes(target, folder.mtime, folder.mtime);
    }
    return { entries };
  } finally {
    await reader.close();
  }
}

async function writeFile(reader: TarReader, target: string, entry: Header): Promise<void> {
  // O_EXCL and O_NOFOLLOW: a new file, never one a link names.
  const file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let remaining = entry.size;
    while (remaining > 0) {
      const piece = await reader.read(Math.min(remaining, READ_BYTES));
      await file.write(piece, 0, piece.length);
      remaining -= piece.length;
    }
  } finally {
    await file.close();
  }
  await reader.read(roundUp(entry.size) - entry.size);
  await chmod(target, entry.mode & 0o7777);
  await utimes(target, entry.mtime, entry.mtime);
}

/** "./a/b/" → "a/b"; "./" → "". Anything that could leave the folder is refused. */
function entryPath(name: string): string {
  if (name.includes("\0") || name.startsWith("/")) throw new TarRefused(`${name.replace(/\0/g, "")} leads out of the snapshot.`);
  let relative = name.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (relative === ".") relative = "";
  if (relative && relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new TarRefused(`${name} leads out of the snapshot.`);
  }
  return relative;
}

function parseHeader(block: Buffer): Header {
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : block[index]!;
  if (octal(block, 148, 8) !== sum) throw new TarRefused("The snapshot is damaged (a header does not add up).");
  if (block.toString("ascii", 257, 262) !== "ustar") throw new TarRefused("The snapshot is not a tar archive this app wrote.");
  const name = text(block, 0, 100);
  const prefix = text(block, 345, 155);
  return {
    path: prefix ? `${prefix}/${name}` : name,
    type: String.fromCharCode(block[156]!),
    mode: octal(block, 100, 8),
    size: octal(block, 124, 12),
    mtime: octal(block, 136, 12),
    linkTarget: text(block, 157, 100)
  };
}

function withPax(header: Header, pax: Map<string, string> | undefined): Header {
  if (!pax) return header;
  const size = pax.get("size");
  const mtime = pax.get("mtime");
  return {
    ...header,
    ...(pax.has("path") ? { path: pax.get("path")! } : {}),
    ...(pax.has("linkpath") ? { linkTarget: pax.get("linkpath")! } : {}),
    ...(size !== undefined && /^\d+$/.test(size) ? { size: Number(size) } : {}),
    ...(mtime !== undefined && /^\d+(\.\d+)?$/.test(mtime) ? { mtime: Math.floor(Number(mtime)) } : {})
  };
}

/** "<length> <key>=<value>\n" records. */
function parsePax(body: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(body.toString("ascii", at, space));
    if (!Number.isSafeInteger(length) || length <= 0 || at + length > body.length) throw new TarRefused("The snapshot is damaged (a pax record).");
    const record = body.toString("utf8", space + 1, at + length - 1);
    const equals = record.indexOf("=");
    if (equals > 0) records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
}

function text(block: Buffer, offset: number, width: number): string {
  const end = block.indexOf(0, offset);
  return block.toString("utf8", offset, end >= 0 && end < offset + width ? end : offset + width);
}

function octal(block: Buffer, offset: number, width: number): number {
  const value = text(block, offset, width).trim();
  if (!/^[0-7]*$/.test(value)) throw new TarRefused("The snapshot is damaged (a number in a header).");
  return value ? parseInt(value, 8) : 0;
}

function roundUp(size: number): number {
  return Math.ceil(size / BLOCK) * BLOCK;
}

/** The archive read front to back, in the sizes asked for. */
class TarReader {
  private buffer = Buffer.alloc(0);
  private position = 0;

  private constructor(private readonly file: FileHandle) {}

  static async open(archive: string): Promise<TarReader> {
    return new TarReader(await open(archive, "r"));
  }

  async read(size: number): Promise<Buffer> {
    while (this.buffer.length < size) {
      const chunk = Buffer.alloc(Math.max(READ_BYTES, size - this.buffer.length));
      const { bytesRead } = await this.file.read(chunk, 0, chunk.length, this.position);
      if (bytesRead === 0) throw new TarRefused("The snapshot ends too early.");
      this.position += bytesRead;
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
    }
    const piece = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return piece;
  }

  close(): Promise<void> {
    return this.file.close();
  }
}
