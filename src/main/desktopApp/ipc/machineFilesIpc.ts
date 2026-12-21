import { ipcMain } from "electron";
import type { AwsDiskChosenWork, AwsDiskCleanCategory } from "../../../shared/types";
import { isMachineFirstChoice, isMachineSharing } from "../../../shared/machineSharing";
import { AwsInstanceDiskService } from "../../services/awsInstanceDisk";
import { AwsInstanceProjectsService } from "../../services/awsInstanceProjects";
import { assertMachineId } from "../machineRequests";
import { machineFirstChoiceSteps, machineSharingSources, saveMachineSharing } from "../machineFirstChoice";
import { sendToMainWindow } from "../windowState";
import type { DesktopApp } from "../desktopApp";

/**
 * A remote VM's page: what it gets from this computer, its projects and its
 * disk. The same services the AWS page's Projects and Disk run on, asked of
 * the VM's machine by its id instead of the configured instance's.
 */
export function registerMachineFilesIpc(desktopApp: DesktopApp): void {
  const services = new Map<string, { disk: AwsInstanceDiskService; projects: AwsInstanceProjectsService }>();
  const forMachine = async (id: unknown): Promise<{ disk: AwsInstanceDiskService; projects: AwsInstanceProjectsService }> => {
    const machineId = assertMachineId(id);
    if (!(await desktopApp.settingsService.listMachines()).some((machine) => machine.id === machineId)) {
      services.delete(machineId);
      throw new Error("This machine is no longer among the machines of this computer.");
    }
    const known = services.get(machineId);
    if (known) return known;
    const disk = new AwsInstanceDiskService({
      machine: async () => {
        const link = desktopApp.machineLinkService;
        return link?.machineSupports(machineId, "disk") ? { key: machineId, run: (request) => link.operateMachine(machineId, { op: "disk", request }) } : undefined;
      },
      log: (event, data) => { void desktopApp.debugLogService.write(event, { machineId, ...data }); },
      removed: async (paths) => { await desktopApp.cloudRunPreparation.forgetRemovedCopies(paths); }
    });
    const projects = new AwsInstanceProjectsService({
      record: async () => ({ machineId, projects: await desktopApp.cloudRunPreparation.machineProjects(machineId),
        ready: Boolean(desktopApp.machineLinkService?.machineSupports(machineId, "project.copy")) }),
      listCopies: () => disk.list("@mirrors"),
      knownProjects: async () => (await machineSharingSources(desktopApp)).projects,
      copy: (target, localPath, signal, progress) => desktopApp.cloudRunPreparation.prepareProject(target, localPath, signal, progress, { checkCopy: true }),
      forget: async (target, localPaths) => { for (const localPath of localPaths) await desktopApp.cloudRunPreparation.forgetProject(target, localPath); },
      progress: (progress) => sendToMainWindow(desktopApp, "machines:project-progress", { ...progress, machineId })
    });
    const entry = { disk, projects };
    services.set(machineId, entry);
    return entry;
  };

  ipcMain.handle("machines:copy-room", (_event, machineId: unknown, projects: unknown) => machineFirstChoiceSteps(desktopApp).room!(assertMachineId(machineId), Array.isArray(projects) ? projects.filter((item): item is string => typeof item === "string").slice(0, 200) : []));
  ipcMain.handle("machines:disk", async (_event, machineId: string, options?: { refresh?: boolean }) => (await forMachine(machineId)).disk.report(options));
  ipcMain.handle("machines:disk-clean", async (_event, machineId: string, category: AwsDiskCleanCategory) => (await forMachine(machineId)).disk.clean(category));
  ipcMain.handle("machines:disk-list", async (_event, machineId: string, path?: string) => (await forMachine(machineId)).disk.list(path));
  ipcMain.handle("machines:disk-delete", async (_event, machineId: string, paths: string[], options?: { withWork?: AwsDiskChosenWork }) =>
    (await forMachine(machineId)).disk.remove(paths, options?.withWork));
  ipcMain.handle("machines:projects", async (_event, machineId: string) => (await forMachine(machineId)).projects.list());
  ipcMain.handle("machines:project-add", async (_event, machineId: string, localPath: string) => (await forMachine(machineId)).projects.add(localPath));
  ipcMain.handle("machines:project-add-cancel", async (_event, machineId: string, localPath: string) => { (await forMachine(machineId)).projects.cancel(localPath); });

  // What a machine gets from this computer (shared/machineSharing.ts).
  ipcMain.handle("machines:sharing", async (_event, machineId: string) => (await desktopApp.settingsService.getMachineSharing(assertMachineId(machineId))) ?? null);
  ipcMain.handle("machines:sharing-save", async (_event, machineId: string, sharing: unknown) => {
    if (!isMachineSharing(sharing)) throw new Error("Choose what the machine gets.");
    const id = assertMachineId(machineId);
    await saveMachineSharing(desktopApp, id, sharing);
    return desktopApp.settingsService.getMachineSharing(id);
  });
  ipcMain.handle("machines:sharing-sources", () => machineSharingSources(desktopApp));
}

/** A first choice from the renderer, checked before anything acts on it. */
export function machineFirstChoiceFrom(value: unknown): import("../../../shared/machineSharing").MachineFirstChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isMachineFirstChoice(value)) throw new Error("Choose what the machine gets.");
  return { sharing: value.sharing, projects: [...new Set(value.projects)] };
}
