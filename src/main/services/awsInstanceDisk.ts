import type {
  AwsDiskChangeResult,
  AwsDiskChosenWork,
  AwsDiskCleanCategory,
  AwsDiskListing,
  AwsDiskReport
} from "../../shared/types";
import type { MachineDiskRequest } from "../../shared/machineMaintenance";

const REUSE_MS = 10 * 60_000;
const MAX_DELETE_PATHS = 500;
const CLEAN_CATEGORIES: readonly AwsDiskCleanCategory[] = ["program-logs", "caches", "program-versions", "system-logs"];
const WORK_REASONS: readonly string[] = ["worktree", "changes", "unpushed"];

export interface AwsInstanceDiskOptions {
  /** The instance's own machine: it does the work, asked through the User's
   *  server (agreement «единый механизм…», 2.8). `key` names the instance.
   *  Undefined while it cannot be asked (an instance set up over SSH whose
   *  machines have not moved to the server yet). */
  machine: () => Promise<{ key: string; run: (request: MachineDiskRequest) => Promise<unknown> } | undefined>;
  log?: (event: string, data: Record<string, unknown>) => void;
  /** Told what a change removed, before the change is reported done, so a
   *  project copy that went is forgotten before the User sends anything. */
  removed?: (paths: string[]) => Promise<void>;
}

/** Measures, cleans and browses the AWS instance's disk for Settings. Every
 *  rule about what may be removed lives on the instance's machine. One
 *  request reaches the instance at a time: two passes over a small disk at
 *  once only slow each other and the agents working there. */
export class AwsInstanceDiskService {
  private queue: Promise<unknown> = Promise.resolve();
  /** Changes asked for so far. Requests run in the order they are made, so
   *  a measurement asked for before the latest change measured the disk
   *  before it: it is neither kept nor handed to a caller wanting fresh numbers. */
  private changes = 0;
  /** The last measurement, kept so Settings opens with numbers at once. */
  private last?: { instanceKey: string; report: AwsDiskReport };
  private measuring?: { instanceKey: string; changes: number; promise: Promise<AwsDiskReport> };

  constructor(private readonly options: AwsInstanceDiskOptions) {}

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
    const promise = this.serial(() => this.run<AwsDiskReport>(target, { mode: "report" }))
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
    return this.serial(async () => this.run<AwsDiskListing>(await this.target(), { mode: "list", arg: path ?? "" }));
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

  private async change(request: MachineDiskRequest, logged: (result: AwsDiskChangeResult) => void): Promise<AwsDiskChangeResult> {
    this.changes += 1;
    this.last = undefined;
    const result = await this.serial(async () => {
      const outcome = await this.run<AwsDiskChangeResult>(await this.target(), request);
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

  /** The instance's own machine, through the server. */
  private async target(): Promise<DiskTarget> {
    const machine = await this.options.machine();
    if (!machine) throw new Error("The program on your cloud machine is being updated to work through your server. Try again in a few minutes.");
    return { key: machine.key, machine: machine.run };
  }

  private async run<T>(target: DiskTarget, request: MachineDiskRequest): Promise<T> {
    return checkedAnswer<T>(await target.machine(request));
  }
}

type DiskTarget = { key: string; machine: (request: MachineDiskRequest) => Promise<unknown> };

/** The machine's answer, checked. */
function checkedAnswer<T>(value: unknown): T {
  const parsed = value as ({ ok?: boolean; error?: string } & T) | undefined;
  if (!parsed || typeof parsed !== "object") throw new Error("The instance did not answer with its disk details. Try again.");
  if (parsed.ok === false) throw new Error(parsed.error ? `The instance refused: ${parsed.error}.` : "The instance refused the request.");
  return parsed;
}

function validChosenWork(withWork: unknown, paths: string[]): withWork is AwsDiskChosenWork {
  if (!withWork || typeof withWork !== "object" || Array.isArray(withWork)) return false;
  return Object.entries(withWork).every(([path, kinds]) => paths.includes(path)
    && Array.isArray(kinds) && kinds.length > 0 && kinds.every((kind) => WORK_REASONS.includes(kind)));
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
