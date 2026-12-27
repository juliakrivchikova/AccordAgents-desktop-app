// The AWS instance's lifecycle: start / stop / terminate an EC2 instance the
// app fully owns (a new one is launched by the machine join, awsMachineJoin.ts). The EC2 calls go through an
// injectable Ec2Client so the state machine is unit-testable with a fake and
// the real client (awsEc2Client.ts) can lazy-load the AWS SDK.

import { AWS_WORKER_TAG_KEY, AWS_WORKER_TAG_VALUE, ipToCidr } from "./awsWorkerProvisioning";
import type { AwsWorkerCredentials } from "./awsWorkerProvisioning";

export type AwsWorkerInstanceState =
  | "absent"
  | "pending"
  | "running"
  | "stopping"
  | "stopped"
  | "terminated";

export interface AwsWorkerInstanceInfo {
  instanceId: string;
  state: AwsWorkerInstanceState;
  publicIp?: string;
  rootDeviceName?: string;
  rootVolumeBackedByEbs?: boolean;
  region?: string;
  availabilityZone?: string;
  instanceType?: string;
  vCpu?: number;
  memoryMiB?: number;
  rootVolumeId?: string;
  rootVolumeSizeGb?: number;
  securityGroupId?: string;
  keyName?: string;
  launchedAt?: string;
  /** The AWS account the instance belongs to (its reservation's owner). */
  ownerId?: string;
  /** The token it was launched with: this computer's own launch is known by it. */
  clientToken?: string;
}

export interface AwsWorkerImageInfo {
  imageId: string;
  rootDeviceName: string;
}

export interface Ec2Client {
  listEnabledRegions?(): Promise<string[]>;
  findWorkerInstances?(): Promise<AwsWorkerInstanceInfo[]>;
  resolveUbuntuImage(namePattern: string, owner: string): Promise<AwsWorkerImageInfo>;
  describeInstanceType?(instanceType: string): Promise<{ vCpu: number; memoryMiB: number } | undefined>;
  deleteKeyPair(name: string): Promise<void>;
  deleteSecurityGroup(securityGroupId: string): Promise<void>;
  /** The machine join's group, with no inbound rule. */
  ensureSecurityGroup(name: string, description: string): Promise<string>;
  /** This computer's own port 22 rule for its current address: only for the
   *  one-time move of an instance set up over SSH (agreement «единый механизм…», 2.9). */
  replaceDeviceSshIngress?(securityGroupId: string, cidr: string, deviceId: string): Promise<void>;
  /** Takes away this computer's own port 22 rules, whatever address they name. */
  revokeDeviceSshIngress?(securityGroupId: string, deviceId: string): Promise<void>;
  runMachineInstance?(spec: import("./awsEc2Client").AwsMachineInstanceSpec): Promise<{ instanceId: string; accountId: string }>;
  /** The instances launched with this client token (terminated ones too, while AWS still lists them). */
  findInstancesByClientToken?(clientToken: string): Promise<import("./awsEc2Client").AwsLaunchedInstance[]>;
  describeMachineHost?(instanceId: string): Promise<import("./awsEc2Client").AwsMachineHostInfo | undefined>;
  replaceInstanceTags?(instanceId: string, remove: readonly string[], put: ReadonlyArray<{ Key: string; Value: string }>): Promise<void>;
  allowInstanceTagsInMetadata?(instanceId: string): Promise<void>;
  describeInstance(instanceId: string): Promise<AwsWorkerInstanceInfo | undefined>;
  modifyVolumeSize?(volumeId: string, sizeGb: number): Promise<void>;
  describeVolumeModification?(volumeId: string): Promise<"modifying" | "optimizing" | "completed" | "failed" | undefined>;
  startInstance(instanceId: string): Promise<void>;
  stopInstance(instanceId: string): Promise<void>;
  terminateInstance(instanceId: string): Promise<void>;
}

export interface AwsWorkerLifecycleOptions {
  createEc2Client: (credentials: AwsWorkerCredentials) => Ec2Client;
  deleteKeyMaterial?: (keyName: string, privateKeyPath: string) => Promise<void>;
  currentPublicIp: () => Promise<string>;
  waitForState?: (
    poll: () => Promise<AwsWorkerInstanceInfo | undefined>,
    predicate: (info: AwsWorkerInstanceInfo | undefined) => boolean,
    timeoutMs: number
  ) => Promise<AwsWorkerInstanceInfo | undefined>;
  logger?: (event: string, payload: Record<string, unknown>) => void;
}

