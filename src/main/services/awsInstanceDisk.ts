import type {
  AwsDiskChangeResult,
  AwsDiskChosenWork,
  AwsDiskCleanCategory,
  AwsDiskListing,
  AwsDiskReport,
  CloudRunWorkerSettings
} from "../../shared/types";
import type { MachineDiskRequest } from "../../shared/machineMaintenance";
import { awsInstanceDiskScript, type AwsInstanceDiskRequest } from "./awsInstanceDiskScript";
import { buildCloudRunSshTarget, cloudRunSshOptionArgs, cloudRunWorkerTargetFromSettings } from "./cloudRunWorkers";
import { CommandError, commandFailureDetail, runCommand } from "./command";
import { isTransientSshError, runWithSshRetries } from "./sshRetry";

const READ_TIMEOUT_MS = 4 * 60_000;
const REUSE_MS = 10 * 60_000;
const CHANGE_TIMEOUT_MS = 5 * 60_000;
/** The instance stops its own work this long before the desktop gives up,
 *  so a pass that runs too long never keeps walking the disk unseen. */
const REMOTE_MARGIN_MS = 15_000;
const MAX_DELETE_PATHS = 500;
const CLEAN_CATEGORIES: readonly AwsDiskCleanCategory[] = ["program-logs", "caches", "program-versions", "system-logs"];
const WORK_REASONS: readonly string[] = ["worktree", "changes", "unpushed"];

export type AwsInstanceDiskExec = (worker: CloudRunWorkerSettings, remoteCommand: string, script: string, timeoutMs: number) => Promise<string>;

/** This desktop's program folder and data folder on the instance. */
export interface AwsInstanceProgramFolders {
  root: string;
  data: string;
}

export interface AwsInstanceDiskOptions {
  /** The running instance to talk to; must never start or wake it. */
  worker: () => Promise<CloudRunWorkerSettings>;
  program: () => Promise<AwsInstanceProgramFolders>;
  exec?: AwsInstanceDiskExec;
  /** The instance's own machine, when the instance joined the User's server
   *  by itself: it does the same work, asked through the server, and
   *  nothing goes over SSH. `key` names the instance. */
  machine?: () => Promise<{ key: string; run: (request: MachineDiskRequest) => Promise<unknown> } | undefined>;
  log?: (event: string, data: Record<string, unknown>) => void;
  /** Told what a change removed, before the change is reported done, so a
   *  project copy that went is forgotten before the User sends anything. */
  removed?: (paths: string[]) => Promise<void>;
}

/** Measures, cleans and browses the AWS instance's disk for Settings. Every
 *  rule about what may be removed lives in the script on the instance. One
 *  request reaches the instance at a time: two passes over a small disk at
 *  once only slow each other and the agents working there. */
export class AwsInstanceDiskService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly exec: AwsInstanceDiskExec;
  /** Changes asked for so far. Requests run in the order they are made, so
   *  a measurement asked for before the latest change measured the disk
   *  before it: it is neither kept nor handed to a caller wanting fresh numbers. */
  private changes = 0;
  /** The last measurement, kept so Settings opens with numbers at once. */
  private last?: { instanceKey: string; report: AwsDiskReport };
  private measuring?: { instanceKey: string; changes: number; promise: Promise<AwsDiskReport> };

  constructor(private readonly options: AwsInstanceDiskOptions) {
    this.exec = options.exec ?? defaultExec;
  }

  /** A measurement newer than REUSE_MS is returned as is unless asked to
   *  measure again; callers share one measurement in flight unless a change
   *  happened after it started. */
  async report(options: { refresh?: boolean } = {}): Promise<AwsDiskReport> {
    const target = await this.target();
    const instanceKey = target.key;
    if (!options.refresh && this.last?.instanceKey === instanceKey && Date.now() - this.last.report.measuredAt < REUSE_MS) {
      return this.last.report;
    }
    if (this.measuring?.instanceKey === instanceKey && this.measuring.changes === this.changes) return this.measuring.promise;
    const changes = this.changes;
    const promise = this.serial(() => this.run<AwsDiskReport>(target, { mode: "report" }, READ_TIMEOUT_MS, true))
      .then((report) => {
        if (changes === this.changes) this.last = { instanceKey, report };
        return report;
      })
      .finally(() => { if (this.measuring?.promise === promise) this.measuring = undefined; });
    this.measuring = { instanceKey, changes, promise };
    return promise;
  }

  /** A folder's entries, largest first; "@runs" and "@mirrors" name the
   *  cloud run files and the project copies. */
  list(path?: string): Promise<AwsDiskListing> {
    if (path !== undefined && (typeof path !== "string" || path.includes("\0"))) throw new Error("Choose a folder on the instance.");
    return this.serial(async () => this.run<AwsDiskListing>(await this.target(), { mode: "list", arg: path ?? "" }, READ_TIMEOUT_MS, true));
  }

  clean(category: AwsDiskCleanCategory): Promise<AwsDiskChangeResult> {
    if (!CLEAN_CATEGORIES.includes(category)) throw new Error("Nothing to clean up there.");
    return this.change({ mode: "clean", arg: category }, (result) => this.options.log?.("aws.disk.clean", {
      category, freedBytes: result.freedBytes, failed: result.failed.length
    }));
  }

  /** `withWork` names the chosen project copies the User deletes with
   *  their members' work and the kinds of work she saw on each; the
   *  instance keeps any copy holding another kind by then. */
  remove(paths: string[], withWork: AwsDiskChosenWork = {}): Promise<AwsDiskChangeResult> {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > MAX_DELETE_PATHS
      || paths.some((path) => typeof path !== "string" || !path.startsWith("/") || path.includes("\0"))
      || !validChosenWork(withWork, paths)) {
      throw new Error("Choose the files to delete again.");
    }
    return this.change({ mode: "delete", arg: paths, withWork }, (result) => this.options.log?.("aws.disk.delete", {
      requested: paths.length, withWork: Object.keys(withWork).length, removed: result.removed ?? 0, freedBytes: result.freedBytes, failed: result.failed.length
    }));
  }

  private async change(request: Omit<AwsInstanceDiskRequest, "root" | "data" | "withWork"> & { withWork?: AwsDiskChosenWork }, logged: (result: AwsDiskChangeResult) => void): Promise<AwsDiskChangeResult> {
    this.changes += 1;
    this.last = undefined;
    const result = await this.serial(async () => {
      const outcome = await this.run<AwsDiskChangeResult>(await this.target(), request, CHANGE_TIMEOUT_MS, false);
      logged(outcome);
      return outcome;
    });
    const removed = Array.isArray(result.removedPaths) ? result.removedPaths.filter((path) => typeof path === "string" && path.startsWith("/")) : [];
    if (removed.length && this.options.removed) {
      // Outside the instance queue, before the change is reported done. The
      // files are gone either way; a failure here is logged, not reported
      // as a failed delete.
      await this.options.removed(removed)
        .catch((error) => this.options.log?.("aws.disk.forget-failed", { message: error instanceof Error ? error.message : String(error) }));
    }
    return result;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Where the work goes: the instance's own machine, or SSH. */
  private async target(): Promise<DiskTarget> {
    const machine = await this.options.machine?.();
    if (machine) return { key: machine.key, machine: machine.run };
    const worker = await this.options.worker();
    return { key: worker.hostKeyAlias ?? worker.host ?? "", worker };
  }

  private async run<T>(target: DiskTarget, request: Omit<AwsInstanceDiskRequest, "root" | "data">, timeoutMs: number, retry: boolean): Promise<T> {
    if (target.machine) return checkedAnswer<T>(await target.machine(machineDiskRequest(request)));
    const worker = target.worker!;
    const program = await this.options.program();
    const script = awsInstanceDiskScript({ ...request, root: program.root, data: program.data });
    const remoteSeconds = Math.max(1, Math.floor((timeoutMs - REMOTE_MARGIN_MS) / 1000));
    // GNU timeout stops python3 and every du or git it started.
    const remoteCommand = `command -v timeout >/dev/null 2>&1 && exec timeout -k 10 ${remoteSeconds} python3 - || exec python3 -`;
    const call = (): Promise<string> => this.exec(worker, remoteCommand, script, timeoutMs);
    let stdout: string;
    try {
      // Only a connection that failed to open is tried again: a pass that ran
      // out of time would only run out of time again, on top of itself.
      stdout = retry ? await runWithSshRetries(call, { attempts: 3, isTransient: connectionFailure }) : await call();
    } catch (error) {
      throw new Error(diskCommandError(error));
    }
    return checkedAnswer<T>(parseLastJson(stdout));
  }
}

