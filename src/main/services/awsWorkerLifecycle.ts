// AWS-managed Cloud Runs worker lifecycle: create / ensure-running / auto-stop /
// terminate an EC2 instance the app fully owns. The EC2 calls go through an
// injectable Ec2Client so the state machine is unit-testable with a fake and
// the real client (awsEc2Client.ts) can lazy-load the AWS SDK.

import type { WorkerHostKey } from "./awsWorkerHostKeys";
import {
  AWS_WORKER_TAG_KEY,
  AWS_WORKER_TAG_VALUE,
  buildWorkerInstanceSpec,
  ipToCidr,
  UBUNTU_2404_NAME_PATTERN,
  UBUNTU_2404_OWNER
} from "./awsWorkerProvisioning";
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
  keyPairExists(name: string): Promise<boolean>;
  importKeyPair(name: string, publicKeyMaterial: string): Promise<void>;
  deleteKeyPair(name: string): Promise<void>;
  ensureSecurityGroup(name: string, description: string): Promise<string>;
  deleteSecurityGroup(securityGroupId: string): Promise<void>;
  authorizeSshIngress(securityGroupId: string, cidr: string): Promise<void>;
  revokeAllSshIngress(securityGroupId: string): Promise<void>;
  replaceDeviceSshIngress?(securityGroupId: string, cidr: string, deviceId: string): Promise<void>;
  /** Takes away this computer's own port 22 rules, whatever address they name. */
  revokeDeviceSshIngress?(securityGroupId: string, deviceId: string): Promise<void>;
  runInstance(spec: ReturnType<typeof buildWorkerInstanceSpec>): Promise<string>;
  runMachineInstance?(spec: import("./awsEc2Client").AwsMachineInstanceSpec): Promise<{ instanceId: string; accountId: string }>;
  describeMachineHost?(instanceId: string): Promise<import("./awsEc2Client").AwsMachineHostInfo | undefined>;
  replaceInstanceTags?(instanceId: string, remove: readonly string[], put: ReadonlyArray<{ Key: string; Value: string }>): Promise<void>;
  describeInstance(instanceId: string): Promise<AwsWorkerInstanceInfo | undefined>;
  sendSshPublicKey?(instanceId: string, availabilityZone: string, osUser: string, publicKey: string): Promise<void>;
  modifyVolumeSize?(volumeId: string, sizeGb: number): Promise<void>;
  describeVolumeModification?(volumeId: string): Promise<"modifying" | "optimizing" | "completed" | "failed" | undefined>;
  startInstance(instanceId: string): Promise<void>;
  stopInstance(instanceId: string): Promise<void>;
  terminateInstance(instanceId: string): Promise<void>;
}

export interface AwsWorkerKeyMaterial {
  keyName: string;
  publicKeyOpenSsh: string;
  privateKeyPath: string;
  reused?: boolean;
}

export interface AwsWorkerLifecycleOptions {
  createEc2Client: (credentials: AwsWorkerCredentials) => Ec2Client;
  generateKeyMaterial: (options?: { rotate?: boolean }) => Promise<AwsWorkerKeyMaterial>;
  deleteKeyMaterial?: (keyName: string, privateKeyPath: string) => Promise<void>;
  currentPublicIp: () => Promise<string>;
  /** A new machine's SSH host key: made before the machine exists, given to
   *  it at first boot, and known here under its connection name. */
  hostKey?: {
    /** The same key for the same launch token (a launch tried again). */
    generate: (launchToken?: string) => Promise<WorkerHostKey>;
    pin: (alias: string, publicKey: string, launchToken?: string) => Promise<void>;
  };
  waitForState?: (
    poll: () => Promise<AwsWorkerInstanceInfo | undefined>,
    predicate: (info: AwsWorkerInstanceInfo | undefined) => boolean,
    timeoutMs: number
  ) => Promise<AwsWorkerInstanceInfo | undefined>;
  logger?: (event: string, payload: Record<string, unknown>) => void;
  idleStopMs?: number;
  idleStopRetryMs?: number;
  /** The User's automatic-stop switch. Off, an idle stop is not attempted
   *  and not retried; the next run that ends arms it again. */
  automaticStopEnabled?: () => Promise<boolean>;
  authorizeAutomaticStop?: (info: AwsWorkerInstanceInfo) => Promise<{
    renew(): Promise<void>;
    release(): Promise<void>;
  } | undefined>;
  now?: () => number;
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
// The worker stops itself after this much idle time. Kept generous on purpose:
// a stopped box has to boot and re-sync the project mirror before the next turn
// can start, and that wait is paid by the user, not by the idle instance.
const DEFAULT_IDLE_STOP_MS = 3 * 60 * 60_000;

export class AwsWorkerLifecycle {
  private readonly options: Required<Pick<AwsWorkerLifecycleOptions,
    "createEc2Client" | "generateKeyMaterial" | "deleteKeyMaterial" | "currentPublicIp" | "waitForState" | "idleStopMs" | "idleStopRetryMs" | "authorizeAutomaticStop" | "now">>
    & Pick<AwsWorkerLifecycleOptions, "logger" | "automaticStopEnabled" | "hostKey">;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private activeRuns = 0;

