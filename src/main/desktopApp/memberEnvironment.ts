import type { EnvironmentNameState, EnvironmentSaveResult } from "../../shared/environmentSave";
import type { DesktopApp } from "./desktopApp";

/**
 * A member saves a value into Settings → Environment (app_environment_save),
 * a member on this computer directly, one on a cloud machine through the
 * machine link: the same save either way. A new name is saved at once; an
 * existing or deleted one only once the User approved it on a card. Members'
 * processes then take the new set as soon as they hold no work, as after a
 * save on the Environment page.
 */
export async function saveMemberEnvironment(
  desktopApp: DesktopApp,
  name: string,
  value: string,
  replace: boolean
): Promise<EnvironmentSaveResult> {
  const result = await desktopApp.settingsService.saveMemberAgentEnvironmentVariable(name, value, replace);
  if (result === "saved" || result === "replaced") {
    await desktopApp.cliAgentRunner.environmentChanged();
    desktopApp.cliAgentRunner.invalidateAgentReadiness();
  }
  return result;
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
