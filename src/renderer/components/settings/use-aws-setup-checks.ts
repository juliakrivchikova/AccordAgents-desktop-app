import { useEffect, useRef, useState } from "react";
import { reportAfterSignIn } from "../../../shared/machineAccounts";
import type { CloudRunWorkerDoctorReport, MachineAccountSignIn } from "../../../shared/types";
import { cleanError } from "./aws-shared";
import { setupItems } from "./aws-setup-items";
import { publishAwsAttention } from "./use-aws-attention";

const REUSE_MS = 5 * 60_000;
/** The last checks, kept across visits for the instance they were made on. */
let lastChecked: { instanceId?: string; at: number; report: CloudRunWorkerDoctorReport } | undefined;
export function forgetAwsSetupChecks(): void { lastChecked = undefined; }

export interface AwsSetupChecks {
  report: CloudRunWorkerDoctorReport | undefined;
  checking: boolean;
  error: string | undefined;
  check: () => Promise<void>;
  /** A setup run from the Setup section reports the checks it ended with. */
  accept: (report: CloudRunWorkerDoctorReport) => void;
  fail: (error: string | undefined) => void;
}

/**
 * What the agents need on the instance, checked when Machines opens (as the
 * AWS page did on every visit) and after every setup, so the mark on the
 * instance is current before the User opens its page.
 */
export function useAwsSetupChecks(props: { running: boolean; instanceId?: string; machineId?: string; finishedSetup?: string; settingUp: boolean }): AwsSetupChecks {
  const kept = lastChecked?.instanceId === props.instanceId ? lastChecked : undefined;
  const [report, setReport] = useState<CloudRunWorkerDoctorReport | undefined>(kept?.report);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const accept = (next: CloudRunWorkerDoctorReport): void => {
    lastChecked = { instanceId: props.instanceId, at: Date.now(), report: next };
    if (mounted.current) setReport(next);
  };
  const check = async (): Promise<void> => {
    setChecking(true);
    setError(undefined);
    try {
      const next = await window.consensus.diagnoseCloudRunWorker();
      // The instance could not be asked: what is known of it stays.
      if (!next.ok && !next.checks.length) throw new Error(next.message);
      accept(next);
    } catch (cause) {
      if (mounted.current) setError(cleanError(cause));
    } finally {
      if (mounted.current) setChecking(false);
    }
  };
  useEffect(() => {
    if (!props.running) return;
    const fresh = lastChecked?.instanceId === props.instanceId ? lastChecked : undefined;
    if (!fresh) setReport(undefined);
    if (!fresh || Date.now() - fresh.at > REUSE_MS) void check();
  }, [props.running, props.instanceId]);
  // An account switched on the page (or while it was closed) ends with checks of its own.
  useEffect(() => {
    if (!props.machineId) return;
    const take = (signIn: MachineAccountSignIn): void => {
      const kept = lastChecked?.instanceId === props.instanceId ? lastChecked : undefined;
      if (signIn.machineId !== props.machineId || !signIn.endedAt || signIn.endedAt < (kept?.at ?? 0)) return;
      const next = reportAfterSignIn(kept?.report, signIn);
      if (next) accept(next);
    };
    const off = window.consensus.onMachineAccountSignInProgress(take);
    void window.consensus.listMachineAccountSignIns().then((all) => all.forEach(take)).catch(() => undefined);
    return off;
  }, [props.machineId, props.instanceId]);
  // A setup that just finished changed what is installed and signed in.
  useEffect(() => { if (props.running && props.finishedSetup) void check(); }, [props.finishedSetup]);

  const required = report ? setupItems(report.checks).filter((item) => !item.ok && item.required).length : 0;
  // What a running setup has not reached yet is not a problem.
  useEffect(() => { publishAwsAttention("setup", props.running && !props.settingUp && required > 0); }, [props.running, props.settingUp, required]);
  return { report, checking, error, check, accept, fail: (next) => { if (mounted.current) setError(next); } };
}