  constructor(options: AwsWorkerLifecycleOptions) {
    this.options = {
      createEc2Client: options.createEc2Client,
      generateKeyMaterial: options.generateKeyMaterial,
      deleteKeyMaterial: options.deleteKeyMaterial ?? (async () => undefined),
      currentPublicIp: options.currentPublicIp,
      waitForState: options.waitForState ?? defaultWaitForState,
      idleStopMs: options.idleStopMs ?? DEFAULT_IDLE_STOP_MS,
      idleStopRetryMs: options.idleStopRetryMs ?? 60_000,
      authorizeAutomaticStop: options.authorizeAutomaticStop ?? (async () => undefined),
      now: options.now ?? (() => Date.now()),
      logger: options.logger,
      automaticStopEnabled: options.automaticStopEnabled,
      hostKey: options.hostKey
    };
  }

  // First-time provisioning: resolve the Ubuntu AMI, upload an app-generated
  // key, open SSH to the caller's current IP only, and launch a tagged
  // instance. Returns the handle the app persists.
  async createWorker(
    credentials: AwsWorkerCredentials,
    options: { instanceType?: string; rootVolumeSizeGb?: number; clientToken?: string; deviceId?: string } = {}
  ): Promise<AwsWorkerHandle> {
    const client = this.options.createEc2Client(credentials);
    const [image, publicIp] = await Promise.all([
      client.resolveUbuntuImage(UBUNTU_2404_NAME_PATTERN, UBUNTU_2404_OWNER),
      this.options.currentPublicIp()
    ]);
    const key = await this.ensureImportedKeyPair(client);
    const securityGroupName = securityGroupNameForKey(key.keyName);
    const securityGroupId = await client.ensureSecurityGroup(securityGroupName, "AccordAgents Cloud Runs worker");
    const cidr = ipToCidr(publicIp);
    if (client.replaceDeviceSshIngress && options.deviceId) {
      await client.replaceDeviceSshIngress(securityGroupId, cidr, options.deviceId);
    } else {
      await client.authorizeSshIngress(securityGroupId, cidr);
    }
    const hostKey = await this.options.hostKey?.generate(options.clientToken);
    const spec = buildWorkerInstanceSpec({
      imageId: image.imageId,
      rootDeviceName: image.rootDeviceName,
      keyName: key.keyName,
      securityGroupId,
      instanceType: options.instanceType,
      rootVolumeSizeGb: options.rootVolumeSizeGb,
      clientToken: options.clientToken,
      ...(hostKey ? { hostKey } : {})
    });
    const instanceId = await client.runInstance(spec);
    this.log("aws-worker.created", { instanceId, securityGroupId, hostKeyMade: Boolean(hostKey) });
    if (hostKey) {
      // Before anything connects to it. A failure here only leaves the first
      // connection checked as before (trust on first use); it is logged.
      await this.options.hostKey!.pin(`accordagents-${instanceId}`, hostKey.publicKey, options.clientToken).then(
        () => this.log("aws-worker.host-key-pinned", { instanceId }),
        (error: unknown) => this.log("aws-worker.host-key-pin-failed", { instanceId, message: error instanceof Error ? error.message : String(error) })
      );
    }
    return {
      instanceId,
      securityGroupId,
      keyName: key.keyName,
      privateKeyPath: key.privateKeyPath,
      region: credentials.region
    };
  }

  // Bring the worker up for a run: start it if stopped, wait for running, then
  // re-resolve its (changed-on-each-start) public IP and re-open SSH ingress
  // to the caller's current IP. Returns the reachable public IP. With
  // `start: false` an instance that is not running is left as it is.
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
    const cidr = ipToCidr(await this.options.currentPublicIp());
    if (client.replaceDeviceSshIngress) {
      await client.replaceDeviceSshIngress(handle.securityGroupId, cidr, deviceId);
    } else {
      await client.authorizeSshIngress(handle.securityGroupId, cidr);
    }
    this.log("aws-worker.running", { instanceId: handle.instanceId, publicIp: info.publicIp });
    return info;
  }

  // Desktop refs only schedule an attempt. The worker-side authorization gate
  // is authoritative across upgraded clients and must approve before EC2 stop.
  runStarted(): void {
    this.activeRuns += 1;
    this.clearIdleTimer();
  }

