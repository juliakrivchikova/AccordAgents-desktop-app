// The User's own AWS instance: its ownership and reconciliation. AWS tags are
// the source of truth; persisted handles are local caches.

import type { AwsWorkerActualSpec, SetAwsAutoStopRequest, AwsWorkerStatus, CloudRunWorkerSettings } from "../../shared/types";
import type { AwsMachinePowerConfig } from "../../shared/machinePower";
import type { MachineInstallRecord, MachineSshTarget } from "../../shared/machineInstall";
import type { MachineRecord } from "../../shared/machineLink";
import type { PrepareAwsWorkerRequest, PreparedAwsWorker } from "./cloudRunAws/types";
import { createAwsEc2Client, deleteGeneratedAwsWorkerKeyMaterial, resolveAwsWorkerPrivateKeyPath, resolveCurrentPublicIp } from "./awsEc2Client";
import { userDataPath } from "../platform";
import { forgetSshKeysWith } from "./cloudRunAws/setup/sshCleanup";
import type { SettingsService } from "./settings";
import { defaultSshExec } from "./cloudRunAws/access/sshExec";
import { createWorkerLifecycle } from "./cloudRunAws/access/workerLifecycle";
import type { CloudRunAwsServiceOptions } from "./cloudRunAws/types";
import { createAwsModules, type AwsModules } from "./cloudRunAws/modules";

export { AWS_INSTANCE_GONE_NOTICE } from "./cloudRunAws/constants";
export type { CloudRunAwsServiceOptions, PreparedAwsWorker } from "./cloudRunAws/types";

/** The User's own AWS machine. The work is done by the parts in ./cloudRunAws. */
export class CloudRunAwsService {
  private readonly modules: AwsModules;

