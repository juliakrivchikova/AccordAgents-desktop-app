import { useEffect, useState } from "react";
import type { MachineListResult } from "../../../shared/machineLink";
import type { CloudRunWorkerDoctorReport, RemoteVmSetupSnapshot } from "../../../shared/types";
import type { MachineFirstChoice } from "../../../shared/machineSharing";
import { cleanIpcError } from "../../lib/ipc-error";
import { remoteVms } from "./machines-remote-vm";
import { useSetupWindow } from "./setup-steps";

const REUSE_MS = 5 * 60_000;
const SIGN_IN_CHECKS = new Set(["codex-auth", "claude-auth", "grok-auth"]);
/** The last checks of each remote VM, kept across visits to Machines. */
const lastChecked = new Map<string, { at: number; report: CloudRunWorkerDoctorReport }>();
/** The VMs whose checks are under way: a VM is never asked twice at once,
 *  however often the list comes again. */
const checking = new Set<string>();
export function forgetRemoteVmChecks(): void { lastChecked.clear(); checking.clear(); }

/** What a remote VM still needs, by its checks: a sign-in (mockup B4), or
 *  tools as well. Its sign-in checks only warn, so only a pass counts. */
export type RemoteVmNeed = "sign-ins" | "setup";
export function remoteVmNeed(report: CloudRunWorkerDoctorReport | undefined): RemoteVmNeed | undefined {
  if (!report) return undefined;
  if (report.checks.some((check) => check.status === "fail" && !SIGN_IN_CHECKS.has(check.id))) return "setup";
  return report.checks.some((check) => SIGN_IN_CHECKS.has(check.id) && check.status !== "pass") ? "sign-ins" : undefined;
}

/**
 * The remote VMs' checks and their Finish setup. Each connected VM is checked
 * through the server when Machines opens (as the AWS instance is), at most
 * every 5 minutes, so its row says what it needs; a setup's end brings its
 * checks with it. One setup window shows at a time: the one the User opened,
 * or one whose sign-in waits on the User.
 */
export function useRemoteVmSetup(list: MachineListResult | undefined) {
  const [reports, setReports] = useState<ReadonlyMap<string, CloudRunWorkerDoctorReport>>(() => new Map([...lastChecked].map(([id, kept]) => [id, kept.report])));
  const [setups, setSetups] = useState<ReadonlyMap<string, RemoteVmSetupSnapshot>>(new Map());
  const [shown, setShown] = useState<string>();
  const [error, setError] = useState<{ machineId: string; message: string }>();
  /** A VM whose owner chooses what it gets before its first setup (mockup H1). */
  const [choosing, setChoosing] = useState<string>();
  const accept = (machineId: string, report: CloudRunWorkerDoctorReport): void => {
    lastChecked.set(machineId, { at: Date.now(), report });
    setReports((current) => new Map(current).set(machineId, report));
  };

  useEffect(() => {
    let cancelled = false;
    const take = (snapshot: RemoteVmSetupSnapshot): void => {
      if (cancelled) return;
      setSetups((current) => new Map(current).set(snapshot.machineId, snapshot));
      if (snapshot.report) accept(snapshot.machineId, snapshot.report);
    };
    const off = window.consensus.onRemoteVmSetupProgress(take);
    // A setup that ran before Machines opened shows only while it runs.
    void window.consensus.listRemoteVmSetups().then((all) => { for (const snapshot of all) if (snapshot.phase === "running") take(snapshot); })
      .catch(() => undefined);
    return () => { cancelled = true; off(); };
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
      void window.consensus.checkRemoteVm(machineId).then((report) => accept(machineId, report)).catch(() => undefined)
        .finally(() => checking.delete(machineId));
    }
  }, [connected.join(",")]);

  const all = [...setups.values()];
  const asking = all.find((setup) => setup.phase === "running" && setup.authRequestId);
  const opened = shown ? setups.get(shown) : undefined;
  const operation = (opened?.phase === "running" ? opened : undefined) ?? asking ?? opened;
  const live = operation?.phase === "running";
  const window_ = useSetupWindow(operation, live);
  const run = (machineId: string, choice?: MachineFirstChoice): void => {
    setShown(machineId);
    window_.show();
    void window.consensus.setUpRemoteVm(machineId, choice)
      .then((snapshot) => setSetups((current) => current.get(machineId)?.operationId === snapshot.operationId ? current : new Map(current).set(machineId, snapshot)))
      .catch((failure: unknown) => setError({ machineId, message: cleanIpcError(failure) }));
  };
  // A VM that waits for its owner's choice asks for it first; one set up
  // before, or from before the choice existed, goes straight on.
  const start = (machineId: string): void => {
    setError(undefined);
    if (setups.get(machineId)?.phase === "running") { run(machineId); return; }
    void window.consensus.getMachineSharing(machineId)
      .then((state) => { if (state && !state.chosenAt) setChoosing(machineId); else run(machineId); })
      .catch((failure: unknown) => setError({ machineId, message: cleanIpcError(failure) }));
  };
  return {
    need: (machineId: string): RemoteVmNeed | undefined => remoteVmNeed(reports.get(machineId)),
    running: (machineId: string): boolean => setups.get(machineId)?.phase === "running",
    error,
    start,
    choice: {
      machineId: choosing,
      cancel: () => setChoosing(undefined),
      choose: (choice: MachineFirstChoice) => { const machineId = choosing; setChoosing(undefined); if (machineId) run(machineId, choice); }
    },
    dialog: { operation, live, open: window_.open, hide: window_.hide, retry: () => { if (operation) start(operation.machineId); } }
  };
}

export type RemoteVmSetupControl = ReturnType<typeof useRemoteVmSetup>;
