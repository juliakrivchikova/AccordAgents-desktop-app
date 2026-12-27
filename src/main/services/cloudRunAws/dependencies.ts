import type { CloudRunWorkerSettings } from "../../../shared/types";
import type { AwsWorkerCredentials } from "../awsWorkerProvisioning";
import { AwsWorkerLifecycle } from "../awsWorkerLifecycle";
import type { Ec2Client } from "../awsWorkerLifecycle";
import type { SettingsService } from "../settings";
import type { JoinedAwsLaunch, JoinedAwsOperate } from "./types";

/** What the AWS service is given by the app. */
export interface AwsDependencies {
  readonly settings: SettingsService;
  readonly lifecycle: AwsWorkerLifecycle;
  readonly createEc2Client: (credentials: AwsWorkerCredentials) => Ec2Client;
  readonly privateKeyPathForKeyName: (keyName: string) => string;
  readonly logger?: ((event: string, payload: Record<string, unknown>) => void) | undefined;
  readonly appVersion?: string | undefined;
  readonly machineConnected?: ((machineId: string) => boolean | undefined) | undefined;
  readonly wait: (delayMs: number) => Promise<void>;
  readonly sshExec: (worker: CloudRunWorkerSettings, command: string, timeoutMs: number) => Promise<void>;
  /** This computer's address on the internet, for its own port 22 rule. */
  readonly currentPublicIp: () => Promise<string>;
  /** Removes this computer's SSH key files and what it pinned of the
   *  instance's host key, once nothing reaches the instance over SSH (2.9). */
  readonly forgetSshKeys: (keyName: string, instanceId: string) => Promise<void>;
  readonly platform: NodeJS.Platform;
  readonly removeMachine?: ((machineId: string) => Promise<void>) | undefined;
  readonly machinesReady?: (() => Promise<void>) | undefined;
  readonly now: () => number;
  readonly joinedLaunch?: JoinedAwsLaunch | undefined;
  readonly joinedOperate?: JoinedAwsOperate | undefined;
}
