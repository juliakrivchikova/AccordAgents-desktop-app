import type {
  AwsWorkerActualSpec, AwsWorkerHandleInfo, AwsWorkerSpec, AwsWorkerSpecMismatch, CloudRunWorkerSettings
} from "../../../shared/types";
import type { AwsWorkerCredentials } from "../awsWorkerProvisioning";
import type { MachineMaintenanceOperation } from "../../../shared/machineMaintenance";
import type { AwsWorkerInstanceInfo, Ec2Client } from "../awsWorkerLifecycle";
import type { deleteGeneratedAwsWorkerKeyMaterial } from "../awsEc2Client";
import type { SettingsService } from "../settings";

export type StoredAwsWorkerOperation = Awaited<ReturnType<SettingsService["getAwsWorkerOperation"]>>;

/** What a look that found the instance gone came to. */
export type ForgetOutcome = { kind: "forgotten" } | { kind: "kept" } | { kind: "changed" } | { kind: "pending" };

export type ForgetResult = { forgotten: boolean; machineIds: string[]; error?: string };

/** Why an instance's machines leave: the User deleted it, she replaced it
 *  with a new one, or the app found it gone by itself. */
export type ForgetReason = "deleted" | "replaced" | "gone";

export interface CloudRunAwsServiceOptions {
  /** This desktop's version: an automatic update of it that already failed
   *  on a machine is not repeated by itself. */
  appVersion?: string;
  /** Whether the machine's runtime is connected to this desktop now;
   *  undefined while that is not known yet (the link is still starting). */
  machineConnected?: (machineId: string) => boolean | undefined;
  createEc2Client?: (credentials: AwsWorkerCredentials) => Ec2Client;
  deleteKeyMaterial?: typeof deleteGeneratedAwsWorkerKeyMaterial;
  /** Tests: this computer's SSH key files and pinned host key are removed by this instead. */
  forgetSshKeys?: (keyName: string, instanceId: string) => Promise<void>;
  privateKeyPathForKeyName?: (keyName: string) => string;
  currentPublicIp?: () => Promise<string>;
  logger?: (event: string, payload: Record<string, unknown>) => void;
  /** Removes a machine from this desktop the way Settings → Remove does. An
   *  instance that can never come back takes the machines on it along. */
  removeMachine?: (machineId: string) => Promise<void>;
  /** Resolves once the desktop's machine link has started (or could not):
   *  a machine is removed only after the link knows its machines, so a look
   *  in the first moments after start does not race the link's own start. */
  machinesReady?: () => Promise<void>;
  now?: () => number;
  wait?: (delayMs: number) => Promise<void>;
  sshExec?: (worker: CloudRunWorkerSettings, command: string, timeoutMs: number) => Promise<void>;
  /** Whose Terminal the setup command is spelled for. */
  platform?: NodeJS.Platform;
  /** Launches a new instance that joins the User's server by itself, with
   *  no key pair and no inbound rule (agreement «единый механизм…», 2.2).
   *  Without it no instance can be launched. */
  joinedLaunch?: JoinedAwsLaunch;
  joinedOperate?: JoinedAwsOperate;
}

/** Launches a new instance that joins the User's server; one launched
 *  earlier with the same client token is answered instead of a second. */
export type JoinedAwsLaunch = (credentials: AwsWorkerCredentials, spec: { instanceType: string; rootVolumeSizeGb: number; clientToken: string }) => Promise<{ instanceId: string }>;

/** Asks this computer's machine on a joined instance for one operation of
 *  the catalog, through the server, once it is connected. */
export type JoinedAwsOperate = (instanceId: string, operation: MachineMaintenanceOperation) => Promise<unknown>;

export interface PreparedAwsWorker {
  credentials: AwsWorkerCredentials;
  handle: AwsWorkerHandleInfo;
  info: AwsWorkerInstanceInfo;
  actualSpec: AwsWorkerActualSpec;
  desiredSpec: AwsWorkerSpec;
  mismatch?: AwsWorkerSpecMismatch;
  created: boolean;
}

export interface PrepareAwsWorkerRequest {
  blob?: string;
  instanceType?: string;
  rootVolumeSizeGb?: number;
  operationId: string;
  clientToken?: string;
  expectedInstanceId?: string;
}
