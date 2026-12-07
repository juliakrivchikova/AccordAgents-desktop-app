import { existsSync } from "node:fs";
import type { NativeSessionExecutor } from "../../shared/nativeCommands";
import { nativeHostIdentity, verifiedNativeHostReboot, type NativeHostIdentity } from "./nativeHostIdentity";
import { leaseProcesses, leaseProcessesGone, NativeProcessRegistry, openLeaseState, type NativeProcessLease } from "./nativeProcessRegistry";
import {
  hasLiveCapturedPosixProcesses, readOwnProcessIdentity, readPosixProcessTableAsync, terminateCapturedPosixProcesses,
  type CapturedPosixProcess, type PosixProcessRow
} from "./processTermination";

type ProcessTable = Map<number, PosixProcessRow>;

/** How long an orphaned process gets to end on SIGTERM, and then on SIGKILL. */
const ORPHAN_SIGNAL_GRACE_MS = 2_000;

/** A dead app is insufficient: its guardian must have closed the provider
 * tree, or the same OS host must have rebooted, or (on the same boot) its
 * supervisor and everything of its own must be gone, the proof the
 * supervisor itself stores. No timeout grants ownership. `true` says only
 * that nothing of it runs; the caller still never repeats what it did. */
export async function verifyNativeExecutorGone(executor: NativeSessionExecutor, registryPath: string): Promise<boolean> {
  const processes = await readPosixProcessTableAsync();
  if (!processes) return false;
  const app = processes.get(executor.pid);
  if (app?.startedAt === executor.startedAt && !app.state?.includes("Z")) return false;
  const registry = new NativeProcessRegistry(registryPath);
  await registry.init();
  const lease = await registry.get(`${executor.conversationId}:${executor.participantId}`);
  // No provider was admitted, or its supervisor has already verified closure.
  if (!lease || lease.phase === "closed") return true;
  const host = await nativeHostIdentity();
  if (verifiedNativeHostReboot(lease.host, host)) {
    await registry.update({ ...lease, phase: "closed", shutdownReason: "host-rebooted" });
    return true;
  }
  if (!host) return false;
  const neverStarted = lease.phase === "launching" && lease.launchGate === 1 && !hasLiveCapturedPosixProcesses([lease.supervisor], () => processes);
  if (!neverStarted && !leaseProcessesGone(lease, host, processes)) return false;
  try {
    await registry.update({ ...lease, phase: "closed", shutdownReason: neverStarted ? "never-started" : "processes-gone" });
    return true;
  } catch {
    // A start took the session meanwhile: its own lease decides next time.
    return false;
  }
}

export interface LeaseProcessesEnd {
  /** Processes of its own that were signalled. */
  signalled: number;
  /** Of those, the ones still running after SIGKILL. */
  survivors: number;
  /** Nothing of the lease runs any more (leaseProcessesGone). */
  gone: boolean;
  /** Pids in its provider's old process group that cannot be proven its own
   *  (leaseProcesses): never signalled, and they keep nothing. */
  unproven: number[];
}

/**
 * Ends what an orphaned lease has of its own (leaseProcesses), SIGTERM first,
 * SIGKILL after a bounded wait: each process only while its pid still carries
 * the start time recorded for it. What is found of its own on any sample is
 * named then, so a SIGKILL after its provider went still reaches exactly
 * those. Nothing is found by name; the supervisor and the app that started
 * the lease are never among them.
 */
