import { ipcMain } from "electron";
import type {
  AnswerMachineInactivityRequest, CreateMachineRequest, CreateMachineResult, MachineEnrollmentRequest, MachineInactivityQuestion,
  MachineListResult, MachineTrustedDevicesResult, RemoveMachineRequest, SaveTrustedDeviceRequest
} from "../../../shared/machineLink";
import type { MachineInstallRecord } from "../../../shared/machineInstall";
import { publishHubRoster } from "../hubRoster";
import { accountSignInRequest, assertMachineId, machineListResult, trustedDevicesResult } from "../machineRequests";
import { createMachine, removeMachine } from "../machines";
import { createMachineInvite } from "../machineInvites";
import { createAwsMachine } from "../awsMachineJoin";
import type { CreateAwsMachineRequest } from "../../../shared/machineLink";
import { readThisMachine } from "../../services/hostedMachines/thisMachine";
import type { CreateHostedVmRequest, ResizeHostedVmRequest } from "../../../shared/types";
import { sendToMainWindow } from "../windowState";
import { machineFirstChoiceFrom } from "./machineFilesIpc";
import type { DesktopApp } from "../desktopApp";

export function registerMachinesIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("machines:list", async (): Promise<MachineListResult> => machineListResult(desktopApp));

  ipcMain.handle("machines:this-machine", () => readThisMachine());

  ipcMain.handle("machines:prepare-cloud-run", async (_event, request: import("../../../shared/cloudRunPreparation").PrepareCloudRunRequest) => {
    return desktopApp.cloudRunPreparation.prepare(request, () => {});
  });

  ipcMain.handle("machines:get-cloud-run-preparation", (_event, request: import("../../../shared/cloudRunPreparation").PrepareCloudRunRequest) => desktopApp.cloudRunPreparation.snapshot(request));

  ipcMain.handle("machines:create", async (_event, request: CreateMachineRequest): Promise<CreateMachineResult> => {
    return createMachine(desktopApp, request);
  });

  ipcMain.handle("machines:create-invite", () => createMachineInvite(desktopApp));

  ipcMain.handle("machines:create-aws", (_event, request: CreateAwsMachineRequest) => createAwsMachine(desktopApp, request));

  // Finish setup of a remote VM, and the checks that say it is needed.
  ipcMain.handle("machines:remote-vm-checks", (_event, machineId: string) => desktopApp.remoteVmSetup.checks(assertMachineId(machineId)));
  ipcMain.handle("machines:remote-vm-setup", (_event, machineId: string, choice?: unknown) =>
    desktopApp.remoteVmSetup.start(assertMachineId(machineId), machineFirstChoiceFrom(choice)));
  ipcMain.handle("machines:remote-vm-setups", () => desktopApp.remoteVmSetup.list());
  // The accounts of the CLIs on a machine; its code and Cancel go the way of every sign-in (cloud-runs:submit-auth-code, cancel-auth).
  ipcMain.handle("machines:account-sign-in", (_event, request: unknown) => desktopApp.machineAccountSignIns.start(accountSignInRequest(request)));
  ipcMain.handle("machines:account-sign-ins", () => desktopApp.machineAccountSignIns.list());
  ipcMain.handle("machines:take-notice-opened", () => desktopApp.machineStartsWatch?.takeNoticeOpened() ?? false);

  // Virtual machines on this Mac (Hosted).
  ipcMain.handle("hosted:view", () => desktopApp.hostedMachines.view());
  ipcMain.handle("hosted:prepare", () => desktopApp.hostedPreparation.start());
  ipcMain.handle("hosted:prepare-state", () => desktopApp.hostedPreparation.snapshot());
  ipcMain.handle("hosted:check-link", (_event, link: unknown) => desktopApp.hostedMachines.checkLink(typeof link === "string" ? link.slice(0, 4096) : ""));
  ipcMain.handle("hosted:limits", (_event, vmId: unknown) => desktopApp.hostedMachines.limits(typeof vmId === "string" ? vmId : undefined));
  ipcMain.handle("hosted:create", (_event, request: CreateHostedVmRequest) => desktopApp.hostedMachines.create(request));
  ipcMain.handle("hosted:creations", () => desktopApp.hostedMachines.listCreations());
  ipcMain.handle("hosted:resize", (_event, request: ResizeHostedVmRequest) => desktopApp.hostedMachines.resize(request));
  ipcMain.handle("hosted:delete", (_event, vmId: unknown) => desktopApp.hostedMachines.remove(typeof vmId === "string" ? vmId : ""));

  // Try again for a release of its program that was swapped back (F4).
  ipcMain.handle("machines:program-retry", async (_event, machineId: unknown) => {
    const id = assertMachineId(machineId);
    const link = desktopApp.machineLinkService;
    if (!link?.machineSupports(id, "program.retry")) throw new Error("The machine is not connected now.");
    await link.operateMachine(id, { op: "program.retry" });
  });

  // Starts of virtual machines waiting for confirmation (mockups v16 D1, D9).
  const text = (value: unknown) => typeof value === "string" ? value.slice(0, 200) : "";
  ipcMain.handle("machine-starts:view", () => desktopApp.machineStartsWatch.view());
  ipcMain.handle("machine-starts:confirm", (_event, requestId: unknown, startHash: unknown) => desktopApp.machineStartsWatch.confirm(text(requestId), text(startHash)));

  ipcMain.handle("machines:inactivity-questions", (): MachineInactivityQuestion[] => desktopApp.machineInactivityQuestions.list());

  ipcMain.handle("machines:inactivity-answer", async (_event, request: AnswerMachineInactivityRequest): Promise<MachineInactivityQuestion[]> => {
    const id = typeof request?.machineId === "string" ? request.machineId : "";
    if (request?.answer === "keep" || request?.answer === "remove") {
      await desktopApp.machineInactivityQuestions.answer(id, request.answer, (machineId) => removeMachine(desktopApp, machineId));
    }
    return desktopApp.machineInactivityQuestions.list();
  });

  ipcMain.handle("machines:remove", async (_event, request: RemoveMachineRequest): Promise<MachineListResult> => {
    const id = typeof request?.id === "string" ? request.id.trim() : "";
    if (!id) {
      throw new Error("Machine id is required.");
    }
    return removeMachine(desktopApp, id);
  });

  ipcMain.handle("machines:install-list", async (): Promise<MachineInstallRecord[]> => desktopApp.settingsService.listMachineInstalls());

  // A machine answers the devices on this list, so the User can see exactly
  // which ones they are and take one off.
  ipcMain.handle("machines:trusted-devices", async (): Promise<MachineTrustedDevicesResult> => trustedDevicesResult(desktopApp));

  ipcMain.handle("machines:trust-device", async (_event, request: SaveTrustedDeviceRequest): Promise<MachineTrustedDevicesResult> => {
    await desktopApp.settingsService.saveTrustedDevice({
      deviceId: String(request?.deviceId ?? "").trim(),
      publicKeyDerBase64: String(request?.publicKeyDerBase64 ?? "").trim(),
      role: request?.role === "phone" ? "phone" : "desktop",
      name: String(request?.name ?? "").trim() || "Another device",
      addedAt: new Date().toISOString()
    });
    publishHubRoster(desktopApp);
    return trustedDevicesResult(desktopApp);
  });

  ipcMain.handle("machines:untrust-device", async (_event, deviceId: string): Promise<MachineTrustedDevicesResult> => {
    await desktopApp.settingsService.removeTrustedDevice(String(deviceId ?? "").trim());
    publishHubRoster(desktopApp);
    return trustedDevicesResult(desktopApp);
  });

  ipcMain.handle("machines:enrollment", async (_event, request: MachineEnrollmentRequest): Promise<CreateMachineResult> => {
    const id = typeof request?.id === "string" ? request.id.trim() : "";
    const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.id === id);
    if (!machine) {
      throw new Error("Machine not found.");
    }
    const pairing = await desktopApp.settingsService.getMachinePairing(machine.pairingKey);
    if (!pairing) {
      throw new Error("The machine's enrollment is missing; remove and add the machine again.");
    }
    return { machine, enrollmentJson: JSON.stringify(pairing, null, 2) };
  });
}
