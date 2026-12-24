import type { EnvironmentNameState, EnvironmentSaveResult } from "../../shared/environmentSave";
import { saveEnvironmentWithoutAskingOn } from "../../shared/newChatDefaults";
import type { DesktopApp } from "./desktopApp";

/**
 * A member saves a value into Settings → Environment (app_environment_save),
 * a member on this computer directly, one on a cloud machine through the
 * machine link: the same save either way. A new name is saved at once while
 * the User's switch (Save environment variables without asking) is on here,
 * the computer that keeps Settings → Environment: a machine reads the switch
 * as this computer last published it, so one turned off since is still
 * honoured, and its member asks on a card. An existing or deleted name, or
 * any once the switch is off, is saved only once the User approved it on a
 * card (`replace`). Members' processes then take the new set as soon as they
 * hold no work, as after a save on the Environment page.
 */
export async function saveMemberEnvironment(
  desktopApp: DesktopApp,
  name: string,
  value: string,
  replace: boolean
): Promise<EnvironmentSaveResult> {
  if (!replace && !saveEnvironmentWithoutAskingOn((await desktopApp.settingsService.getPublicSettings()).newChatDefaults)) {
    return await memberEnvironmentState(desktopApp, name);
  }
  const result = await desktopApp.settingsService.saveMemberAgentEnvironmentVariable(name, value, replace);
  if (result === "saved" || result === "replaced") await agentEnvironmentSaved(desktopApp);
  return result;
}

/** After a change in Settings → Environment, the User's or a member's: work
 *  in progress keeps running with the values it started with; each member's
 *  process is replaced as soon as it holds no work. */
export async function agentEnvironmentSaved(desktopApp: DesktopApp): Promise<void> {
  await desktopApp.cliAgentRunner.environmentChanged();
  // CLAUDE_CONFIG_DIR and CODEX_HOME say where the CLIs keep their memory.
  desktopApp.cliMemorySync.projectsChanged();
  desktopApp.cliAgentRunner.invalidateAgentReadiness();
}

/** Where a name stands in Settings → Environment, for a member's card. */
export function memberEnvironmentState(desktopApp: DesktopApp, name: string): Promise<EnvironmentNameState> {
  return desktopApp.settingsService.agentEnvironmentNameState(name);
}

export function wireMemberEnvironment(desktopApp: DesktopApp): void {
  desktopApp.chatService.environmentSaves.setEnvironmentHost({
    save: (name, value, replace) => saveMemberEnvironment(desktopApp, name, value, replace),
    state: (name) => memberEnvironmentState(desktopApp, name)
  });
}
