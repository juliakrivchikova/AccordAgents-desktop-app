import { machineThroughServer } from "../../../../shared/machineLink";
import type { AwsDependencies } from "../dependencies";
import type { AwsModules } from "../modules";
import { movedHandle } from "../access/handles";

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
    private readonly aws: Pick<AwsModules, "installedPrograms">,
    private readonly deps: Pick<AwsDependencies, "settings" | "logger" | "now">
  ) {}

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
