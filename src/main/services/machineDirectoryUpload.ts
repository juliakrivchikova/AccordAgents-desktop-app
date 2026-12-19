import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { shellQuotePosix } from "./cloudRunWorkers";
import { runCommand, type CommandOptions } from "./command";
import { machineMaintenanceCommand, type MachineMaintenanceTarget } from "./machineMaintenanceCommand";
import { tarArchive } from "./tarArchive";
import { collectEntries, gitIndexModes } from "./projectCopy/entries";

/**
 * Windows has no rsync. A copy from there travels as one tar stream. Into an
 * empty folder it is unpacked directly, which is all rsync would do there;
 * otherwise it is unpacked into a private folder on the machine and the
 * machine's own rsync applies it with the options the copy runs with
 * everywhere else, so what is deleted and what is protected is decided by the
 * same rsync. Only the bytes on the wire differ (whole files, never deltas).
 */
export function copiesWithoutLocalRsync(): boolean {
  return process.platform === "win32";
}

export interface DirectoryUploadRequest {
  sshArgs: string[];
  target: string;
  localDir: string;
  remoteDir: string;
  /** The rsync options of the same copy elsewhere, without its transport
   *  (-e, --rsync-path) and paths. */
  rsyncOptions: string[];
  /** Entries never read or sent: exactly the ones `rsyncOptions` exclude,
   *  since an empty folder receives what is sent as it is. */
  skip?: (relativeDir: string, name: string, isDirectory: boolean) => boolean;
  /** A repository copy: the files git tracks get their line ends from git on
   *  the machine, so only other scripts are sent with LF. */
  lineEndsFromGit?: boolean;
  maintenance?: MachineMaintenanceTarget;
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  /** Runs ssh with these arguments; the machine's side in tests. */
  ssh?: (args: string[], options: CommandOptions) => Promise<unknown>;
}

export async function uploadDirectoryThroughTar(request: DirectoryUploadRequest): Promise<void> {
  const index = await gitIndexModes(request.localDir, request.signal);
  const { entries, totalBytes } = await collectEntries(request.localDir, request.skip,
    request.lineEndsFromGit ? index : { ...index, tracked: new Set() }, request.signal);
  let sentBytes = 0;
  let lastPercent = -1;
  const archive = tarArchive(request.localDir, entries, (bytes) => {
    sentBytes += bytes;
    const percent = totalBytes > 0 ? Math.min(99, Math.floor((sentBytes / totalBytes) * 100)) : 0;
    if (percent !== lastPercent) {
      lastPercent = percent;
      request.onProgress?.(percent);
    }
  });
  const gzip = createGzip();
  let archiveFailure: unknown;
  const sending = pipeline(archive, gzip).catch((error: unknown) => { archiveFailure ??= error; });
  let commandFailure: unknown;
  const ssh = request.ssh ?? ((args, options) => runCommand("ssh", args, options));
  try {
    await ssh([
      ...request.sshArgs,
      request.target,
      machineMaintenanceCommand(request.maintenance, `bash -c ${shellQuotePosix(unpackScript(request.remoteDir, request.rsyncOptions, randomUUID()))}`)
    ], { inputStream: gzip, timeoutMs: request.timeoutMs, signal: request.signal });
  } catch (error) {
    commandFailure = error;
  }
  // A file that could not be read explains the failed copy; ssh's exit code does not.
  const failure = archiveFailure ?? commandFailure;
  archive.destroy();
  gzip.destroy();
  await sending;
  if (failure) throw failure;
  request.onProgress?.(100);
}

function unpackScript(remoteDir: string, rsyncOptions: string[], uploadId: string): string {
  const destination = remoteDir.replace(/\/+$/, "") || "/";
  return [
    "set -e",
    `destination=${shellQuotePosix(destination)}`,
    'if [ ! -e "$destination" ] || [ -z "$(ls -A "$destination")" ]; then',
    '  mkdir -p "$destination"',
    '  exec tar -xzpf - --no-same-owner -C "$destination"',
    "fi",
    'uploads="$HOME/.accordagents/uploads"',
    `staging="$uploads/${uploadId}"`,
    'mkdir -p "$uploads" && chmod 700 "$uploads"',
    // A copy cut off before it could clean up leaves its folder behind.
    'find "$uploads" -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf {} + 2>/dev/null || true',
    "trap 'rm -rf \"$staging\"' EXIT",
    "trap 'exit 129' HUP INT TERM PIPE",
    'mkdir -m 700 "$staging"',
    'tar -xzpf - --no-same-owner -C "$staging"',
    // tar gave the folder the project's own, often old, time; the sweep above
    // must not take it for a folder left behind while rsync still reads it.
    'touch "$staging"',
    `rsync ${rsyncOptions.map(shellQuotePosix).join(" ")} "$staging/" "$destination/"`
  ].join("\n");
}
