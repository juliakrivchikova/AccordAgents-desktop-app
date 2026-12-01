import type { DesktopApp } from "./desktopApp";

/**
 * A member saves a value into Settings → Environment (app_environment_save),
 * a member on this computer directly, one on a cloud machine through the
 * machine link: the same save either way. A new name is saved at once; an
 * existing one only once the User approved replacing it on a card. Members'
 * processes then take the new set as soon as they hold no work, as after a
 * save on the Environment page.
 */
export async function saveMemberEnvironment(
  desktopApp: DesktopApp,
  name: string,
  value: string,
  replace: boolean
): Promise<"saved" | "replaced" | "exists"> {
  const result = await desktopApp.settingsService.saveMemberAgentEnvironmentVariable(name, value, replace);
  if (result !== "exists") {
    await desktopApp.cliAgentRunner.environmentChanged();
    desktopApp.cliAgentRunner.invalidateAgentReadiness();
  }
  return result;
}

export function wireMemberEnvironment(desktopApp: DesktopApp): void {
  desktopApp.chatService.setEnvironmentHost({
    save: (name, value, replace) => saveMemberEnvironment(desktopApp, name, value, replace),
    has: async (name) => {
      const id = (key: string): string => process.platform === "win32" ? key.toUpperCase() : key;
      return (await desktopApp.settingsService.listAgentEnvironmentVariables()).some((variable) => id(variable.key) === id(name));
    }
  });
}