export interface AwsWorkerHandle {
  instanceId: string;
  securityGroupId: string;
  keyName: string;
  privateKeyPath: string;
  region: string;
  /** Joined the User's server by itself: no key, no SSH ingress. */
  joined?: boolean;
}

export interface AwsWorkerDeleteResult {
  terminateFailed?: string;
  terminationConfirmed: boolean;
  cleanupFailures: Array<{ event: string; message: string }>;
}

const RUNNING_WAIT_TIMEOUT_MS = 3 * 60_000;
const STOPPED_WAIT_TIMEOUT_MS = 3 * 60_000;
const TERMINATED_WAIT_TIMEOUT_MS = 3 * 60_000;

export class AwsWorkerLifecycle {
  private readonly options: Required<Pick<AwsWorkerLifecycleOptions,
    "createEc2Client" | "deleteKeyMaterial" | "currentPublicIp" | "waitForState">>
    & Pick<AwsWorkerLifecycleOptions, "logger">;

  constructor(options: AwsWorkerLifecycleOptions) {
    this.options = {
      createEc2Client: options.createEc2Client,
      deleteKeyMaterial: options.deleteKeyMaterial ?? (async () => undefined),
      currentPublicIp: options.currentPublicIp,
      waitForState: options.waitForState ?? defaultWaitForState,
      logger: options.logger
    };
  }

  // Bring the instance up: start it if stopped and wait for running. One set
  // up over SSH whose machines have not moved yet also gets this computer's
  // port 22 rule renewed for its current address, as their one-time move
  // needs (2.9). With `start: false` an instance that is not running is left
  // as it is.
  async ensureRunning(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle, deviceId = "legacy",
    options: { start?: boolean } = {}): Promise<AwsWorkerInstanceInfo> {
    const client = this.options.createEc2Client(credentials);
    let info = await client.describeInstance(handle.instanceId);
    if (!info || info.state === "terminated") {
      throw new Error("The AWS worker instance no longer exists. Create a new worker.");
    }
    if (info.rootVolumeBackedByEbs === false) {
      throw new Error("The AWS worker root device is not backed by persistent EBS storage.");
    }
    if (options.start === false && info.state !== "running") {
      throw new Error(`The AWS instance is ${info.state}, so nothing was started.`);
    }
    if (info.state === "stopping") {
      // Whatever the stop ends in: stopped, already started again (the
      // User's server starts it for waiting work), or gone (a Delete, which
      // AWS shows as stopping until it ends).
      info = await this.options.waitForState(
        () => client.describeInstance(handle.instanceId),
        (current) => current?.state !== "stopping",
        RUNNING_WAIT_TIMEOUT_MS
      );
      if (!info || info.state === "terminated" || info.state === "absent") {
        throw new Error("The AWS worker instance no longer exists. Create a new worker.");
      }
    }
    if (info.state === "stopped") {
      this.log("aws-worker.starting", { instanceId: handle.instanceId });
      await client.startInstance(handle.instanceId);
    }
    if (handle.joined) {
      // Its machine reaches out to the User's server by itself: nothing here
      // needs its address, and nothing is let in.
      info = await this.options.waitForState(() => client.describeInstance(handle.instanceId), (current) => current?.state === "running", RUNNING_WAIT_TIMEOUT_MS);
      if (info?.state !== "running") throw new Error("The AWS instance did not start.");
      this.log("aws-worker.running", { instanceId: handle.instanceId, joined: true });
      return info;
    }
    info = await this.options.waitForState(
      () => client.describeInstance(handle.instanceId),
      (current) => current?.state === "running" && Boolean(current.publicIp),
      RUNNING_WAIT_TIMEOUT_MS
    );
    if (!info?.publicIp) {
      throw new Error("The AWS worker started but no public IP was assigned.");
    }
    // Ingress is rebuilt from scratch: a laptop that changed networks would
    // otherwise be locked out, and stale allow rules from an old IP linger.
    await client.replaceDeviceSshIngress?.(handle.securityGroupId, ipToCidr(await this.options.currentPublicIp()), deviceId);
    this.log("aws-worker.running", { instanceId: handle.instanceId, publicIp: info.publicIp });
    return info;
  }