  constructor(settings: SettingsService, options: CloudRunAwsServiceOptions = {}) {
    const createEc2Client = options.createEc2Client ?? createAwsEc2Client;
    this.modules = createAwsModules({
      settings,
      appVersion: options.appVersion,
      machineConnected: options.machineConnected,
      logger: options.logger,
      removeMachine: options.removeMachine,
      machinesReady: options.machinesReady,
      now: options.now ?? (() => Date.now()),
      createEc2Client,
      lifecycle: createWorkerLifecycle({ options, createEc2Client }),
      privateKeyPathForKeyName: options.privateKeyPathForKeyName ?? resolveAwsWorkerPrivateKeyPath,
      wait: options.wait ?? ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs))),
      sshExec: options.sshExec ?? defaultSshExec,
      currentPublicIp: options.currentPublicIp ?? resolveCurrentPublicIp,
      forgetSshKeys: options.forgetSshKeys ?? forgetSshKeysWith(options.deleteKeyMaterial ?? deleteGeneratedAwsWorkerKeyMaterial, userDataPath),
      platform: options.platform ?? process.platform,
      joinedLaunch: options.joinedLaunch,
      joinedOperate: options.joinedOperate
    });
  }

  bootstrapCommand(region: string, recoveryOperationId?: string): Promise<string> {
    return this.modules.bootstrap.bootstrapCommand(region, recoveryOperationId);
  }

  /** The phone's start key for this app's instance, as a paired phone uses it,
   *  with the machine it wakes; undefined when the setup command has not made
   *  one, or made it for another region. It only ever leaves this desktop
   *  inside a pairing link. */
  deviceWakePower(): Promise<{ machineId?: string; config: AwsMachinePowerConfig } | undefined> {
    return this.modules.autoStop.deviceWakePower();
  }

  /** After a machine's hello: an instance set up over SSH whose machines all
   *  moved to the server becomes a joined one, and what is left of SSH goes
   *  once nothing depends on it (2.9). True when it moved now. */
  async noteMachinesMoved(): Promise<boolean> {
    const moved = await this.modules.sshMove.noteMoved();
    await this.modules.sshCleanup.cleanUp(moved);
    return moved;
  }

  /** Where the one-time move reaches a machine on the instance set up over
   *  SSH, undefined while it cannot (2.9). */
  moveTarget(instanceId: string): Promise<MachineSshTarget | undefined> {
    return this.modules.sshMove.target(instanceId);
  }

  /** This computer's machines on the configured instance while it is one set
   *  up over SSH whose machines have not all moved to the server; undefined
   *  for any other instance (2.9). */
  async machinesToMove(): Promise<MachineRecord[] | undefined> {
    const { handle } = await this.modules.workerStatus.workerContext();
    if (!handle || handle.joined) return undefined;
    return (await this.modules.installedPrograms.installsOnInstance(handle)).machines;
  }

  /** Whether this desktop's cloud program is on that instance and has
   *  connected at least once: one installed that never reached this desktop
   *  is not set up yet. */
  programInstalledOn(instanceId: string): Promise<boolean> {
    return this.modules.installedPrograms.programInstalledOn(instanceId);
  }

  // Compatibility entry point for older renderer callers. The new UI calls
  // AwsWorkerSetupService, which continues through running + doctor setup.
  connectWorker(blob: string, instanceType?: string, rootVolumeSizeGb?: number): Promise<AwsWorkerStatus> {
    return this.modules.preparation.connectWorker(blob, instanceType, rootVolumeSizeGb);
  }

  prepareWorker(request: PrepareAwsWorkerRequest): Promise<PreparedAwsWorker> {
    return this.modules.preparation.prepareWorker(request);
  }

  /** Keeping a size cancels the new request, not a reason to provision, enroll
   *  keys or resume a previously interrupted disk expansion. */
  keepCurrentSize(expectedInstanceId: string): Promise<AwsWorkerActualSpec> {
    return this.modules.preparation.keepCurrentSize(expectedInstanceId);
  }

  acceptMismatch(prepared: PreparedAwsWorker): Promise<void> {
    return this.modules.preparation.acceptMismatch(prepared);
  }

  hasAcceptedMismatch(prepared: PreparedAwsWorker): Promise<boolean> {
    return this.modules.preparation.hasAcceptedMismatch(prepared);
  }

  growDisk(prepared: PreparedAwsWorker): Promise<PreparedAwsWorker> {
    return this.modules.diskGrowth.growDisk(prepared);
  }

  resumePendingVolumeExpansion(prepared: PreparedAwsWorker): Promise<PreparedAwsWorker> {
    return this.modules.diskGrowth.resumePendingVolumeExpansion(prepared);
  }

  recreateWorker(prepared: PreparedAwsWorker, expectedInstanceId: string, operationId: string): Promise<PreparedAwsWorker> {
    return this.modules.preparation.recreateWorker(prepared, expectedInstanceId, operationId);
  }

  /** The configured instance running, started when it is stopped. */
  async ensureInstanceRunning(): Promise<void> {
    const { credentials, handle } = await this.modules.workerStatus.workerContext();
    if (!credentials || !handle) throw new Error("The AWS instance is not configured. Connect it in Settings first.");
    await this.modules.preparation.ensureRunningForServer({ credentials, handle });
  }

  /** A joined instance running; nothing is let in. */
  ensureJoinedRunning(prepared: Pick<PreparedAwsWorker, "credentials" | "handle">, options: { start?: boolean } = {}): Promise<void> {
    return this.modules.preparation.ensureJoinedRunning(prepared, options);
  }

  status(): Promise<AwsWorkerStatus> {
    return this.modules.workerStatus.status();
  }

  /** At start-up, once the desktop's machines are up: what a removal left
   *  unfinished is finished, then one look whether AWS still has this app's
   *  instance; one it terminated or no longer has is forgotten with the
   *  machines on it. An AWS error changes nothing. */
  forgetInstanceIfGone(): Promise<boolean> {
    return this.modules.goneInstances.forgetInstanceIfGone();
  }

  /** The stop key for a machine that runs on this app's instance, or
   *  undefined when the machine is elsewhere or no stop key was set up. The
   *  key only ever covers the instance's own region. */
  machinePowerFor(machineId: string): Promise<AwsMachinePowerConfig | undefined> {
    return this.modules.autoStop.machinePowerFor(machineId);
  }

  /** When the instance last started, while it is running; 0 when it runs
   *  but AWS does not say since when. Reads only. */
  instanceRunningSince(): Promise<number | undefined> {
    return this.modules.workerStatus.instanceRunningSince();
  }

  /** Saves the stop key from a pasted setup result. The result must carry
   *  one: a result from an older command would turn the switch on with
   *  nothing that can stop the instance. */
  adoptAutoStopKey(blob: string): Promise<void> {
    return this.modules.autoStop.adoptAutoStopKey(blob);
  }

  /** The switch. On with a pasted result saves its stop key first; on
   *  without one needs a usable key already saved. Off keeps the key. */
  setAutoStop(request: SetAwsAutoStopRequest): Promise<{ keyAdded: boolean }> {
    return this.modules.autoStop.setAutoStop(request);
  }

  /** The install record of the machine on this instance that holds, or is
   *  to take, the stop key: the one the Automatic stop row's fix acts on. */
  autoStopMachineRecord(): Promise<MachineInstallRecord | undefined> {
    return this.modules.autoStop.autoStopMachineRecord();
  }

  /** This desktop's cloud program on the instance, as its setup recorded
   *  it: the machine whose project copies Settings manages. */
  programRecordOnInstance(): Promise<MachineInstallRecord | undefined> {
    return this.modules.installedPrograms.programRecordOnInstance();
  }

  /** The install record of one machine on this instance. */
  machineRecordOnInstance(machineId: string): Promise<MachineInstallRecord | undefined> {
    return this.modules.installedPrograms.machineRecordOnInstance(machineId);
  }

  /** A stop key for the instance's own region is saved. */
  hasAutoStopKey(): Promise<boolean> {
    return this.modules.autoStop.hasAutoStopKey();
  }

  /** The switch reads on: a usable key, and the User left it on. */
  autoStopSwitchedOn(): Promise<boolean> {
    return this.modules.autoStop.autoStopSwitchedOn();
  }

  /** The status read with AWS's refusal left intact: a caller that must tell a
   *  revoked permission from a network failure needs the raw error. Reads only. */
  probeAccess(): Promise<AwsWorkerStatus> {
    return this.modules.bootstrap.probeAccess();
  }

  /** Replace the saved credentials with pasted ones once they prove, read-only,
   *  that they can see the existing instance. Nothing else is touched. */
  adoptCredentials(blob: string): Promise<void> {
    return this.modules.bootstrap.adoptCredentials(blob);
  }

  /** Settings → Machines → AWS instance → Delete: the instance is terminated (or found already
   *  gone), what the app made for it is removed, and so are the machines on
   *  it and the AWS connection. */
  deleteWorker(): Promise<AwsWorkerStatus> {
    return this.modules.instanceRemoval.deleteWorker();
  }

  stopWorker(): Promise<AwsWorkerStatus> {
    return this.modules.instanceRemoval.stopWorker();
  }
}
