import type { zhCNDictionary } from "../zhCN";
import { zhTWChatAndComposer } from "./chatAndComposer";
import { zhTWChatApprovalsAndCards } from "./chatApprovalsAndCards";
import { zhTWPanelsAndTasks } from "./panelsAndTasks";
import { zhTWPanelsBrowserAndFiles } from "./panelsBrowserAndFiles";
import { zhTWPapersAndComments } from "./papersAndComments";
import { zhTWPaperStatuses } from "./paperStatuses";
import { zhTWPaperWindow } from "./paperWindow";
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
  ...zhTWPapersAndComments,
  ...zhTWPaperStatuses,
  ...zhTWPaperWindow,
  ...zhTWSentences,
  ...zhTWSettingsGeneral,
  ...zhTWSettingsMachines
};
