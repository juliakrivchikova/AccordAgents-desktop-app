import type { zhCNDictionary } from "../zhCN";
import { zhTWChatAndComposer } from "./chatAndComposer";
import { zhTWChatApprovalsAndCards } from "./chatApprovalsAndCards";
import { zhTWPanelsAndTasks } from "./panelsAndTasks";
import { zhTWPanelsBrowserAndFiles } from "./panelsBrowserAndFiles";
import { zhTWSentences } from "./sentences";
import { zhTWSettingsGeneral } from "./settingsGeneral";
import { zhTWSettingsMachines } from "./settingsMachines";
import { zhTWShellAndCommon } from "./shellAndCommon";

export const zhTWDictionary: Record<keyof typeof zhCNDictionary, string> = {
  ...zhTWShellAndCommon,
  ...zhTWChatAndComposer,
  ...zhTWChatApprovalsAndCards,
  ...zhTWPanelsAndTasks,
  ...zhTWPanelsBrowserAndFiles,
  ...zhTWSentences,
  ...zhTWSettingsGeneral,
  ...zhTWSettingsMachines
};
