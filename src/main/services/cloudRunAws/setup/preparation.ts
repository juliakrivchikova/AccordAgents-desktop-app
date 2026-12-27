import { isDeepStrictEqual } from "node:util";
import type { AwsWorkerActualSpec, AwsWorkerHandleInfo, AwsWorkerSpec, AwsWorkerStatus } from "../../../../shared/types";
import { AWS_WORKER_INSTANCE_TYPE_DEFAULT, awsRootVolumeSizeError, normalizeAwsInstanceType, normalizeAwsRootVolumeSizeGb } from "../../../../shared/cloudRuns";
import { parseWorkerBlob } from "../../awsWorkerProvisioning";
import type { AwsWorkerCredentials } from "../../awsWorkerProvisioning";
import type { AwsWorkerInstanceInfo } from "../../awsWorkerLifecycle";
import type { SettingsService } from "../../settings";
import { errorMessage } from "../access/errorText";
import { credentialsForHandle, handleFromInfo, joinedHandleFromInfo, withLegacySsh } from "../access/handles";
import { madeOnItsOwn, ownInstance, ownLaunchToken } from "./ownInstance";
import { actualSpecFrom, multipleWorkerError, specMismatch, withRetainedKeys } from "./workerSpec";
import type { PrepareAwsWorkerRequest, PreparedAwsWorker } from "../types";
import type { AwsModules } from "../modules";
import type { AwsDependencies } from "../dependencies";

/** An instance another computer set up over SSH with an earlier version and
 *  has not moved to the server yet: nothing but its tags could carry this
 *  computer's environment there, and it does not read them yet. */
const LEGACY_INSTANCE_OF_ANOTHER_COMPUTER = "This AWS instance was set up over SSH by an earlier version of AccordAgents on another computer. "
  + "This computer can add its environment to it once that computer has updated AccordAgents and moved the instance to the server.";

/** Prepares the User's AWS machine, or replaces it. */
export class Preparation {
  prepareActive: Promise<PreparedAwsWorker> | undefined;
  private prepareRequest: PrepareAwsWorkerRequest | undefined;

  constructor(
    private readonly aws: Pick<AwsModules, "ec2Access" | "goneInstances" | "leavingMachines" | "workerStatus">,
    private readonly deps: Pick<AwsDependencies, "joinedLaunch" | "lifecycle" | "settings" | "wait">
  ) {}

  // Compatibility entry point for older renderer callers. The new UI calls
  // AwsWorkerSetupService, which continues through running + doctor setup.
  async connectWorker(blob: string, instanceType?: string, rootVolumeSizeGb?: number): Promise<AwsWorkerStatus> {
    await this.prepareWorker({ blob, instanceType, rootVolumeSizeGb, operationId: `legacy-${Date.now()}` });
    return this.aws.workerStatus.status();
  }

  async prepareWorker(request: PrepareAwsWorkerRequest): Promise<PreparedAwsWorker> {
    if (this.prepareActive) {
      if (isDeepStrictEqual(this.prepareRequest, request)) return this.prepareActive;
      throw new Error("Another AWS preparation is still running. Wait for it to finish, then try again.");
    }
    this.prepareRequest = structuredClone(request);
    this.prepareActive = this.prepareWorkerUnlocked(this.prepareRequest).finally(() => {
      this.prepareActive = undefined;
      this.prepareRequest = undefined;
    });
    return this.prepareActive;
  }

