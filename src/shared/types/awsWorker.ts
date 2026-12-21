import type { CloudCliKind, CloudRunWorkerDoctorReport } from "./cloudRuns";

export interface AwsWorkerHandleInfo {
  instanceId: string;
  securityGroupId: string;
  // keyName is retained for stored-settings compatibility and mirrors the
  // device-local access key name for new handles.
  keyName: string;
  accessKeyName?: string;
  launchKeyName?: string;
  region: string;
  instanceType: string;
  rootVolumeSizeGb?: number;
  rootVolumeId?: string;
  availabilityZone?: string;
  vCpu?: number;
  memoryMiB?: number;
  adopted?: boolean;
  // The public address the instance had when it was last seen running. An AWS
  // box gets a new one on every stop/start, so stored run/session handles go
  // stale; this is the one place that tracks where the machine is NOW.
  lastKnownHost?: string;
  /** The instance joined the User's server by itself (agreement «единый
   *  механизм…», 2.2): no key pair, no port 22; this computer reaches its
   *  machine only through the server. keyName is empty then. */
  joined?: boolean;
  /** Set up over SSH, its machines since moved to the server (agreement
   *  «единый механизм…», 2.9): joined from then on, with what this computer
   *  still has to take away once nothing depends on it — its key on the
   *  instance, then the key pairs and port 22. */
  legacySsh?: AwsLegacySsh;
  createdAt: string;
}

export interface AwsLegacySsh {
  /** This computer's key pair, the one its key on the instance is from. */
  accessKeyName: string;
  /** The key pair the instance was launched with. */
  launchKeyName?: string;
  movedAt: string;
  /** This computer's key no longer opens the instance: it left its
   *  authorized_keys once every environment there moved, or this computer
   *  no longer has its private half. */
  keyRemovedAt?: string;
  /** Its key pair in AWS, its port 22 rule and its local keys are gone too,
   *  once nothing depended on them. Nothing of SSH is left to take away. */
  cleanedAt?: string;
  /** The instance reads its own tags, so it takes another computer's
   *  environment from them as a new machine does (the User, 2026-12-18). */
  tagsReadAt?: string;
  /** AWS refused to let it, to this computer's keys: they are from before
   *  that right. Running the setup command again gives it to them. */
  tagsRefusedAt?: string;
}

export interface AwsWorkerSpec {
  instanceType: string;
  rootVolumeSizeGb: number;
  vCpu?: number;
  memoryMiB?: number;
}

export interface AwsWorkerActualSpec extends AwsWorkerSpec {
  instanceId: string;
  region: string;
  availabilityZone?: string;
  rootVolumeId?: string;
}

export interface AwsWorkerSpecMismatch {
  instanceId: string;
  actual: AwsWorkerActualSpec;
  desired: AwsWorkerSpec;
  diskTooSmall: boolean;
  computeTooSmall: boolean;
}

export type AwsWorkerLifecycleState =
  | "absent"
  | "pending"
  | "running"
  | "stopping"
  | "stopped"
  | "terminated";

export interface AwsWorkerStatus {
  configured: boolean;
  handle?: AwsWorkerHandleInfo;
  state?: AwsWorkerLifecycleState;
  publicIp?: string;
  message?: string;
  /** Failure of the requested mutation, independent of the observed EC2 state. */
  actionError?: string;
  /** Lines the AWS page tells the User about what the app did by itself,
   *  each only while it holds: the instance AWS no longer has was removed
   *  with its machine; an old cloud machine could not be removed from this
   *  computer yet; or the app could not confirm an old one is gone. */
  notices?: string[];
  persistentStorage?: {
    rootVolumeBackedByEbs: boolean;
    rootDeviceName?: string;
    rootVolumeId?: string;
  };
  actualSpec?: AwsWorkerActualSpec;
  specMismatch?: AwsWorkerSpecMismatch;
  operation?: AwsWorkerOperationSnapshot;
  /** The automatic-stop switch and, while it is on, anything that keeps the
   *  instance from stopping by itself. Absent when it could not be read. */
  autoStop?: AwsWorkerAutoStop;
}

/** Automatic stop as Settings → Machines → AWS instance shows it: one switch, and, when the
 *  switch is on but the instance will not stop by itself, why. */