export async function endLeaseProcesses(lease: NativeProcessLease, host: NativeHostIdentity,
  readTable: () => Promise<ProcessTable | undefined>, graceMs = ORPHAN_SIGNAL_GRACE_MS): Promise<LeaseProcessesEnd> {
  const named = new Map<string, CapturedPosixProcess>();
  const name = (rows: ProcessTable): void => {
    for (const identity of leaseProcesses(lease, rows).owned) named.set(`${identity.pid}:${identity.startedAt}`, identity);
  };
  const ended = (rows: ProcessTable | undefined): boolean => Boolean(rows && running([...named.values()], rows).length === 0 && leaseProcessesGone(lease, host, rows));
  let rows = await readTable();
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (!rows) break;
    name(rows);
    const targets = running([...named.values()], rows);
    if (targets.length === 0) break;
    const current: ProcessTable = rows;
    terminateCapturedPosixProcesses(targets, signal, () => current);
    const until = Date.now() + graceMs;
    do {
      await new Promise((resolve) => setTimeout(resolve, 100));
      rows = await readTable();
      if (rows) name(rows);
    } while (Date.now() < until && !ended(rows));
  }
  // What SIGKILL reached is gone once it has been reaped.
  const settled = Date.now() + 500;
  while (!ended(rows) && Date.now() < settled) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    rows = await readTable();
  }
  return {
    signalled: named.size,
    survivors: rows ? running([...named.values()], rows).length : named.size,
    gone: ended(rows),
    unproven: rows ? leaseProcesses(lease, rows).unproven.map((item) => item.pid) : []
  };
}

export interface OrphanedSessionEnd {
  /** Processes of its own a lost supervisor left running, signalled now. */
  processes: number;
  /** Of those, the ones that still run after SIGKILL. */
  survivors: number;
  /** Nothing of the lease (of `generation`, when given) runs any more. */
  gone: boolean;
  /** Left in its provider's old process group, not provably its own: never
   *  signalled, and they do not hold its next start. */
  unproven: number[];
  /** Why nothing could be checked: there is no proof either way. */
  unchecked?: string;
}

/**
 * What a supervisor of this session left running when it died (the app was
 * quit or crashed with it, or this app lost it): nothing reads those
 * processes, so they are ended (endLeaseProcesses). A session that another
 * running app instance owns, one a live supervisor still holds, and one whose
 * host or boot is not this one's are left alone. The lease stays as it is:
 * the session's next start finds its processes gone and closes it.
 *
 * `gone` says that nothing of the lease (of `generation`, when given) runs any
 * more: closed by its supervisor, taken over by a later start that proved it,
 * or ended here. A member's Stop reports the rest; a handle that lost its
 * supervisor confirms its close with `gone`.
 */
export async function endOrphanedNativeSession(registryPath: string, scope: string, generation?: number): Promise<OrphanedSessionEnd> {
  const none = { processes: 0, survivors: 0, unproven: [] };
  if (!existsSync(registryPath)) return { ...none, gone: false };
  const registry = new NativeProcessRegistry(registryPath);
  await registry.init();
  const lease = await registry.get(scope);
  if (!lease || lease.phase === "closed" || (generation !== undefined && lease.generation !== generation)) return { ...none, gone: true };
  const [host, owner, rows] = await Promise.all([nativeHostIdentity(), readOwnProcessIdentity(), readPosixProcessTableAsync()]);
  if (!host || !owner || !rows) return { ...none, gone: false, unchecked: "the process table or this host's identity could not be read" };
  const state = openLeaseState(lease, host, owner, rows);
  switch (state) {
    case "orphaned": {
      const ended = await endLeaseProcesses(lease, host, readPosixProcessTableAsync);
      return { processes: ended.signalled, survivors: ended.survivors, gone: ended.gone, unproven: ended.unproven };
    }
    case "processes-gone":
      return { ...none, gone: true, unproven: leaseProcesses(lease, rows).unproven.map((item) => item.pid) };
    case "never-started":
      return { ...none, gone: true };
    case "unverified":
      return { ...none, gone: false, unchecked: "its earlier executor recorded no host and boot, so its process ids cannot be trusted" };
    // Its live supervisor or the other app closes it.
    case "other-instance":
    case "own-executor":
    case "closing":
      return { ...none, gone: false };
    default: {
      const unknown: never = state;
      throw new Error(`Unknown native lease state: ${String(unknown)}`);
    }
  }
}

function running(identities: CapturedPosixProcess[], rows: ProcessTable): CapturedPosixProcess[] {
  return identities.filter((identity) => {
    const row = rows.get(identity.pid);
    return row?.startedAt === identity.startedAt && !row.state?.startsWith("Z");
  });
}
