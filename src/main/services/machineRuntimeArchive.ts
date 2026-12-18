import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { BLOB_FRAGMENT_MAX_BYTES } from "../../shared/deviceEventBlobs";
import { MACHINE_RUNTIME_ARCHIVE_MAX_BYTES, type MachineRuntimeOffer } from "../../shared/machineJoin";
import { readMachineBundle } from "./machineInstaller/machineBundle";
import type { MachineRuntimePayloadLocation } from "./machineInstaller/types";

const BLOCK = 512;

/**
 * The machine program a machine installs from its owner's server
 * (agreement «единый механизм обслуживания машин через сервер», 2.2): the
 * release this desktop would install, checked against its manifest, as a
 * .tar.gz that is the same bytes every time for the same release, so its
 * hash names it on the server and a second link reuses what is there.
 */
export async function machineRuntimeArchive(location: MachineRuntimePayloadLocation): Promise<MachineRuntimeArchive> {
  const bundle = readMachineBundle(location.dir, { source: location.source, expectVersion: location.expectVersion });
  const cached = archives.get(bundle.digest);
  if (cached) return cached;
  // Compressed off the main thread: the desktop keeps answering meanwhile.
  const bytes = await gzipAsync(tarOf(bundle.dir), { level: 9 });
  if (bytes.length > MACHINE_RUNTIME_ARCHIVE_MAX_BYTES) throw new Error(`The machine program is ${bytes.length} bytes, more than a server keeps for machines.`);
  const made = {
    bytes,
    offer: {
      version: bundle.version,
      digest: bundle.digest,
      archive: {
        type: "device.event.blob" as const,
        blobHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        byteLength: bytes.length,
        fragments: Math.ceil(bytes.length / BLOB_FRAGMENT_MAX_BYTES)
      }
    }
  };
  archives.set(bundle.digest, made);
  return made;
}

export interface MachineRuntimeArchive {
  offer: MachineRuntimeOffer;
  bytes: Buffer;
}

const archives = new Map<string, MachineRuntimeArchive>();
const gzipAsync = promisify(gzip);

/** A ustar archive of a release's files and directories, in name order, with
 *  no times or owners: `node_modules` is installed on the machine, and a
 *  release holds nothing but regular files and directories (readMachineBundle
 *  refuses anything else). */
export function tarOf(dir: string): Buffer {
  const blocks: Buffer[] = [];
  const walk = (current: string, prefix: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .filter((entry) => entry.name !== "node_modules")
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        blocks.push(header(`${relative}/`, 0, "5"));
        walk(full, relative);
      } else if (entry.isFile()) {
        const contents = fs.readFileSync(full);
        blocks.push(header(relative, contents.length, "0"), contents, Buffer.alloc((BLOCK - (contents.length % BLOCK)) % BLOCK));
      } else {
        throw new Error(`The machine program in ${dir} contains ${relative}, which is not a regular file or directory.`);
      }
    }
  };
  walk(dir, "");
  blocks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(blocks);
}

function header(name: string, size: number, type: "0" | "5"): Buffer {
  const block = Buffer.alloc(BLOCK);
  const [prefix, base] = splitName(name);
  block.write(base, 0, 100, "utf8");
  octal(block, 100, 8, type === "5" ? 0o755 : 0o644);
  octal(block, 108, 8, 0);
  octal(block, 116, 8, 0);
  octal(block, 124, 12, size);
  octal(block, 136, 12, 0);
  block.fill(0x20, 148, 156);
  block.write(type, 156, 1, "ascii");
  block.write("ustar\u000000", 257, 8, "binary");
  block.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\u0000 `, 148, 8, "ascii");
  return block;
}

/** ustar keeps a name in 100 bytes, or a directory prefix of up to 155 and
 *  the rest in 100. */
function splitName(name: string): [string, string] {
  if (Buffer.byteLength(name) <= 100) return ["", name];
  const slash = name.lastIndexOf("/", name.length - 2);
  for (let at = slash; at > 0; at = name.lastIndexOf("/", at - 1)) {
    const prefix = name.slice(0, at);
    const base = name.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return [prefix, base];
  }
  throw new Error(`The machine program has a path too long for its archive: ${name}`);
}

function octal(block: Buffer, offset: number, length: number, value: number): void {
  block.write(`${value.toString(8).padStart(length - 1, "0")}\u0000`, offset, length, "ascii");
}
