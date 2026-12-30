import { zhTWChatAndComposer } from "./chatAndComposer";
import { zhTWChatApprovalsAndCards } from "./chatApprovalsAndCards";
import { zhTWPanelsAndTasks } from "./panelsAndTasks";
import { zhTWPanelsBrowserAndFiles } from "./panelsBrowserAndFiles";
import { zhTWSettingsGeneral } from "./settingsGeneral";
import { zhTWSettingsMachines } from "./settingsMachines";
import { zhTWShellAndCommon } from "./shellAndCommon";

export const zhTWDictionary: Record<string, string> = {
  ...zhTWShellAndCommon,
  ...zhTWChatAndComposer,
  ...zhTWChatApprovalsAndCards,
  ...zhTWPanelsAndTasks,
  ...zhTWPanelsBrowserAndFiles,
  ...zhTWSettingsGeneral,
  ...zhTWSettingsMachines
};
