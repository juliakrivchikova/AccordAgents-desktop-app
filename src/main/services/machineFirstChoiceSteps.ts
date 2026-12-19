import { sharingSummary, type MachineFirstChoice, type MachineSharingState } from "../../shared/machineSharing";

/** What a machine's first setup needs to give it what its owner chose
 *  (desktopApp/machineFirstChoice.ts), the same for an AWS instance and a
 *  remote VM. */
export interface MachineFirstChoiceSteps {
  sharing(machineId: string): Promise<MachineSharingState | undefined>;
  save(machineId: string, choice: MachineFirstChoice): Promise<void>;
  ready(machineId: string, say: (message: string) => void): Promise<void>;
  copy(machineId: string, projects: readonly string[], say: (message: string) => void): Promise<{ copied: string[]; failed: string[] }>;
  copiedText(result: { copied: string[]; failed: string[] }): string;
}

/** Whether the machine waits for its owner's choice (it joined by a link and
 *  nobody chose yet). */
export async function waitsForChoice(steps: MachineFirstChoiceSteps, machineId: string): Promise<boolean> {
  const state = await steps.sharing(machineId);
  return Boolean(state && !state.chosenAt);
}

/** The two steps of a first setup (mockup H2): "From this computer", then
 *  "Copy projects" when some were chosen. */
export async function runFirstChoiceSteps(steps: MachineFirstChoiceSteps, machineId: string, choice: MachineFirstChoice,
  step: (id: "sharing" | "projects", state: "current" | "done", detail?: string) => void): Promise<void> {
  step("sharing", "current", "Saving the choice…");
  await steps.save(machineId, choice);
  await steps.ready(machineId, (message) => step("sharing", "current", message));
  step("sharing", "done", sharingSummary(choice.sharing));
  if (!choice.projects.length) return;
  step("projects", "current", "Copying…");
  const copied = await steps.copy(machineId, choice.projects, (message) => step("projects", "current", message));
  step("projects", "done", steps.copiedText(copied));
}
