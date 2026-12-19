import { randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { machineMaintenanceCommand, type MachineMaintenanceTarget } from "../machineMaintenanceCommand";
import type { CloudRunWorkerSettings } from "../../../shared/types";
import type { MachineSshTarget } from "../../../shared/machineInstall";
import { buildCloudRunSshTarget, cloudRunSshOptionArgs, shellQuotePosix } from "../cloudRunWorkers";
import { runCommand, type CommandOptions } from "../command";
import { tarArchive } from "../tarArchive";
import { collectEntries, gitIndexModes } from "../projectCopy/entries";
import type { MachineSshExecRequest } from "./types";

/**
 * The SSH of the one-time move of a machine set up over SSH (agreement
 * «единый механизм…», 2.9): the last update of its program from here, after
 * which it updates itself through the User's server. Nothing else in the app
 * opens SSH to a machine (`scripts/no-ssh-to-machines.test.mjs`).
 */

export function workerSettingsFor(target: MachineSshTarget): CloudRunWorkerSettings {
  return {
    host: target.host,
    user: target.user,
    port: target.port,
    identityFile: target.identityFile,
    hostKeyAlias: target.hostKeyAlias
  };
}

export async function defaultMachineSshExec(request: MachineSshExecRequest): Promise<string> {
  const worker = workerSettingsFor(request.target) as CloudRunWorkerSettings & { host: string };
  // With no payload the script itself is stdin, so it never reaches `ps` on the
  // machine. With a payload the script (paths only, never a secret) goes as one
  // argument and stdin carries the payload — the enrollment's relay key.
  const remoteCommand = request.input === undefined
    ? "bash -s"
    : `bash -c ${shellQuotePosix(request.script)}`;
  const result = await runCommand("ssh", [
    ...cloudRunSshOptionArgs(worker),
    buildCloudRunSshTarget(worker),
    machineMaintenanceCommand(request.maintenance, remoteCommand)
  ], {
    input: request.input ?? request.script,
    timeoutMs: request.timeoutMs,
    signal: request.signal,
    onStdout: request.onStdout
  });
  return result.stdout;
}

// What the machine's rsync does with a copy into a folder that already holds
// files (a release cut off before it was complete): dependencies installed
// inside the release directory stay, so they are not installed again.
const BUNDLE_RSYNC_OPTIONS = ["-a", "--delete", "--exclude=node_modules"];

/** The program goes to the machine as one tar stream (agreement «единый
 *  механизм…», 2.10: no rsync from here). */
export async function defaultBundleUpload(request: {
  target: MachineSshTarget;
  localDir: string;
  remoteDir: string;
  timeoutMs: number;
  maintenance?: MachineMaintenanceTarget;
}): Promise<void> {
  const worker = workerSettingsFor(request.target) as CloudRunWorkerSettings & { host: string };
  const sshArgs = cloudRunSshOptionArgs(worker);
  const target = buildCloudRunSshTarget(worker);
  await runCommand("ssh", [...sshArgs, target, machineMaintenanceCommand(request.maintenance,
    `bash -c ${shellQuotePosix(`umask 077; mkdir -p ${shellQuotePosix(request.remoteDir)}`)}`)], {
    timeoutMs: 60_000
  });
  await uploadDirectoryThroughTar({
    sshArgs,
    target,
    localDir: path.resolve(request.localDir),
    remoteDir: request.remoteDir,
    rsyncOptions: BUNDLE_RSYNC_OPTIONS,
    skip: (_relativeDir, name) => name === "node_modules",
    maintenance: request.maintenance,
    timeoutMs: request.timeoutMs
  });
}

export interface DirectoryUploadRequest {
  sshArgs: string[];
  target: string;
  localDir: string;
  remoteDir: string;
  /** How the machine's rsync applies the copy to a folder that holds files. */
  rsyncOptions: string[];
  /** Entries never read or sent: exactly the ones `rsyncOptions` exclude,
   *  since an empty folder receives what is sent as it is. */
  skip?: (relativeDir: string, name: string, isDirectory: boolean) => boolean;
  maintenance?: MachineMaintenanceTarget;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Runs ssh with these arguments; the machine's side in tests. */
  ssh?: (args: string[], options: CommandOptions) => Promise<unknown>;
}

/** Into an empty folder the stream is unpacked directly; otherwise into a
 *  private folder on the machine, which the machine's own rsync applies, so
 *  what is deleted and what is kept is decided as it always was. */
export async function uploadDirectoryThroughTar(request: DirectoryUploadRequest): Promise<void> {
  const index = await gitIndexModes(request.localDir, request.signal);
  const { entries } = await collectEntries(request.localDir, request.skip, { ...index, tracked: new Set() }, request.signal);
  const archive = tarArchive(request.localDir, entries, () => undefined);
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
    // tar gave the folder the files' own, often old, time; the sweep above
    // must not take it for a folder left behind while rsync still reads it.
    'touch "$staging"',
    `rsync ${rsyncOptions.map(shellQuotePosix).join(" ")} "$staging/" "$destination/"`
  ].join("\n");
}
