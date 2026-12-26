import { useEffect, useState } from "react";
import type { MachineListResult } from "../../shared/machineLink";
import { reportAfterSignIn } from "../../shared/machineAccounts";
import type { CloudRunWorkerDoctorReport } from "../../shared/types";
import { remoteVms } from "../components/settings/machines-remote-vm";
import { cleanIpcError } from "../lib/ipc-error";

const REUSE_MS = 5 * 60_000;
const SIGN_IN_CHECKS = new Set(["codex-auth", "claude-auth", "grok-auth"]);
/** The last checks of each remote VM, kept across visits to Machines and
 *  shared with the sidebar's mark, which hears of each new one. */
const lastChecked = new Map<string, { at: number; report: CloudRunWorkerDoctorReport }>();
/** Why a VM's checks failed, while it has none. */
const lastFailure = new Map<string, string>();
const heard = new Set<() => void>();
/** The VMs whose checks are under way: a VM is never asked twice at once,
 *  however often the list comes again. */
const checking = new Set<string>();
export function forgetRemoteVmChecks(): void { lastChecked.clear(); lastFailure.clear(); checking.clear(); }
function accept(machineId: string, report: CloudRunWorkerDoctorReport): void {
  lastChecked.set(machineId, { at: Date.now(), report });
  lastFailure.delete(machineId);
  for (const listener of heard) listener();
}

export interface RemoteVmChecks { report?: CloudRunWorkerDoctorReport; error?: string }

/** What a remote VM still needs, by its checks: a sign-in (mockup B4), or
 *  tools as well. Its sign-in checks only warn, so only a pass counts. */
export type RemoteVmNeed = "sign-ins" | "setup";
export function remoteVmNeed(report: CloudRunWorkerDoctorReport | undefined): RemoteVmNeed | undefined {
  if (!report) return undefined;
  if (report.checks.some((check) => check.status === "fail" && !SIGN_IN_CHECKS.has(check.id))) return "setup";
  return report.checks.some((check) => SIGN_IN_CHECKS.has(check.id) && check.status !== "pass") ? "sign-ins" : undefined;
}

/**
 * What each connected remote VM still needs, by its checks: each is checked
 * through the server when Machines or the app opens and whenever it connects
 * (as the AWS instance is), at most every 5 minutes; a setup's end brings its
 * checks with it. `version` changes with every new check.
 */
export function useRemoteVmNeeds(list: MachineListResult | undefined): {
  need: (machineId: string) => RemoteVmNeed | undefined;
  checks: (machineId: string) => RemoteVmChecks;
  version: number;
} {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const listener = (): void => setVersion((count) => count + 1);
    heard.add(listener);
    const off = window.consensus.onRemoteVmSetupProgress((snapshot) => { if (snapshot.report) accept(snapshot.machineId, snapshot.report); });
    const offAccounts = window.consensus.onMachineAccountSignInProgress((signIn) => {
      const kept = lastChecked.get(signIn.machineId);
      const report = signIn.phase === "ended" && kept ? reportAfterSignIn(kept.report, signIn) : undefined;
      if (report) accept(signIn.machineId, report);
    });
    return () => { heard.delete(listener); off(); offAccounts(); };
  }, []);
  // Sorted: the list comes again with its machines in another order, which
  // asked every VM again several times a second (e2e, 2026-12-19).
  const connected = remoteVms(list).filter((machine) => list?.status.find((item) => item.machineId === machine.id)?.connected).map((machine) => machine.id).sort();
  useEffect(() => {
    for (const machineId of connected) {
      const kept = lastChecked.get(machineId);
      if (checking.has(machineId) || kept && Date.now() - kept.at < REUSE_MS) continue;
      checking.add(machineId);
      // A VM whose program cannot say yet shows no need rather than a guess.
      void window.consensus.checkRemoteVm(machineId).then((report) => accept(machineId, report)).catch((cause: unknown) => {
        lastFailure.set(machineId, cleanIpcError(cause));
        for (const listener of heard) listener();
      })
        .finally(() => checking.delete(machineId));
    }
  }, [connected.join(",")]);
  return {
    need: (machineId) => remoteVmNeed(lastChecked.get(machineId)?.report),
    checks: (machineId) => ({ report: lastChecked.get(machineId)?.report, error: lastFailure.get(machineId) }),
    version
  };
}

/**
 * The machines whose owner has not chosen yet what they get: their rows
 * offer Finish setup, which asks first (mockup H1), so a choice put off is
 * never lost. Read again whenever `key` changes (a page closed, a setup
 * ended).
 */
export function useWaitingForChoice(machineIds: readonly string[], key: string): ReadonlySet<string> {
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  const ids = machineIds.join("\n");
  useEffect(() => {
    let cancelled = false;
    void Promise.all(machineIds.map(async (id) => {
      const state = await window.consensus.getMachineSharing(id).catch(() => null);
      return state && !state.chosenAt ? [id] : [];
    })).then((found) => { if (!cancelled) setWaiting(new Set(found.flat())); });
    return () => { cancelled = true; };
  }, [ids, key]);
  return waiting;
}