  private async prepareWorkerUnlocked(request: PrepareAwsWorkerRequest): Promise<PreparedAwsWorker> {
    // A gone instance being forgotten is finished first: its forget must not
    // land on the connection this preparation saves.
    await this.aws.goneInstances.forgetting;
    if (request.rootVolumeSizeGb !== undefined) {
      const invalidSize = awsRootVolumeSizeError(request.rootVolumeSizeGb);
      if (invalidSize) throw new Error(invalidSize);
    }
    const credentials = request.blob?.trim()
      ? withRetainedKeys(parseWorkerBlob(request.blob), await this.deps.settings.getAwsWorkerCredentials())
      : await this.deps.settings.getAwsWorkerCredentials();
    if (!credentials) {
      throw new Error("Connect the AWS account before starting the worker.");
    }
    const publicSettings = await this.deps.settings.getPublicSettings();
    const askedType = normalizeAwsInstanceType(request.instanceType ?? publicSettings.cloudRuns.awsInstanceType);
    const desiredDisk = normalizeAwsRootVolumeSizeGb(request.rootVolumeSizeGb ?? publicSettings.cloudRuns.awsRootVolumeSizeGb);
    const savedHandle = publicSettings.cloudRuns.awsHandle;
    const invites = await this.deps.settings.listMachineInvites();
    const besides = await this.deps.settings.getAwsWorkerBesides();
    // While this computer's instance is being replaced, every region is looked
    // at, and the account's others, with any machine made since, stay out.
    const everywhere = besides !== undefined || (savedHandle !== undefined && savedHandle.region !== credentials.region);
    const listed = await this.aws.ec2Access.discoverWorkers(credentials, everywhere);
    let info = ownInstance(besides ? listed.filter((found) => !besides.includes(found.instanceId) && !madeOnItsOwn(found, invites)) : listed,
      savedHandle?.instanceId, invites);
    if (request.expectedInstanceId && info?.instanceId !== request.expectedInstanceId) {
      throw new Error("The instance changed after the size editor opened. Refresh and review it before applying.");
    }
    if (!info && request.blob?.trim()) {
      const previousCredentials = await this.deps.settings.getAwsWorkerCredentials();
      if (previousCredentials && savedHandle && previousCredentials.accessKeyId !== credentials.accessKeyId) {
        let previous: AwsWorkerInstanceInfo | undefined;
        try {
          previous = await this.aws.ec2Access.clientForRegion(previousCredentials, savedHandle.region).describeInstance(savedHandle.instanceId);
        } catch (error) {
          throw new Error(`Could not verify the existing AWS worker before replacing credentials: ${errorMessage(error)}. Delete the existing worker first.`);
        }
        if (previous && previous.state !== "terminated" && previous.state !== "absent") {
          throw new Error("An AWS worker is already configured but is not visible to the new credentials. Delete the existing worker first.");
        }
      }
    }
    // Another instance takes the saved one's place: its machines go first,
    // once AWS says it can never come back.
    if (savedHandle && info?.instanceId !== savedHandle.instanceId) {
      await this.aws.leavingMachines.replacedInstanceMachinesLeave(savedHandle, await this.deps.settings.getAwsWorkerCredentials(), credentials);
    }
    let created = false;
    // The default is for an instance that is made now: one that is there
    // already is as large as whoever made it wanted.
    const desiredType = info?.instanceType && savedHandle?.instanceId !== info.instanceId && askedType === AWS_WORKER_INSTANCE_TYPE_DEFAULT ? info.instanceType : askedType;
    let handle: AwsWorkerHandleInfo;
    // An instance listed by its tags that this computer launched itself, and
    // whose launch answer was lost: it goes on as that launch, never as
    // another computer's instance getting a second environment from here.
    const launchToken = info && ownLaunchToken(info, invites);
    if (!info || launchToken) {
      // A new instance joins the User's server by itself. Its launch token
      // is kept until the instance is saved: a retry after a launch whose
      // answer was lost goes on with that launch's instance, whether AWS
      // lists it by its tags above yet or only by that token.
      if (!this.deps.joinedLaunch) throw new Error("This computer cannot launch an instance that joins the server.");
      const tokens = this.deps.settings as SettingsService & {
        getAwsWorkerProvisioningToken?: () => Promise<string | undefined>;
        saveAwsWorkerProvisioningToken?: (token: string | undefined) => Promise<void>;
      };
      const clientToken = (launchToken ?? (await tokens.getAwsWorkerProvisioningToken?.()) ?? request.clientToken ?? request.operationId).slice(0, 64);
      await tokens.saveAwsWorkerProvisioningToken?.(clientToken);
      // Its token finds the instance only in the region it was launched in.
      const launched = await this.deps.joinedLaunch({ ...credentials, region: info?.region ?? credentials.region }, { instanceType: desiredType, rootVolumeSizeGb: desiredDisk, clientToken });
      created = true;
      const own = info?.instanceId;
      info = await this.reconcileCreatedWorker(credentials, launched.instanceId, own === launched.instanceId ? undefined
        // Its token no longer finds this computer's instance: it is being terminated, and the new one waits until it is gone.
        : listed.map((found) => found.instanceId).filter((instanceId) => instanceId !== own));
      info = { ...info, region: info.region ?? credentials.region, instanceType: info.instanceType ?? desiredType, rootVolumeSizeGb: info.rootVolumeSizeGb ?? desiredDisk };
      handle = joinedHandleFromInfo(info, true);
    } else if (!info.keyName) {
      // Launched without a key pair: it joined the server by itself, and
      // this computer reaches it only through the server.
      handle = joinedHandleFromInfo(info, false);
    } else if (savedHandle?.joined && savedHandle.instanceId === info.instanceId) {
      // Set up over SSH, its machines since moved to the server (2.9):
      // reached through the server, its key pair names kept for the cleanup.
      handle = withLegacySsh(joinedHandleFromInfo(info, false), savedHandle);
    } else if (savedHandle && savedHandle.instanceId === info.instanceId) {
      // This computer set it up over SSH with an earlier version and its
      // machines have not moved yet: its key stays as it was, for their
      // one-time move (2.9). Nothing else reaches it over SSH.
      handle = handleFromInfo(info, {
        keyName: savedHandle.accessKeyName ?? savedHandle.keyName,
        privateKeyPath: "",
        securityGroupId: savedHandle.securityGroupId,
        created: !savedHandle.adopted
      });
    } else if ((await this.aws.ec2Access.clientForRegion(credentials, info.region ?? credentials.region).describeMachineHost?.(info.instanceId))?.readsTags) {
      // Another computer set it up over SSH and has since moved it to the
      // server: it reads its tags, so this computer's environment is added
      // through them, as on any joined instance.
      handle = joinedHandleFromInfo(info, false);
    } else {
      throw new Error(LEGACY_INSTANCE_OF_ANOTHER_COMPUTER);
    }
    await this.deps.settings.saveCloudRunsSettings({
      awsInstanceType: desiredType,
      awsRootVolumeSizeGb: desiredDisk
    });
    const connectionSaver = (this.deps.settings as SettingsService & {
      saveAwsWorkerConnection?: (nextCredentials: AwsWorkerCredentials, nextHandle: AwsWorkerHandleInfo) => Promise<void>;
    }).saveAwsWorkerConnection;
    if (connectionSaver) {
      await connectionSaver.call(this.deps.settings, credentials, handle);
    } else {
      await this.deps.settings.saveAwsWorkerCredentials(credentials);
      await this.deps.settings.saveAwsWorkerHandle(handle);
      await this.deps.settings.setCloudRunsMode("aws");
    }
    await (this.deps.settings as SettingsService & {
      saveAwsWorkerProvisioningToken?: (token: string | undefined) => Promise<void>;
    }).saveAwsWorkerProvisioningToken?.(undefined);
    const actualSpec = actualSpecFrom(info, handle);
    const desiredCapacity = await this.aws.ec2Access.capacityFor(credentials, desiredType);
    const desiredSpec: AwsWorkerSpec = {
      instanceType: desiredType,
      rootVolumeSizeGb: desiredDisk,
      ...desiredCapacity
    };
    const mismatch = specMismatch(actualSpec, desiredSpec);
    return { credentials, handle, info, actualSpec, desiredSpec, mismatch, created };
  }