  runEnded(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle): void {
    this.activeRuns = Math.max(0, this.activeRuns - 1);
    if (this.activeRuns > 0) {
      return;
    }
    this.scheduleIdleStop(credentials, handle, this.options.idleStopMs);
  }

  private async stopIfIdle(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle): Promise<void> {
    if (this.activeRuns > 0) {
      return;
    }
    if (this.options.automaticStopEnabled && !await this.options.automaticStopEnabled().catch(() => false)) {
      this.log("aws-worker.idle-stop.switched-off", { instanceId: handle.instanceId });
      return;
    }
    let authorization: { renew(): Promise<void>; release(): Promise<void> } | undefined;
    let renewalTimer: ReturnType<typeof setInterval> | undefined;
    let stopRequested = false;
    try {
      const client = this.options.createEc2Client(credentials);
      const info = await client.describeInstance(handle.instanceId);
      if (info?.state === "running") {
        authorization = await this.options.authorizeAutomaticStop(info);
        if (!authorization) {
          this.log("aws-worker.idle-stop.denied", { instanceId: handle.instanceId });
          this.scheduleIdleStop(credentials, handle, this.options.idleStopRetryMs);
          return;
        }
        if (this.activeRuns > 0) {
          await authorization.release().catch(() => undefined);
          return;
        }
        renewalTimer = setInterval(() => {
          void authorization?.renew().catch((error) => {
            this.log("aws-worker.idle-stop.lease-renew.error", {
              instanceId: handle.instanceId,
              message: error instanceof Error ? error.message : String(error)
            });
          });
        }, 10_000);
        renewalTimer.unref?.();
        await client.stopInstance(handle.instanceId);
        stopRequested = true;
        await this.options.waitForState(
          () => client.describeInstance(handle.instanceId),
          (current) => !current || current.state === "stopped" || current.state === "terminated" || current.state === "absent",
          STOPPED_WAIT_TIMEOUT_MS
        );
        this.log("aws-worker.idle-stopped", { instanceId: handle.instanceId });
      }
    } catch (error) {
      if (!stopRequested) {
        await authorization?.release().catch(() => undefined);
      }
      this.log("aws-worker.idle-stop.error", {
        instanceId: handle.instanceId,
        message: error instanceof Error ? error.message : String(error)
      });
      if (!stopRequested) {
        this.scheduleIdleStop(credentials, handle, this.options.idleStopRetryMs);
      }
    } finally {
      if (renewalTimer) {
        clearInterval(renewalTimer);
      }
    }
  }

  private scheduleIdleStop(
    credentials: AwsWorkerCredentials,
    handle: AwsWorkerHandle,
    delayMs: number
  ): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.stopIfIdle(credentials, handle);
    }, Math.max(1, delayMs));
    this.idleTimer.unref?.();
  }

  /** Terminates the instance and removes what the app made for it. With
   *  `alreadyGone` (AWS already says it is terminated or has no such
   *  instance) nothing is terminated: there is nothing left to stop, and the
   *  tag-scoped policy can refuse a terminate for an id AWS no longer knows. */
  async deleteWorker(credentials: AwsWorkerCredentials, handle: AwsWorkerHandle,
    options: { alreadyGone?: boolean } = {}): Promise<AwsWorkerDeleteResult> {
    this.clearIdleTimer();
    this.activeRuns = 0;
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
    this.clearIdleTimer();
    this.activeRuns = 0;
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

  private async ensureImportedKeyPair(client: Ec2Client): Promise<AwsWorkerKeyMaterial> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const key = await this.options.generateKeyMaterial({ rotate: attempt > 0 });
      if (key.reused && await client.keyPairExists(key.keyName)) {
        return key;
      }
      try {
        await client.importKeyPair(key.keyName, key.publicKeyOpenSsh);
        return key;
      } catch (error) {
        if (key.reused && isDuplicateKeyPair(error)) {
          return key;
        }
        if (!key.reused && attempt === 0 && isDuplicateKeyPair(error)) {
          this.log("aws-worker.key-pair-duplicate", { keyName: key.keyName });
          await this.bestEffort("aws-worker.delete-local-key", { keyName: key.keyName }, () => this.options.deleteKeyMaterial(key.keyName, key.privateKeyPath));
          continue;
        }
        throw error;
      }
    }
    throw new Error("Could not import a unique AWS worker key pair.");
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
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

function securityGroupNameForKey(keyName: string): string {
  return `${keyName}-sg`;
}

function isDuplicateKeyPair(error: unknown): boolean {
  return (error as { name?: string })?.name === "InvalidKeyPair.Duplicate";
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
