import { registerAppIpc } from "./appIpc";
import { registerTerminalIpc } from "./terminalIpc";
import { registerSettingsIpc } from "./settingsIpc";
import { registerFilesIpc } from "./filesIpc";
import { registerProjectTreeIpc } from "./projectTreeIpc";
import { registerCloudRunsIpc } from "./cloudRunsIpc";
import { registerAvatarIpc } from "./avatarIpc";
import { registerAgentsIpc } from "./agentsIpc";
import { registerGitIpc } from "./gitIpc";
import { registerSkillsIpc } from "./skillsIpc";
import { registerConversationsIpc } from "./conversationsIpc";
import { registerChatIpc } from "./chatIpc";
import { registerScriptsIpc } from "./scriptsIpc";
import { registerChatCardsIpc } from "./chatCardsIpc";
import { registerMachinesIpc } from "./machinesIpc";
import { registerHubIpc } from "./hubIpc";
import { registerSpeechIpc } from "./speechIpc";
import { registerArtifactsIpc } from "./artifactsIpc";
import { registerCliImportIpc } from "./cliImportIpc";
import { registerPlanUsageIpc } from "./planUsageIpc";
import { registerTasksIpc } from "./tasksIpc";
import { registerComposerDraftsIpc } from "./composerDraftsIpc";
import type { DesktopApp } from "../desktopApp";

/** Answers everything the window asks of the main process. */
export function registerIpc(desktopApp: DesktopApp): void {
  registerAppIpc(desktopApp);
  registerTerminalIpc(desktopApp);
  registerSettingsIpc(desktopApp);
  registerFilesIpc(desktopApp);
  registerProjectTreeIpc(desktopApp);
  registerCloudRunsIpc(desktopApp);
  registerAvatarIpc(desktopApp);
  registerAgentsIpc(desktopApp);
  registerGitIpc(desktopApp);
  registerSkillsIpc(desktopApp);
  registerConversationsIpc(desktopApp);
  registerChatIpc(desktopApp);
  registerScriptsIpc(desktopApp);
  registerChatCardsIpc(desktopApp);
  registerMachinesIpc(desktopApp);
  registerHubIpc(desktopApp);
  registerSpeechIpc(desktopApp);
  registerArtifactsIpc(desktopApp);
  registerCliImportIpc(desktopApp);
  registerPlanUsageIpc(desktopApp);
  registerTasksIpc(desktopApp);
  registerComposerDraftsIpc(desktopApp);
}