  /** Keeping a size cancels the new request, not a reason to provision, enroll
   *  keys or resume a previously interrupted disk expansion. */
  async keepCurrentSize(expectedInstanceId: string): Promise<AwsWorkerActualSpec> {
    const { info, handle } = await this.aws.workerStatus.existingWorker(expectedInstanceId);
    const actual = actualSpecFrom(info, handle);
    await this.deps.settings.saveCloudRunsSettings({
      awsInstanceType: actual.instanceType,
      awsRootVolumeSizeGb: actual.rootVolumeSizeGb
    });
    return actual;
  }

  async acceptMismatch(prepared: PreparedAwsWorker): Promise<void> {
    await (this.deps.settings as SettingsService & {
      saveAwsWorkerSpecAcceptance?: (instanceId: string, desired: AwsWorkerSpec) => Promise<void>;
    }).saveAwsWorkerSpecAcceptance?.(prepared.info.instanceId, prepared.desiredSpec);
  }

  async hasAcceptedMismatch(prepared: PreparedAwsWorker): Promise<boolean> {
    return await (this.deps.settings as SettingsService & {
      hasAwsWorkerSpecAcceptance?: (instanceId: string, desired: AwsWorkerSpec) => Promise<boolean>;
    }).hasAwsWorkerSpecAcceptance?.(prepared.info.instanceId, prepared.desiredSpec) ?? false;
  }

