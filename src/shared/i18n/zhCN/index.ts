import { zhCNChatAndComposer } from "./chatAndComposer";
import { zhCNChatApprovalsAndCards } from "./chatApprovalsAndCards";
import { zhCNPanelsAndTasks } from "./panelsAndTasks";
import { zhCNPanelsBrowserAndFiles } from "./panelsBrowserAndFiles";
import { zhCNPapersAndComments } from "./papersAndComments";
import { zhCNPaperStatuses } from "./paperStatuses";
import { zhCNPaperWindow } from "./paperWindow";
import { zhCNSentences } from "./sentences";
import { zhCNSettingsGeneral } from "./settingsGeneral";
import { zhCNSettingsMachines } from "./settingsMachines";
import { zhCNShellAndCommon } from "./shellAndCommon";

export const zhCNDictionary = {
  ...zhCNShellAndCommon,
  ...zhCNChatAndComposer,
  ...zhCNChatApprovalsAndCards,
  ...zhCNPanelsAndTasks,
  ...zhCNPanelsBrowserAndFiles,
  ...zhCNPapersAndComments,
  ...zhCNPaperStatuses,
  ...zhCNPaperWindow,
  ...zhCNSentences,
  ...zhCNSettingsGeneral,
  ...zhCNSettingsMachines
};
