import type { AwsSetupStep } from "./awsWorker";
import type { CloudCliKind, CloudRunWorkerDoctorReport } from "./cloudRuns";

/** What the setup of a remote VM goes through (mockup B5): its connection,
 *  its program, the tools when some are missing, then each sign-in. */
export type RemoteVmSetupStepId = "connection" | "program" | "tools" | "sign-in-codex" | "sign-in-claude" | "sign-in-grok";

export interface RemoteVmSetupStep extends Omit<AwsSetupStep, "id"> {
  id: RemoteVmSetupStepId;
}

/**
 * Finish setup of one remote VM, as its window shows it. Everything goes
 * through the User's server: the checks and the tools are operations of the
 * VM's machine, each sign-in is its CLI's own on the VM.
 */
export interface RemoteVmSetupSnapshot {
  operationId: string;
  machineId: string;
  phase: "running" | "done" | "error";
  message: string;
  steps: RemoteVmSetupStep[];
  /** The sign-in that waits on the User now: its page and code. */
  authProvider?: CloudCliKind;
  authRequestId?: string;
  authUrl?: string;
  authCode?: string;
  /** The checks the setup ended with, so the VM's row is current at once. */
  report?: CloudRunWorkerDoctorReport;
}
