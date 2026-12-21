import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { MachineSharing, MachineSharingSources } from "../../shared/machineSharing";
import { newChatProjects } from "../../shared/newChat";
import { commandEnvironment } from "../services/command";
import { resolvePortableAgentSetupRoots } from "../services/remoteAgentSetup/bundle";
import { ensureMachineAgentSetup, refreshFailed, refreshMachineAgentSetup } from "./machineAgentSetup";
import type { DesktopApp } from "./desktopApp";
import { machineRoomOn, type MachineFirstChoiceSteps } from "../services/machineFirstChoiceSteps";

/**
 * What a machine gets from this computer, chosen at its first connection or
 * changed on its page, the same for an AWS instance and a remote VM
 * (shared/machineSharing.ts). The environment goes with the machine's next
 * settings; the agent setup is built for the choice and named there too, and
 * a machine's program applies it by itself (removing what was turned off).
 */
export async function saveMachineSharing(desktopApp: DesktopApp, machineId: string, sharing: MachineSharing): Promise<void> {
  await desktopApp.settingsService.saveMachineSharing(machineId, sharing);
  void desktopApp.debugLogService.write("machines.sharing.saved", { machineId, ...sharing });
  await desktopApp.machineLinkService?.syncSettings().catch(() => undefined);
  void refreshMachineAgentSetup(desktopApp).catch(refreshFailed(desktopApp));
}

/** During a setup: the chosen agent setup there and switched on now, not at
 *  the first turn. */
export async function makeMachineSharingReady(desktopApp: DesktopApp, machineId: string, say: (message: string) => void, signal?: AbortSignal): Promise<void> {
  const machine = (await desktopApp.settingsService.listMachines()).find((item) => item.id === machineId);
  if (!machine) throw new Error("The machine is no longer among the machines of this computer.");
  await desktopApp.machineLinkService?.syncSettings();
  await ensureMachineAgentSetup(desktopApp, machine, say, signal);
}

/** The projects chosen at the first connection, copied one by one the way a
 *  chat's first turn copies one. One that fails is copied at that turn. */
export async function copyChosenProjects(desktopApp: DesktopApp, machineId: string, projects: readonly string[], say: (message: string) => void,
  signal?: AbortSignal): Promise<{ copied: string[]; failed: string[] }> {
  const copied: string[] = [], failed: string[] = [];
  for (const localPath of projects) {
    signal?.throwIfAborted();
    const name = path.basename(localPath);
    say(`Copying ${name}…`);
    try {
      await desktopApp.cloudRunPreparation.prepareProject(machineId, localPath, signal, (message) => say(`${name}: ${message}`), { checkCopy: true });
      copied.push(name);
    } catch (error) {
      if (signal?.aborted) throw error;
      failed.push(name);
      void desktopApp.debugLogService.write("machines.first-choice.copy-failed", { machineId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { copied, failed };
}

/** The step's last line: what was copied, and what waits for its first chat. */
export function copiedText(result: { copied: string[]; failed: string[] }): string {
  const parts = [result.copied.length ? `Copied: ${result.copied.join(", ")}.` : "",
    result.failed.length ? `Not copied: ${result.failed.join(", ")}; copied when a chat in it first runs.` : ""];
  return parts.filter(Boolean).join(" ") || "Nothing to copy.";
}

/** What this computer has of each item, read the way the agent setup is
 *  (the CLIs' own homes), and the projects of the New chat list. */
export async function machineSharingSources(desktopApp: DesktopApp): Promise<MachineSharingSources> {
  const manual = (await desktopApp.settingsService.getManualAgentEnvironment()).env;
  const roots = resolvePortableAgentSetupRoots({}, { ...commandEnvironment(), ...manual });
  const names = async (dir: string, kind: "dir" | "file"): Promise<string[]> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => !entry.name.startsWith(".") && (kind === "dir" ? entry.isDirectory() || entry.isSymbolicLink() : entry.isFile() || entry.isSymbolicLink()))
      .map((entry) => entry.name);
  };
  const exists = (file: string): Promise<boolean> => stat(file).then((info) => info.isFile(), () => false);
  const skills = new Set((await Promise.all([roots.codexHomeDir, roots.agentsHomeDir, roots.claudeConfigDir, roots.geminiConfigDir]
    .map((root) => names(path.join(root, "skills"), "dir")))).flat());
  const rules = (await Promise.all([roots.codexHomeDir, roots.claudeConfigDir].map((root) => names(path.join(root, "rules"), "file")))).flat();
  return {
    claudeMd: await exists(path.join(roots.claudeConfigDir, "CLAUDE.md")),
    agentsMd: await exists(path.join(roots.codexHomeDir, "AGENTS.md")),
    skills: skills.size,
    rules: rules.length,
    // Counted as machines get them: this computer's own found variables too,
    // but not its folder paths.
    environment: (await desktopApp.settingsService.exportMachineSettingsSnapshot().catch(() => undefined))?.agentEnvironment.length ?? 0,
    projects: newChatProjects(await desktopApp.storageService.listConversations(), undefined).projects
  };
}

/** The first-choice steps of a machine's setup, for the AWS and the remote
 *  VM setups alike. */
export function machineFirstChoiceSteps(desktopApp: DesktopApp): MachineFirstChoiceSteps {
  return {
    sharing: (machineId) => desktopApp.settingsService.getMachineSharing(machineId),
    save: (machineId, choice) => saveMachineSharing(desktopApp, machineId, choice.sharing),
    ready: (machineId, say) => makeMachineSharingReady(desktopApp, machineId, say),
    copy: (machineId, projects, say) => copyChosenProjects(desktopApp, machineId, projects, say),
    room: (machineId, projects) => machineRoomOn(desktopApp.machineLinkService, machineId, projects, () => desktopApp.cloudRunPreparation.machineProjects(machineId)),
    copiedText
  };
}