  async recreateWorker(prepared: PreparedAwsWorker, expectedInstanceId: string, operationId: string): Promise<PreparedAwsWorker> {
    if (prepared.info.instanceId !== expectedInstanceId) {
      throw new Error("The shared worker changed after confirmation. Refresh and choose again.");
    }
    // The others in the account stay as they are: the replacement is a new
    // instance, never one of them, even when its launch fails and is tried
    // again later.
    const listed = await this.aws.ec2Access.discoverWorkers(prepared.credentials, true);
    await this.deps.settings.saveAwsWorkerBesides(listed.map((info) => info.instanceId).filter((instanceId) => instanceId !== expectedInstanceId));
    // The replacement owns the old instance until its handle is dropped: a
    // status read meanwhile must not forget the whole connection.
    await this.aws.goneInstances.whileDeleting(expectedInstanceId, async () => {
      const result = await this.deps.lifecycle.deleteWorker(credentialsForHandle(prepared.credentials, prepared.handle), this.aws.ec2Access.toDeletionHandle(prepared.handle));
      if (result.terminateFailed || !result.terminationConfirmed) {
        throw new Error(`The existing shared worker could not be confirmed terminated: ${result.terminateFailed ?? "unknown termination state"}`);
      }
      // The old instance's program can never come back: its machines leave
      // with it, and the new instance enrolls as a new machine. A removal cut
      // short is finished later; the replacement goes on.
      await this.aws.goneInstances.oneForgetAtATime(() => this.aws.leavingMachines.machinesLeave(prepared.handle, "replaced"));
      await this.deps.settings.saveAwsWorkerHandle(undefined);
    });
    return this.prepareWorker({
      operationId,
      instanceType: prepared.desiredSpec.instanceType,
      rootVolumeSizeGb: prepared.desiredSpec.rootVolumeSizeGb
    });
  }

  /** The instance running, started when it is stopped (unless told not
   *  to). A joined one lets nothing in: its machine reaches out by itself.
   *  One set up over SSH whose machines have not moved yet lets this
   *  computer in on port 22, as their one-time move needs (2.9). */
  async ensureRunningForServer(prepared: Pick<PreparedAwsWorker, "credentials" | "handle">, options: { start?: boolean } = {}): Promise<void> {
    if (prepared.handle.joined) return this.ensureJoinedRunning(prepared, options);
    const deviceId = await this.deps.settings.getCloudRunsDeviceId();
    await this.deps.lifecycle.ensureRunning(credentialsForHandle(prepared.credentials, prepared.handle), this.aws.ec2Access.toHandle(prepared.handle),
      deviceId, options);
  }

  /** A joined instance running, started when it is stopped (unless told
   *  not to). Nothing is let in: its machine reaches out by itself. */
  async ensureJoinedRunning(prepared: Pick<PreparedAwsWorker, "credentials" | "handle">, options: { start?: boolean } = {}): Promise<void> {
    await this.deps.lifecycle.ensureRunning(credentialsForHandle(prepared.credentials, prepared.handle), this.aws.ec2Access.toHandle(prepared.handle), undefined, options);
  }

  /** The launched instance once AWS lists it steadily. After a new launch,
   *  one that appeared meanwhile (another computer launched too) is told
   *  about: only those in `before` were there. Without it, an instance
   *  launched earlier goes on whatever else is there. */
  private async reconcileCreatedWorker(
    credentials: AwsWorkerCredentials,
    instanceId: string,
    before: string[] | undefined
  ): Promise<AwsWorkerInstanceInfo> {
    let stableMatches = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const matches = await this.aws.ec2Access.discoverWorkers(credentials, true);
      const appeared = before && matches.filter((worker) => worker.instanceId !== instanceId && !before.includes(worker.instanceId));
      if (appeared?.length) throw multipleWorkerError(matches);
      const created = matches.find((worker) => worker.instanceId === instanceId);
      if (created) {
        stableMatches += 1;
        if (stableMatches >= 2) return created;
      } else {
        stableMatches = 0;
      }
      await this.deps.wait(5_000);
    }
    throw new Error("The new AWS worker was launched but could not be reconciled safely. Retry with the same operation.");
  }
}
