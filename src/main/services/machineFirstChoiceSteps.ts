import { sharingSummary, type MachineCopyRoom, type MachineFirstChoice, type MachineSharingState } from "../../shared/machineSharing";
import type { MachineMaintenanceOperation } from "../../shared/machineMaintenance";
import { machineCopyRoom, machineFreeBytes, roomText } from "./projectCopy/copyRoom";

/** What a machine's first setup needs to give it what its owner chose
 *  (desktopApp/machineFirstChoice.ts), the same for an AWS instance and a
 *  remote VM. */
export interface MachineFirstChoiceSteps {
  sharing(machineId: string): Promise<MachineSharingState | undefined>;
  save(machineId: string, choice: MachineFirstChoice): Promise<void>;
  ready(machineId: string, say: (message: string) => void): Promise<void>;
  copy(machineId: string, projects: readonly string[], say: (message: string) => void): Promise<{ copied: string[]; failed: string[] }>;
  copiedText(result: { copied: string[]; failed: string[] }): string;
  /** Whether the projects fit on the machine together. */
  room?(machineId: string, projects: readonly string[]): Promise<MachineCopyRoom>;
}

/** Whether the projects fit on the machine together, its free space asked
 *  of it through its link; the copies it has already need no room. */
export function machineRoomOn(link: { operateMachine(machineId: string, operation: MachineMaintenanceOperation): Promise<unknown> } | undefined,
  machineId: string, projects: readonly string[], copied?: () => Promise<Record<string, string>>): Promise<MachineCopyRoom> {
  return machineCopyRoom(projects, () => machineFreeBytes(link && ((operation) => link.operateMachine(machineId, operation))), copied);
}

/** Whether the machine waits for its owner's choice (it joined by a link and
 *  nobody chose yet). */
export async function waitsForChoice(steps: MachineFirstChoiceSteps, machineId: string): Promise<boolean> {
  const state = await steps.sharing(machineId);
  return Boolean(state && !state.chosenAt);
}

/** The two steps of a first setup (mockup H2): "Copy instructions and tools", then
 *  "Copy projects" when some were chosen. */
export async function runFirstChoiceSteps(steps: MachineFirstChoiceSteps, machineId: string, choice: MachineFirstChoice,
  step: (id: "sharing" | "projects", state: "current" | "done", detail?: string) => void): Promise<void> {
  step("sharing", "current", "Saving the choice…");
  await steps.save(machineId, choice);
  await steps.ready(machineId, (message) => step("sharing", "current", message));
  step("sharing", "done", sharingSummary(choice.sharing));
  if (!choice.projects.length) return;
  // Checked again: the machine's disk may have filled since the choice.
  step("projects", "current", "Checking the room on the machine…");
  const room = await steps.room?.(machineId, choice.projects).catch(() => undefined);
  if (room?.availableBytes !== undefined && room.neededBytes > room.availableBytes) {
    const names = choice.projects.map((project) => project.split(/[\\/]/).filter(Boolean).pop() ?? project).join(", ");
    step("projects", "done", `Not copied: ${names}. They need about ${roomText(room.neededBytes)} on the machine and it has ${roomText(room.availableBytes)} free; each is copied when a chat in it first runs.`);
    return;
  }
  step("projects", "current", "Copying…");
  const copied = await steps.copy(machineId, choice.projects, (message) => step("projects", "current", message));
  step("projects", "done", steps.copiedText(copied));
}
