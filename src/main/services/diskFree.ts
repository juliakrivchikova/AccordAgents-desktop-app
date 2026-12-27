import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";

// The capacity macOS gives a user-started task, read through Foundation.
const MAC_AVAILABLE = `function run(argv) {
  ObjC.import("Foundation");
  const value = Ref();
  const read = $.NSURL.fileURLWithPath(argv[0]).getResourceValueForKeyError(value, "NSURLVolumeAvailableCapacityForImportantUsageKey", null);
  return read ? String(value[0].js) : "";
}`;

/**
 * Free space on the disk that holds `dir`, the way this computer's own
 * storage settings show it. On a Mac that includes what macOS frees by
 * itself when space is needed (local Time Machine snapshots, caches), which
 * the file system's own count leaves out (the User, 2026-12-20). Elsewhere,
 * or when macOS gives no answer, the file system's count.
 */
export async function freeDiskBytes(dir: string): Promise<number> {
  const shown = process.platform === "darwin" ? await macAvailableBytes(dir) : undefined;
  if (shown !== undefined) return shown;
  const volume = await statfs(dir);
  return Number(volume.bavail) * Number(volume.bsize);
}

/** The size of the disk that holds `dir`, and its free space as above. */
export async function diskSpace(dir: string): Promise<{ totalBytes: number; freeBytes: number }> {
  const [volume, freeBytes] = await Promise.all([statfs(dir), freeDiskBytes(dir)]);
  return { totalBytes: volume.blocks * volume.bsize, freeBytes };
}

function macAvailableBytes(dir: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_AVAILABLE, dir], { timeout: 10_000 }, (error, stdout) => {
      const text = String(stdout).trim();
      resolve(!error && /^\d+$/.test(text) && Number(text) > 0 ? Number(text) : undefined);
    });
  });
}