  /** Terminates the instance and removes what the app made for it. With
   *  `alreadyGone` (AWS already says it is terminated or has no such
   *  instance) nothing is terminated: there is nothing left to stop, and the
   *  tag-scoped policy can refuse a terminate for an id AWS no longer knows. */
  async deleteWorker(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle,
    options: { alreadyGone?: boolean } = {}): Promise<AwsWorkerDeleteResult> {
    const client = this.options.createEc2Client(credentials);
    const result: AwsWorkerDeleteResult = { terminationConfirmed: false, cleanupFailures: [] };
    if (options.alreadyGone) {
      this.log("aws-worker.already-gone", { instanceId: handle.instanceId });
    } else {
      const terminateFailed = await this.bestEffort("aws-worker.terminate", { instanceId: handle.instanceId }, async () => {
        await client.terminateInstance(handle.instanceId);
        this.log("aws-worker.terminated", { instanceId: handle.instanceId });
      });
      if (terminateFailed) {
        result.terminateFailed = terminateFailed;
        return result;
      }
      const waitFailed = await this.bestEffort("aws-worker.wait-terminated", { instanceId: handle.instanceId }, async () => {
        await this.options.waitForState(
          () => client.describeInstance(handle.instanceId),
          (current) => !current || current.state === "terminated" || current.state === "absent",
          TERMINATED_WAIT_TIMEOUT_MS
        );
      });
      if (waitFailed) {
        result.terminateFailed = waitFailed;
        return result;
      }
    }
    result.terminationConfirmed = true;
    // A joined instance had no key pair, and its security group is the one
    // every machine of the app in this region shares (no inbound rule): it
    // stays for the others.
    if (handle.joined) return result;
    const keyFailed = await this.bestEffort("aws-worker.delete-key-pair", { keyName: handle.keyName }, () => client.deleteKeyPair(handle.keyName));
    if (keyFailed) {
      result.cleanupFailures.push({ event: "delete-key-pair", message: keyFailed });
    }
    const localKeyFailed = await this.bestEffort("aws-worker.delete-local-key", { keyName: handle.keyName }, () => this.options.deleteKeyMaterial(handle.keyName, handle.privateKeyPath));
    if (localKeyFailed) {
      result.cleanupFailures.push({ event: "delete-local-key", message: localKeyFailed });
    }
    const securityGroupFailed = await this.bestEffort("aws-worker.delete-security-group", { securityGroupId: handle.securityGroupId }, () => client.deleteSecurityGroup(handle.securityGroupId));
    if (securityGroupFailed) {
      result.cleanupFailures.push({ event: "delete-security-group", message: securityGroupFailed });
    }
    return result;
  }

  async stopWorker(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle): Promise<void> {
    const client = this.options.createEc2Client(credentials);
    const info = await client.describeInstance(handle.instanceId);
    if (info?.state === "running" || info?.state === "pending") {
      await client.stopInstance(handle.instanceId);
      this.log("aws-worker.stopped", { instanceId: handle.instanceId });
    }
  }

  async describe(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle): Promise<AwsWorkerInstanceInfo | undefined> {
    return this.options.createEc2Client(credentials).describeInstance(handle.instanceId);
  }

  private log(event: string, payload: Record<string, unknown>): void {
    this.options.logger?.(event, { tag: `${AWS_WORKER_TAG_KEY}=${AWS_WORKER_TAG_VALUE}`, ...payload });
  }

  private async bestEffort(event: string, payload: Record<string, unknown>, action: () => Promise<void>): Promise<string | undefined> {
    try {
      await action();
      return undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(`${event}.error`, {
        ...payload,
        message
      });
      return message;
    }
  }
}

async function defaultWaitForState(
  poll: () => Promise<AwsWorkerInstanceInfo | undefined>,
  predicate: (info: AwsWorkerInstanceInfo | undefined) => boolean,
  timeoutMs: number
): Promise<AwsWorkerInstanceInfo | undefined> {
  const deadline = Date.now() + timeoutMs;
  let info = await poll();
  while (!predicate(info)) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for the AWS worker instance to reach the expected state.");
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    info = await poll();
  }
  return info;
}
