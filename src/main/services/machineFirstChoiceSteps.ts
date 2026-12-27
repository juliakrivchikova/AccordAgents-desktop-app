import { awaitsSharingChoice, sharingSummary, type MachineCopyRoom, type MachineFirstChoice, type MachineSharingState } from "../../shared/machineSharing";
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
  /** These chosen projects are not copied by the setup after all. */
  notCopying?(machineId: string, projects: readonly string[]): Promise<void>;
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
  return awaitsSharingChoice(await steps.sharing(machineId));
}

/** What a setup copies: the projects chosen now, or without a new choice
 *  those of the last one it did not get to (the app closed, or it failed). */
export async function projectsToCopy(steps: MachineFirstChoiceSteps, machineId: string, choice: MachineFirstChoice | undefined): Promise<readonly string[]> {
  return choice ? choice.projects : (await steps.sharing(machineId))?.projectsToCopy ?? [];
}

/** The two steps of a first setup (mockup H2): "Copy instructions and tools"
 *  for a choice made now, then "Copy projects" when there are some. */
export async function runFirstChoiceSteps(steps: MachineFirstChoiceSteps, machineId: string, choice: MachineFirstChoice | undefined, projects: readonly string[],
  step: (id: "sharing" | "projects", state: "current" | "done", detail?: string) => void): Promise<void> {
  if (choice) {
    step("sharing", "current", "Saving the choice…");
    await steps.save(machineId, choice);
    await steps.ready(machineId, (message) => step("sharing", "current", message));
    step("sharing", "done", sharingSummary(choice.sharing));
  }
  if (!projects.length) return;
  step("projects", "done", await copiesOneAtATime(machineId, (message) => step("projects", "current", message), (say) => copyProjects(steps, machineId, projects, say)));
}

/** The copies under way, by machine, and who shows their progress. */
const copying = new Map<string, { done: Promise<unknown>; shown: Set<(message: string) => void> }>();

/** One setup copies to a machine at a time: another of the same machine (an
 *  AWS setup tried again while the copies left go on by themselves) shows the
 *  progress of the one that runs, then checks its own projects. Two at once
 *  each took the room the other's copies were filling for missing. */
async function copiesOneAtATime(machineId: string, say: (message: string) => void, copy: (say: (message: string) => void) => Promise<string>): Promise<string> {
  for (let running = copying.get(machineId); running; running = copying.get(machineId)) {
    say("Copying…");
    running.shown.add(say);
    await running.done.catch(() => undefined);
  }
  const shown = new Set([say]);
  const done = copy((message) => { for (const show of shown) show(message); }).finally(() => { copying.delete(machineId); });
  copying.set(machineId, { done, shown });
  return done;
}

/** Copies the projects when they fit, and says what became of them. */
async function copyProjects(steps: MachineFirstChoiceSteps, machineId: string, projects: readonly string[], say: (message: string) => void): Promise<string> {
  // Checked again: the machine's disk may have filled since the choice.
  say("Checking the room on the machine…");
  const room = await steps.room?.(machineId, projects).catch(() => undefined);
  if (room?.availableBytes !== undefined && room.neededBytes > room.availableBytes) {
    await steps.notCopying?.(machineId, projects);
    const names = projects.map((project) => project.split(/[\\/]/).filter(Boolean).pop() ?? project).join(", ");
    return `Not copied: ${names}. They need about ${roomText(room.neededBytes)} on the machine and it has ${roomText(room.availableBytes)} free; each is copied when a chat in it first runs.`;
  }
  say("Copying…");
  return steps.copiedText(await steps.copy(machineId, projects, say));
}
