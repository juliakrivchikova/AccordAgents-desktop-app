import type { MachineToolsScope } from "../../shared/machineMaintenance";
import { enabledCloudProviders, providersSignedInByKey } from "../services/cloudRunDoctor";
import type { DesktopApp } from "./desktopApp";

/** What a machine's checks and setup look at: the providers the User has on,
 *  and those its members' variables sign in by a key. A machine given no
 *  environment variables has no such keys. */
export async function machineToolsScope(desktopApp: DesktopApp, machineId: string | undefined): Promise<MachineToolsScope> {
  const { settingsService } = desktopApp;
  const sharing = machineId ? (await settingsService.getMachineSharing(machineId))?.sharing : undefined;
  return {
    providers: enabledCloudProviders((await settingsService.getPublicSettings()).providers),
    signedInByKey: sharing?.environment === false ? [] : providersSignedInByKey(await settingsService.listAgentEnvironmentVariables())
  };
}