type DiskTarget = { key: string; worker?: CloudRunWorkerSettings; machine?: (request: MachineDiskRequest) => Promise<unknown> };

/** The disk script's answer, the same from SSH and from the machine. */
function checkedAnswer<T>(value: unknown): T {
  const parsed = value as ({ ok?: boolean; error?: string } & T) | undefined;
  if (!parsed || typeof parsed !== "object") throw new Error("The instance did not answer with its disk details. Try again.");
  if (parsed.ok === false) throw new Error(parsed.error ? `The instance refused: ${parsed.error}.` : "The instance refused the request.");
  return parsed;
}

/** The request as the machine's catalog takes it. */
function machineDiskRequest(request: Omit<AwsInstanceDiskRequest, "root" | "data">): MachineDiskRequest {
  switch (request.mode) {
    case "report": return { mode: "report" };
    case "list": return { mode: "list", arg: typeof request.arg === "string" ? request.arg : "" };
    case "clean": return { mode: "clean", arg: request.arg as AwsDiskCleanCategory };
    case "delete": return { mode: "delete", arg: request.arg as string[], withWork: (request.withWork ?? {}) as AwsDiskChosenWork };
  }
}

function validChosenWork(withWork: unknown, paths: string[]): withWork is AwsDiskChosenWork {
  if (!withWork || typeof withWork !== "object" || Array.isArray(withWork)) return false;
  return Object.entries(withWork).every(([path, kinds]) => paths.includes(path)
    && Array.isArray(kinds) && kinds.length > 0 && kinds.every((kind) => WORK_REASONS.includes(kind)));
}

function connectionFailure(error: unknown): boolean {
  return !(error instanceof CommandError && (error.result.timedOut || error.result.exitCode === 124)) && isTransientSshError(error);
}

export function parseLastJson(stdout: string): unknown {
  const lines = stdout.trim().split("\n").reverse();
  for (const line of lines) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try { return JSON.parse(text); } catch { /* keep looking */ }
  }
  return undefined;
}

export function diskCommandError(error: unknown): string {
  if (error instanceof CommandError) {
    if (error.result.timedOut || error.result.exitCode === 124) return "The instance took too long to answer. Try again.";
    const detail = commandFailureDetail(error);
    return detail ? `The instance could not run the disk check: ${detail}` : "The instance could not run the disk check.";
  }
  return error instanceof Error ? error.message : String(error);
}

const defaultExec: AwsInstanceDiskExec = async (settings, remoteCommand, script, timeoutMs) => {
  const worker = cloudRunWorkerTargetFromSettings(settings);
  if (!worker) throw new Error("The AWS instance did not provide an address to connect to.");
  const result = await runCommand("ssh", [...cloudRunSshOptionArgs(worker), buildCloudRunSshTarget(worker), remoteCommand], {
    input: script,
    timeoutMs
  });
  return result.stdout;
};
