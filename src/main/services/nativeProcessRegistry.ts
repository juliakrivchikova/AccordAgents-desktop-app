import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { DatabaseFileGuard } from "./databaseFileGuard";
import { systemSqliteExecutable } from "./sqliteCli";
import { oneStatementPerLine } from "./sqliteStatements";
import path from "node:path";
import { capturePosixDescendantsFromTable, hasLiveCapturedPosixProcesses, type CapturedPosixProcess, type PosixProcessRow } from "./processTermination";
import type { NativeHostIdentity } from "./nativeHostIdentity";

const initializing = new Map<string, Promise<void>>();
/** Each deployment keeps its registry under this name in its user-data
 *  directory; other deployments on the host find it there. */
export const NATIVE_PROCESS_REGISTRY_FILE = "native-processes.sqlite3";

/** Windows runs providers without the registry: its supervisor is a POSIX
 *  shell, and there is no POSIX process table to check leases against. */
export function usesNativeProcessRegistry(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

class NativeRegistryError extends Error {
  constructor(message: string, readonly busy: boolean) { super(message); }
}

export interface NativeProcessLease {
  scope: string;
  generation: number;
  token: string;
  supervisor: CapturedPosixProcess;
  parent: CapturedPosixProcess;
  phase: "launching" | "running" | "closed";
  provider?: CapturedPosixProcess;
  descendants: CapturedPosixProcess[];
  host?: NativeHostIdentity;
  /** A shell gate cannot exec the provider before the running receipt commits. */
  launchGate?: 1;
  shutdownReason?: NativeShutdownReason;
}

/** Why a lease was closed. `orphans-terminated`: its supervisor died without
 *  closing it, and a later start ended what it recorded that still ran. */
const SHUTDOWN_REASONS = ["processes-gone", "host-rebooted", "never-started", "orphans-terminated"] as const;
export type NativeShutdownReason = typeof SHUTDOWN_REASONS[number];

/**
 * What of a lease runs now, by the one rule every check and every signal
 * uses. Its own (`owned`): its provider and each process it recorded, while
 * the pid still carries the start time recorded for it; their children, by
 * their parent pids; and the members of its provider's process group while
 * that group is provably the one the provider started: the recorded provider
 * leads it, or a process of its own is still in it (a group, and so its id,
 * lasts while any member does). A group with neither may have ended while
 * nobody watched and its id gone to an unrelated process's group (a daemon's
 * fork, a pipeline): its members are `unproven`, never signalled, and keep
 * nothing. A group whose leader's pid now names another process is not
 * followed at all. `watched`: the supervisor, sampling its own provider with
 * no gap, follows the group after its leader exits, as it always has.
 */
export function leaseProcesses(lease: NativeProcessLease, rows: Map<number, PosixProcessRow>, watched = false): { owned: CapturedPosixProcess[]; unproven: CapturedPosixProcess[] } {
  const live = (identity: CapturedPosixProcess): boolean => {
    const row = rows.get(identity.pid);
    return row?.startedAt === identity.startedAt && !row.state?.startsWith("Z");
  };
  const key = (identity: CapturedPosixProcess): string => `${identity.pid}:${identity.startedAt}`;
  const owned = new Map<string, CapturedPosixProcess>();
  const provider = lease.provider;
  for (const identity of [...(provider ? [provider] : []), ...capturePosixDescendantsFromTable(provider?.pid, rows, lease.descendants, provider)]) {
    if (live(identity)) owned.set(key(identity), identity);
  }
  const unproven: CapturedPosixProcess[] = [];
  const leader = provider && rows.get(provider.pid);
  if (!provider || (leader && leader.startedAt !== provider.startedAt)) return { owned: [...owned.values()], unproven };
  const proven = watched || [...owned.values()].some((identity) => rows.get(identity.pid)?.pgid === provider.pid);
  for (const row of rows.values()) {
    if (row.pgid !== provider.pid || row.state?.startsWith("Z")) continue;
    const identity = { pid: row.pid, startedAt: row.startedAt };
    if (proven) owned.set(key(identity), identity);
    else if (!owned.has(key(identity))) unproven.push(identity);
  }
  return { owned: [...owned.values()], unproven };
}

function sameHostAndBoot(lease: NativeProcessLease, host: NativeHostIdentity): boolean {
  return lease.host?.machine === host.machine && lease.host.boot === host.boot;
}

/**
 * Whether nothing of a lease runs any more: its supervisor and everything of
 * its own (leaseProcesses).
 *
 * Without the supervisor this is the same proof the supervisor writes as
 * `processes-gone` when it closes a lease itself. With it, it is the proof
 * for a supervisor that was killed before it could write that receipt (a
 * crashed runtime under systemd takes its whole service with it). The pids
 * mean something only on the boot that recorded them, so a lease from an
 * unknown or another boot is never proven gone here.
 */
export function leaseProcessesGone(lease: NativeProcessLease, host: NativeHostIdentity, rows: Map<number, PosixProcessRow>): boolean {
  if (!sameHostAndBoot(lease, host)) return false;
  if (hasLiveCapturedPosixProcesses([lease.supervisor], () => rows)) return false;
  return leaseProcesses(lease, rows).owned.length === 0;
}

/** What a lease an earlier executor left open means for a new one, on the
 *  same host and boot it recorded (or one that recorded none):
 *  - `never-started`: its supervisor died before its gate opened, so no
 *    provider ran;
 *  - `other-instance`: the app that started it still runs, and keeps it;
 *  - `own-executor`: `owner` (this app) has a supervisor holding it;
 *  - `processes-gone`: nothing it recorded runs any more;
 *  - `closing`: its app is gone and its supervisor still closes it;
 *  - `orphaned`: its supervisor is gone without closing it, and what it
 *    recorded still runs, with nothing reading it;
 *  - `unverified`: a lease with no host and boot, whose pids cannot be
 *    trusted: nothing is signalled for it. */
export type OpenLeaseState = "never-started" | "other-instance" | "own-executor" | "processes-gone" | "closing" | "orphaned" | "unverified";

/** `owner` is the app process a new supervisor would belong to: the same app
 *  that lost its supervisor gets its sessions back, another one never. Only
 *  `closing` and `orphaned` lead to a signal, and both need its pids to be
 *  from this host and boot. */
export function openLeaseState(lease: NativeProcessLease, host: NativeHostIdentity, owner: CapturedPosixProcess,
  rows: Map<number, PosixProcessRow>): OpenLeaseState {
  const alive = (identity: CapturedPosixProcess): boolean => hasLiveCapturedPosixProcesses([identity], () => rows);
  const supervisorAlive = alive(lease.supervisor);
  if (lease.phase === "launching" && lease.launchGate === 1 && !supervisorAlive) return "never-started";
  const ownedHere = lease.parent.pid === owner.pid && lease.parent.startedAt === owner.startedAt;
  if (!ownedHere && alive(lease.parent)) return "other-instance";
  if (!sameHostAndBoot(lease, host)) return supervisorAlive && ownedHere ? "own-executor" : "unverified";
  if (leaseProcessesGone(lease, host, rows)) return "processes-gone";
  if (supervisorAlive) return ownedHere ? "own-executor" : "closing";
  return "orphaned";
}

/** A process receipt contains identities only, never CLI arguments, environment,
 * prompts or output. SQLite arbitrates competing processes; timeouts never
 * release ownership. The supervisor is responsible for proving termination. */
export class NativeProcessRegistry {
  /** Once the registry existed, a deleted one is never made again empty
   *  (databaseFileGuard.ts); another deployment's, read only, is not guarded. */
  private readonly fileGuard?: DatabaseFileGuard;

  /** `readOnly` with a `timeoutMs` reads another deployment's registry:
   *  nothing is written to it, and a stalled file cannot hold the reader. */
  constructor(readonly dbPath: string, readonly sqliteExecutable = systemSqliteExecutable(),
    private readonly access: { readOnly?: boolean; timeoutMs?: number } = {}) {
    if (!access.readOnly) this.fileGuard = new DatabaseFileGuard(dbPath);
  }

  /** Makes the registry's folder, unless the registry was there and went
   *  (with the app's data): that folder is not made again. */
  async makeFolder(mode: number): Promise<void> {
    const make = async (): Promise<void> => { await mkdir(path.dirname(this.dbPath), { recursive: true, mode }); };
    await (this.fileGuard ? this.fileGuard.run(make) : make());
  }

  init(): Promise<void> {
    const key = JSON.stringify([path.resolve(this.dbPath), this.sqliteExecutable]);
    const pending = initializing.get(key);
    if (pending) return pending;
    const work = this.initializeDatabase().finally(() => { if (initializing.get(key) === work) initializing.delete(key); });
    initializing.set(key, work);
    return work;
  }

  private async initializeDatabase(): Promise<void> {
    const deadline = performance.now() + 5000;
    for (;;) {
      try {
        await this.query(`pragma journal_mode = wal;
          create table if not exists native_provider_processes (
            scope text primary key, generation integer not null, token text not null,
            phase text not null check(phase in ('launching','running','closed')), receipt text not null
          );`, "initialization");
        return;
      } catch (error) {
        // WAL mode changes can return BUSY immediately despite busy_timeout.
        // Only this idempotent schema setup is retried, in a fresh connection;
        // ownership acquisition and external execution are never replayed.
        if (!(error instanceof NativeRegistryError) || !error.busy || performance.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
  }

  async get(scope: string): Promise<NativeProcessLease | undefined> {
    const rows = await this.query<{ receipt: string }>(`select receipt from native_provider_processes where scope = ${quote(scope)};`);
    return rows[0] ? readLease(rows[0].receipt) : undefined;
  }

  async openLeases(afterScope = ""): Promise<NativeProcessLease[]> {
    const rows = await this.query<{ receipt: string }>(`select receipt from native_provider_processes
      where phase!='closed' and scope>${quote(afterScope)} order by scope limit 100;`);
    return rows.map(row => readLease(row.receipt));
  }

  async acquire(input: Omit<NativeProcessLease, "generation" | "phase" | "descendants" | "provider">): Promise<NativeProcessLease | undefined> {
    const receipt = JSON.stringify({ ...input, phase: "launching", descendants: [] });
    const rows = await this.query<{ receipt: string }>(`begin immediate;
      insert into native_provider_processes(scope,generation,token,phase,receipt)
      values (${quote(input.scope)},1,${quote(input.token)},'launching',json_set(${quote(receipt)},'$.generation',1))
      on conflict(scope) do update set generation = generation + 1, token = excluded.token,
        phase = excluded.phase, receipt = json_set(excluded.receipt,'$.generation',generation + 1)
        where phase = 'closed'
      returning receipt;
      commit;`);
    return rows[0] ? readLease(rows[0].receipt) : undefined;
  }

  async update(lease: NativeProcessLease): Promise<void> {
    const rows = await this.query<{ scope: string }>(`update native_provider_processes
      set phase = ${quote(lease.phase)}, receipt = ${quote(JSON.stringify(lease))}
      where scope = ${quote(lease.scope)} and token = ${quote(lease.token)} and generation = ${lease.generation}
        and phase != 'closed' returning scope;`);
    if (!rows.length) throw new Error("The native process lease changed before its receipt could be stored.");
  }

  private query<T>(sql: string, operation = "query"): Promise<T[]> {
    return this.fileGuard ? this.fileGuard.run(() => this.run<T>(sql, operation)) : this.run<T>(sql, operation);
  }

  private run<T>(sql: string, operation: string): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const child = execFile(this.sqliteExecutable, ["-batch", "-bail", "-json", ...(this.access.readOnly ? ["-readonly"] : []), "-cmd", ".timeout 5000", this.dbPath],
        { encoding: "utf8", maxBuffer: 2 * 1024 * 1024, ...(this.access.timeoutMs ? { timeout: this.access.timeoutMs } : {}) }, (error, stdout, stderr) => {
          if (error) { reject(new NativeRegistryError(`The native process receipt ${operation} failed: ${error.message}`, /(?:database is (?:locked|busy)|database table is locked).*\([56]\)/.test(stderr))); return; }
          try { resolve(stdout.trim() ? JSON.parse(stdout) as T[] : []); } catch { reject(new Error("The native process receipt query returned invalid data.")); }
        });
      child.stdin?.on("error", reject);
      child.stdin?.end(oneStatementPerLine(`pragma synchronous = full; pragma fullfsync = on; ${sql}`));
    });
  }
}

function readLease(json: string): NativeProcessLease {
  const value = JSON.parse(json) as NativeProcessLease;
  const identity = (item: CapturedPosixProcess | undefined): boolean => Boolean(item && Number.isSafeInteger(item.pid) && item.pid > 0 && typeof item.startedAt === "string" && item.startedAt);
  if (!value || typeof value.scope !== "string" || typeof value.token !== "string" || !value.token ||
      !Number.isSafeInteger(value.generation) || value.generation < 1 || !identity(value.supervisor) || !identity(value.parent) ||
      !["launching", "running", "closed"].includes(value.phase) || !Array.isArray(value.descendants) || !value.descendants.every(identity) ||
      (value.provider !== undefined && !identity(value.provider)) || (value.phase === "running" && !value.provider)) {
    throw new Error("The native process receipt is corrupt; ownership cannot be inferred.");
  }
  if (value.host && (!/^[a-f0-9]{64}$/.test(value.host.machine) || !/^[a-f0-9-]{32,36}$/.test(value.host.boot))) {
    throw new Error("The native process host identity is corrupt.");
  }
  if ((value.launchGate !== undefined && value.launchGate !== 1) || (value.shutdownReason !== undefined &&
      !(SHUTDOWN_REASONS as readonly string[]).includes(value.shutdownReason))) {
    throw new Error("The native process shutdown receipt is corrupt.");
  }
  return value;
}

function quote(value: string): string { return `'${value.replace(/'/g, "''")}'`; }
