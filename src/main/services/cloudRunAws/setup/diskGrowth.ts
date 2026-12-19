import type { SettingsService } from "../../settings";
import { joinedHandleFromInfo, withLegacySsh } from "../access/handles";
import { actualSpecFrom, specMismatch } from "./workerSpec";
import type { PreparedAwsWorker } from "../types";
import type { AwsModules } from "../modules";
import type { AwsDependencies } from "../dependencies";

/** Grows the machine's disk. */
export class DiskGrowth {
  constructor(
    private readonly aws: Pick<AwsModules, "ec2Access" | "preparation">,
    private readonly deps: Pick<AwsDependencies, "joinedOperate" | "settings" | "wait">
  ) {}

  async growDisk(prepared: PreparedAwsWorker): Promise<PreparedAwsWorker> {
    return this.finishVolumeExpansion(prepared);
  }

  async resumePendingVolumeExpansion(prepared: PreparedAwsWorker): Promise<PreparedAwsWorker> {
    const marker = await (this.deps.settings as SettingsService & {
      getAwsWorkerVolumeExpansion?: () => Promise<{ instanceId: string; volumeId: string; targetSizeGb: number } | undefined>;
    }).getAwsWorkerVolumeExpansion?.();
    if (!marker) return prepared;
    if (marker.instanceId !== prepared.info.instanceId) {
      await (this.deps.settings as SettingsService & { saveAwsWorkerVolumeExpansion?: (value: undefined) => Promise<void> })
        .saveAwsWorkerVolumeExpansion?.(undefined);
      return prepared;
    }
    return this.finishVolumeExpansion(prepared, marker);
  }

  private async finishVolumeExpansion(
    prepared: PreparedAwsWorker,
    existingMarker?: { instanceId: string; volumeId: string; targetSizeGb: number }
  ): Promise<PreparedAwsWorker> {
    const volumeId = existingMarker?.volumeId ?? prepared.info.rootVolumeId ?? prepared.handle.rootVolumeId;
    if (!volumeId) throw new Error("Could not identify the AWS worker root volume.");
    const client = this.aws.ec2Access.clientForRegion(prepared.credentials, prepared.handle.region);
    const targetSizeGb = existingMarker?.targetSizeGb ?? prepared.desiredSpec.rootVolumeSizeGb;
    await (this.deps.settings as SettingsService & {
      saveAwsWorkerVolumeExpansion?: (value: { instanceId: string; volumeId: string; targetSizeGb: number; updatedAt: string } | undefined) => Promise<void>;
    }).saveAwsWorkerVolumeExpansion?.({
      instanceId: prepared.info.instanceId,
      volumeId,
      targetSizeGb,
      updatedAt: new Date().toISOString()
    });
    const before = await client.describeInstance(prepared.info.instanceId) ?? prepared.info;
    const requestedModification = (before.rootVolumeSizeGb ?? 0) < targetSizeGb;
    if (requestedModification) {
      if (!client.modifyVolumeSize) throw new Error("These AWS credentials cannot grow the worker disk. Re-run the AWS setup command.");
      await client.modifyVolumeSize(volumeId, targetSizeGb);
    }
    if (client.describeVolumeModification) {
      const deadline = Date.now() + 10 * 60_000;
      let expandable = false;
      while (Date.now() < deadline) {
        const state = await client.describeVolumeModification(volumeId);
        if (state === "optimizing" || state === "completed" || state === undefined && !requestedModification) {
          expandable = true;
          break;
        }
        if (state === "failed") throw new Error("AWS failed to grow the worker disk.");
        await this.deps.wait(5_000);
      }
      if (!expandable) throw new Error("Timed out waiting for the enlarged AWS volume to become usable.");
    }
    // Its machine grows its own file system, asked through the server. One
    // on an instance set up over SSH does it once it moved there (2.9): the
    // marker stays until then.
    if (!prepared.handle.joined) throw new Error("The program on your cloud machine is being updated to work through your server. Try again in a few minutes.");
    if (!this.deps.joinedOperate) throw new Error("This computer cannot reach that instance's machine.");
    await this.aws.preparation.ensureJoinedRunning(prepared);
    await this.deps.joinedOperate(prepared.info.instanceId, { op: "disk.grow" });
    const refreshed = await client.describeInstance(prepared.info.instanceId) ?? prepared.info;
    const handle = withLegacySsh(joinedHandleFromInfo(refreshed, !prepared.handle.adopted, prepared.handle.securityGroupId), prepared.handle);
    await this.deps.settings.saveAwsWorkerHandle(handle);
    await (this.deps.settings as SettingsService & { saveAwsWorkerVolumeExpansion?: (value: undefined) => Promise<void> })
      .saveAwsWorkerVolumeExpansion?.(undefined);
    return {
      ...prepared,
      info: refreshed,
      handle,
      actualSpec: actualSpecFrom(refreshed, prepared.handle),
      mismatch: specMismatch(actualSpecFrom(refreshed, prepared.handle), prepared.desiredSpec)
    };
  }
}
