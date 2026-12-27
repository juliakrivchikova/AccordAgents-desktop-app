import { access } from "node:fs/promises";
import { machineThroughServer } from "../../../../shared/machineLink";
import type { MachineSshTarget } from "../../../../shared/machineInstall";
import { ipToCidr } from "../../awsWorkerProvisioning";
import type { AwsDependencies } from "../dependencies";
import type { AwsModules } from "../modules";
import { movedHandle } from "../access/handles";
import { WORKER_SSH_USER } from "../constants";

/**
 * The instance this computer set up over SSH, once its machines moved to the
 * server (agreement «единый механизм обслуживания машин через сервер», 2.9).
 *
 * The one-time move installs each machine's watchdog over SSH, the last time
 * SSH reaches it; the machine then says in its hello that it updates itself.
 * Once every machine of this computer's on the instance does, the instance is
 * a joined one: everything reaches it through the server, the way it reaches
 * an instance that joined by itself. Its id, not the address its SSH host key
 * was pinned to, names it from then on.
 */
export class SshMove {
  private running: Promise<boolean> | undefined;

  constructor(
    private readonly aws: Pick<AwsModules, "ec2Access" | "installedPrograms" | "workerStatus">,
    private readonly deps: Pick<AwsDependencies, "settings" | "logger" | "now" | "currentPublicIp">
  ) {}

  /** Where the one-time move reaches a machine on this computer's instance
   *  set up over SSH: the address the instance has now, with this computer's
   *  port 22 rule renewed for the address this computer has now, and the key
   *  it was set up with. A stopped instance is never started for it: it moves
   *  when it next runs. Undefined when there is nothing to move there. */
  async target(instanceId: string): Promise<MachineSshTarget | undefined> {
    const { credentials, handle } = await this.aws.workerStatus.workerContext();
    if (!credentials || !handle || handle.joined || handle.instanceId !== instanceId) return undefined;
    const client = this.aws.ec2Access.clientForRegion(credentials, handle.region);
    const info = await client.describeInstance(instanceId);
    if (info?.state !== "running" || !info.publicIp) return undefined;
    const identityFile = this.aws.ec2Access.privateKeyPath(handle);
    if (!identityFile || !await access(identityFile).then(() => true, () => false)) {
      this.deps.logger?.("aws-worker.ssh-key.lost", { instanceId });
      return undefined;
    }
    const deviceId = await this.deps.settings.getCloudRunsDeviceId();
    await client.replaceDeviceSshIngress?.(handle.securityGroupId, ipToCidr(await this.deps.currentPublicIp()), deviceId);
    return { host: info.publicIp, user: WORKER_SSH_USER, identityFile, hostKeyAlias: `accordagents-${instanceId}` };
  }

  /** Looks again after a machine's hello; true when the instance moved now. */
  noteMoved(): Promise<boolean> {
    this.running ??= this.noteMovedNow().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async noteMovedNow(): Promise<boolean> {
    const handle = (await this.deps.settings.getPublicSettings()).cloudRuns.awsHandle;
    if (!handle || handle.joined) return false;
    const { machines } = await this.aws.installedPrograms.installsOnInstance(handle);
    if (!machines.length || !machines.every((machine) => machineThroughServer(machine))) return false;
    for (const machine of machines) {
      if (!machine.awsInstanceId) await this.deps.settings.updateMachine({ ...machine, awsInstanceId: handle.instanceId });
    }
    // Saved over what is stored now: another save since the read above (a
    // new address) is about SSH, which no longer matters.
    const stored = (await this.deps.settings.getPublicSettings()).cloudRuns.awsHandle;
    if (!stored || stored.instanceId !== handle.instanceId || stored.joined) return false;
    await this.deps.settings.saveAwsWorkerHandle(movedHandle(stored, new Date(this.deps.now()).toISOString()));
    this.deps.logger?.("aws-worker.moved-off-ssh", { instanceId: handle.instanceId, machines: machines.map((machine) => machine.id) });
    return true;
  }
}
