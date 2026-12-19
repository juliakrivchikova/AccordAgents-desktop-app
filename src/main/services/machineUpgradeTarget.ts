import type { MachineInstallRecord, MachineSshTarget } from "../../shared/machineInstall";

export interface MachineUpgradeTargetOptions {
  /** The AWS instance the machine is on, as its machine entry names it. */
  machineInstanceId(machineId: string): Promise<string | undefined>;
  /** Where the one-time move reaches that instance now, undefined while it
   *  cannot (CloudRunAwsService.moveTarget). */
  moveTarget(instanceId: string): Promise<MachineSshTarget | undefined>;
  log(event: string, payload: Record<string, unknown>): void;
}

/**
 * Where the one-time move of a machine set up over SSH connects (agreement
 * «единый механизм…», 2.9). An AWS instance gets a new public address every
 * stop/start and lets SSH in only from the address this computer had when it
 * last came: the instance's address is read from AWS and this computer's
 * port 22 rule renewed for the address it has now. A stopped instance is
 * never started for it; its machine moves when it next runs. A machine set up
 * by hand keeps the address it was set up with.
 */
export async function machineUpgradeTarget(record: MachineInstallRecord, options: MachineUpgradeTargetOptions): Promise<MachineSshTarget | undefined> {
  const machineInstanceId = await options.machineInstanceId(record.machineId);
  // A machine installed over an instance's pinned host key is on that
  // instance too, even when its entry does not name it.
  const instanceId = machineInstanceId ?? /^accordagents-(i-[a-f0-9]+)$/.exec(record.target?.hostKeyAlias ?? "")?.[1];
  if (!instanceId) return record.target;
  try {
    return await options.moveTarget(instanceId);
  } catch (error) {
    options.log("machines.auto-upgrade.target-failed", { machineId: record.machineId, message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}
