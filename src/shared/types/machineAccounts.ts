import type { CloudCliKind, CloudRunWorkerDoctorReport, CloudRunWorkerSetupProgress } from "./cloudRuns";

/** The account a CLI on a machine is signed in to, as far as it is known. */
export interface MachineAccountState {
  signedIn: boolean;
  /** Not every CLI, and not every version of the machine's program, says it. */
  email?: string;
}

export interface MachineAccountSignInRequest {
  machineId: string;
  provider: CloudCliKind;
  /** The account the machine's page shows now: what the result is compared with. */
  from: MachineAccountState;
}

/**
 * A CLI's own sign-in on a machine, asked for on the machine's page
 * (Settings → Machines, Accounts). `running` waits for the browser, `checking`
 * reads which account the machine is on now, `ended` has the result.
 */
export interface MachineAccountSignIn extends MachineAccountSignInRequest {
  id: string;
  phase: "running" | "checking" | "ended";
  message: string;
  authRequestId?: string;
  authUrl?: string;
  authCode?: string;
  outcome?: NonNullable<CloudRunWorkerSetupProgress["signInOutcome"]>;
  /** The machine's checks after the sign-in. A cancelled one of a CLI that
   *  keeps its account has ended before they are in. */
  report?: CloudRunWorkerDoctorReport;
  /** Why the checks after it failed. */
  checkError?: string;
  endedAt?: number;
}
