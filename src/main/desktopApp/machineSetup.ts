import { createHash } from "node:crypto";
import path from "node:path";
import { CloudRunPreparationService } from "../services/cloudRunPreparation";
import { app } from "electron";
import { machineSigningKey } from "../../shared/machineLink";
import { MachineInstallerService } from "../services/machineInstaller";
import { MachinePowerHandoffService } from "../services/machinePowerHandoff";
import { isMachineAutoUpgradeOperation, isMachineRecoveryOperation, type MachineMirrorBootstrapResult } from "../../shared/machineInstall";
import { machineRuntimePayload, requireMachineLink } from "./machines";
import { sendToMainWindow } from "./windowState";
import type { DesktopApp } from "./desktopApp";
import { prepareJoinedCloudRun } from "./awsJoinedMachine";
import { copyProjectThroughServer } from "../services/projectCopy/copier";
import { sweepProjectSnapshots } from "../services/projectCopy/snapshot";

/**
 * Puts a project on a machine once, through the server (agreement «единый
 * механизм обслуживания машин через сервер», 2.5). A machine set up over SSH
 * takes copies once its one-time move gave it a program that does (2.9).
 */
export async function bootstrapMachineProject(desktopApp: DesktopApp, machineId: string, localPath: string,
  signal?: AbortSignal, progress?: (message: string) => void): Promise<MachineMirrorBootstrapResult> {
  const link = desktopApp.machineLinkService;
  if (!link?.machineSupports(machineId, "project.copy")) {
    throw new Error("The program on this machine is too old to take a copy of the project. It is updated automatically once the machine is connected and idle; try again then.");
  }
  return copyProjectThroughServer({
    link: link.projectCopyLink(),
    snapshots: projectSnapshotFolder(),
    waitForConnected: async (id, timeoutMs) => Boolean(await desktopApp.machineLinkService?.waitForConnected(id, timeoutMs))
  }, machineId, localPath, signal, progress);
}

/** Where this profile keeps the snapshots it sends: its own folder, so a
 *  second copy of the app never takes another's snapshot for a leftover. */
function projectSnapshotFolder(): string {
  const profile = createHash("sha256").update(app.getPath("userData")).digest("hex").slice(0, 12);
  return path.join(app.getPath("temp"), `accordagents-project-copies-${profile}`);
}

export function createMachineSetup(desktopApp: DesktopApp): void {
  // A snapshot left when the app quit or stopped mid-copy goes as it starts.
  void sweepProjectSnapshots(projectSnapshotFolder()).catch(() => undefined);
  desktopApp.machineInstallerService = new MachineInstallerService({
    store: desktopApp.settingsService,
    getEnrollmentJson: (machineId) => requireMachineLink(desktopApp).enrollmentJson(machineId),
    restoreEnrollment: (machineId, requested, installed, installedMachineId) => requireMachineLink(desktopApp).restoreEnrollment(machineId, requested, installed, installedMachineId),
    waitForConnected: (machineId, timeoutMs, expectAppVersion) =>
      requireMachineLink(desktopApp).waitForConnected(machineId, timeoutMs, expectAppVersion),
    roomLinkDown: (machineId) => desktopApp.machineLinkService?.roomLinkDown(machineId) ?? false,
    payload: machineRuntimePayload,
    machineName: async (machineId) => (await desktopApp.settingsService.listMachines()).find((machine) => machine.id === machineId)?.name,
    // The runtime it installs says its key: the User's server admits it from
    // then on (the roster names it), before it first connects.
    adoptIdentity: (machineId, identity) => requireMachineLink(desktopApp).adoptMachineIdentity(machineId, identity),
    updatesItself: (machineId) => desktopApp.machineLinkService?.machineUpdatesItself(machineId) ?? false,
    identityKnown: async (machineId) => {
      const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.id === machineId);
      return Boolean(machine?.deviceId && machineSigningKey(machine));
    },
    // Minutes pass between the preflight and the drain; a member may have
    // started on the machine meanwhile. Asked afresh, and a stale answer is not
    // taken as idle.
    // Only for the automatic update: the button is the recovery path and must
    // still be able to replace a runtime that no longer answers.
    beforeDrain: async (record, operationId, purpose) => {
      // Set up again because the machine said its program was not running: if
      // it came back meanwhile, it may be running turns again.
      if (isMachineRecoveryOperation(operationId)) {
        return desktopApp.machineLinkService?.isMachineConnected(record.machineId)
          ? "The machine's program came back while it was being set up again, so it was not stopped."
          : undefined;
      }
      // The Update button may replace a runtime that does not answer; a healthy
      // one is never stopped mid-turn only to hand it a stop key.
      if (!isMachineAutoUpgradeOperation(operationId) && purpose !== "key") return undefined;
      const activity = await desktopApp.machineLinkService?.machineActivity(record.machineId);
      if (!activity?.connected) return "The machine is not connected right now, so its runtime was not stopped.";
      if (!activity.fresh) return "The machine did not say what it is doing in time, so its runtime was not stopped.";
      if (activity.activeRunIds.length > 0) {
        return "A member started work on the machine while the update was being staged, so its runtime was not stopped.";
      }
      return undefined;
    },
    // A machine on this app's AWS instance gets the stop key the setup command
    // minted, so it stops the instance itself after three idle hours.
    machinePower: (machineId) => desktopApp.cloudRunAwsService.machinePowerFor(machineId),
    logger: (event, payload) => {
      void desktopApp.debugLogService.write(event, payload);
    }
  });

  desktopApp.cloudRunPreparation = new CloudRunPreparationService({
    onProgress: snapshot => sendToMainWindow(desktopApp, "machines:cloud-run-progress", snapshot),
    configuredInstanceId: async () => (await desktopApp.settingsService.getPublicSettings()).cloudRuns.awsHandle?.instanceId,
    listInstalls: () => desktopApp.settingsService.listMachineInstalls(),
    bootstrapProject: (machineId, localPath, signal, progress) => bootstrapMachineProject(desktopApp, machineId, localPath, signal, progress),
    copiesThroughServer: (machineId) => Boolean(desktopApp.machineLinkService?.machineSupports(machineId, "project.copy")),
    listCopies: () => desktopApp.settingsService.listMachineProjects(),
    saveCopies: (machineId, projects) => desktopApp.settingsService.saveMachineProjects(machineId, projects),
    saveInstall: (record) => desktopApp.settingsService.saveMachineInstall(record),
    joined: (request, report) => prepareJoinedCloudRun(desktopApp, request, report)
  });

  void desktopApp.machineInstallerService.recoverInterruptedOperation();

  // Phones paired through the shared relay were handed the key that starts the
  // AWS machine. Nothing hands it out any more (a phone talks only to the
  // User's server); the records say who kept a copy, and a removed machine
  // settles them.
  desktopApp.machinePowerHandoffService = new MachinePowerHandoffService({
    getDeviceStartKey: async () => (await desktopApp.cloudRunAwsService.deviceWakePower())?.config,
    listMachinePowerHandoffs: () => desktopApp.settingsService.listMachinePowerHandoffs(),
    saveMachinePowerHandoffs: (records) => desktopApp.settingsService.saveMachinePowerHandoffs(records)
  });
}