export interface AwsWorkerAutoStop {
  /** The switch: a stop key is saved and the User left automatic stop on. */
  enabled: boolean;
  /** Turning the switch on first needs the setup command: there is no stop key. */
  needsSetup: boolean;
  /** Shown in the Automatic stop row. Agents working is not a problem. */
  problem?: AwsWorkerAutoStopProblem;
  /** Switched-on scheduled scripts on the instance: they keep it running so
   *  each run finds it awake. */
  keptOnByScripts?: number;
}

export interface AwsWorkerAutoStopProblem {
  /** What is wrong, in plain words. */
  message: string;
  /** What fixes it: the setup command again, or setting up the program on
   *  the cloud machine again. Without one, the message says what to do. */
  action?: "set-up-again" | "reconnect";
  actionLabel?: string;
  /** The machine the fix acts on. */
  machineId?: string;
}

/** The automatic-stop switch. Turning it on with a pasted setup result also
 *  saves the result's stop key; without one, a saved key must exist. */
export interface SetAwsAutoStopRequest {
  enabled: boolean;
  blob?: string;
}

export interface ConnectAwsWorkerRequest {
  blob: string;
  instanceType?: string;
  rootVolumeSizeGb?: number;
}

export type AwsWorkerStartPhase =
  | "starting"
  | "waiting-running"
  | "setting-up"
  | "ready"
  | "needs-decision"
  | "error";

export type AwsWorkerSpecResolution = "keep" | "grow-disk" | "recreate";

/** The parts of setting the AWS instance up, in the order they run. */
export type AwsSetupStepId = "instance" | "tools" | "sign-in-codex" | "sign-in-claude" | "sign-in-grok" | "program" | "sharing" | "projects";

/** One part of the setup as the User sees it: what it is doing now, or how
 *  it ended. Kept with the operation, so a reopened page shows the same. */
export interface AwsSetupStep {
  id: AwsSetupStepId;
  state: "pending" | "current" | "done" | "skipped" | "failed";
  detail?: string;
  /** When the step began, so a long one visibly keeps moving. */
  startedAt?: string;
}

export interface AwsWorkerStartRequest {
  operationId: string;
  /** "check" is read-only: it probes AWS access and classifies a refusal
   *  into recovery steps; it never creates, starts or sets anything up. */
  intent?: "setup" | "resize" | "check";
  clientToken?: string;
  blob?: string;
  instanceType?: string;
  rootVolumeSizeGb?: number;
  resolution?: AwsWorkerSpecResolution;
  expectedInstanceId?: string;
  expectedDesiredSpec?: AwsWorkerSpec;
  expectedActualSpec?: AwsWorkerSpec;
  /** What the instance's machine gets from this computer, chosen when its
   *  first setup asked (`machineChoice` on the operation). */
  machineChoice?: import("../machineSharing").MachineFirstChoice;
}

export interface AwsWorkerOperationSnapshot {
  operationId: string;
  intent?: "setup" | "resize" | "check";
  clientToken?: string;
  phase: AwsWorkerStartPhase;
  message: string;
  updatedAt: string;
  retryable?: boolean;
  remediation?: "refresh-aws-authorization";
  error?: string;
  authUrl?: string;
  authCode?: string;
  authProvider?: CloudCliKind;
  authRequestId?: string;
  /** Present for a start or setup: every step with its state. */
  setupSteps?: AwsSetupStep[];
  status?: AwsWorkerStatus;
  specMismatch?: AwsWorkerSpecMismatch;
  /** The first setup waits for the choice of what this computer's machine
   *  on the instance gets (shared/machineSharing.ts). */
  machineChoice?: { machineId: string };
  missingAwsActions?: string[];
  awsPrincipalArn?: string;
  awsPrincipalUserName?: string;
}

export interface AwsWorkerVolumeExpansion {
  instanceId: string;
  volumeId: string;
  targetSizeGb: number;
  updatedAt: string;
}

export interface AwsWorkerStartResult {
  operation: AwsWorkerOperationSnapshot;
  status: AwsWorkerStatus;
  report?: CloudRunWorkerDoctorReport;
}
