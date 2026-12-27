/**
 * The last update over SSH of a machine set up over SSH: the one-time move
 * (agreement «единый механизм…», 2.9) installs its program with the watchdog,
 * and from then on it updates itself through the User's server. This is the
 * only place in the app that opens an SSH connection to a machine
 * (`scripts/no-ssh-to-machines.test.mjs`); nothing here is reached from a
 * chat turn (`scripts/machine-install-transport-guard.test.mjs`).
 *
 * The order of an upgrade is deliberate:
 *   stage the new release → drain and PROVE the old runtime and its provider
 *   processes are gone → flip → start → wait for the machine to connect →
 *   roll back if it does not.
 * Staging first keeps the machine down for seconds rather than minutes;
 * proving the drain before the flip is what stops two runtimes from owning one
 * participant session. A drain that cannot be proven refuses the upgrade
 * instead of forcing it, because the alternative is a duplicate executor.
 */

import { compareVersions } from "../../shared/machineInstall";
import type {
  MachineInstallRecord, MachineInstallResult, MachineInstallSnapshot, MachineRuntimePayloadInfo, MachineSshTarget, MachineUpgradeRequest
} from "../../shared/machineInstall";
import { defaultBundleUpload, defaultMachineSshExec } from "./machineInstaller/sshTransport";
import type { MachineInstallerOptions } from "./machineInstaller/types";
import { createMachineInstallerModules, type MachineInstallerModules } from "./machineInstaller/modules";

export type { MachineSshExecRequest, MachineSshExec, MachineBundleUpload, MachineInstallStore, MachineRuntimePayloadLocation, MachineBundle, MachineInstallerOptions } from "./machineInstaller/types";
export { machinePowerNeedsDelivery, releaseName, versionFence } from "./machineInstaller/installChecks";
export { type MachineBundleSource, type ReadMachineBundleOptions, readMachineBundle } from "./machineInstaller/machineBundle";
export { redactKeyLikeText, MACHINE_DISK_FULL_MESSAGE } from "./machineInstaller/failureText";
export { compareVersions };

/** Installs the machine runtime. The work is done by the parts in ./machineInstaller. */
export class MachineInstallerService {
  private readonly modules: MachineInstallerModules;

  constructor(options: MachineInstallerOptions) {
    this.modules = createMachineInstallerModules({
      options,
      sshExec: options.sshExec ?? defaultMachineSshExec,
      uploadBundle: options.uploadBundle ?? defaultBundleUpload,
      now: options.now ?? (() => new Date())
    });
  }

  /** An install interrupted by the desktop closing left the machine in a known
   *  state (staged, drained, or started) but nobody watching it. The record is
   *  marked so the UI offers a retry instead of showing a step that will never
   *  finish, and `interrupted` so the automatic update finishes it: over SSH,
   *  once the machine says its program is not running, if the program was
   *  stopped before the desktop closed. Nothing is resumed from where it stopped: the next
   *  setup re-proves a half-finished drain instead of assuming it. */
  recoverInterruptedOperation(): Promise<void> {
    return this.modules.installs.recoverInterruptedOperation();
  }

  /** What this desktop would install, or why it cannot. Reading it costs one
   *  pass over the payload (~30 ms for 6 MB) and touches no machine. */
  readPayload(): MachineRuntimePayloadInfo {
    return this.modules.runtimePayload.readPayload();
  }

  upgrade(request: MachineUpgradeRequest, onProgress?: (snapshot: MachineInstallSnapshot) => void): Promise<MachineInstallResult> {
    return this.modules.installs.upgrade(request, onProgress);
  }

  /** Asked over SSH, of a machine whose one-time move was cut short (2.9):
   *  its service, program, supervisor and agents are all gone, so moving it
   *  again stops nothing. A program still there is waited for instead. */
  async programDown(target: MachineSshTarget, record: MachineInstallRecord): Promise<boolean> {
    const probe = await this.modules.machineProbe.probe(target, {
      installRoot: record.installRoot || undefined,
      userDataDir: record.userDataDir || undefined,
      serviceName: record.serviceName || undefined
    });
    const serviceGone = !probe.serviceState || ["inactive", "failed", "absent", "unknown"].includes(probe.serviceState);
    return serviceGone && !probe.runtimePids.length && !probe.supervisorPids.length && !probe.providerPids.length;
  }

  /** A setup or update running on any machine right now. The desktop must
   *  not restart for an update while one is: the SSH session would die
   *  mid-drain and leave the machine without a runtime. */
  hasActiveOperations(): boolean {
    return this.modules.installs.hasActiveOperations();
  }

  /** The setup or update running on this machine, to wait for rather than
   *  collide with. */
  activeOperation(machineId: string): Promise<MachineInstallResult> | undefined {
    return this.modules.installs.activeOperation(machineId);
  }
}
