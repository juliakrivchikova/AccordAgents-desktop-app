import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { BrowserService } from "../../services/browser/browserService";
import { readBrowserCommand, readConversationId, readMachineId, readMachinePageAsk, readPaths, readPreferencesUpdate, readServerCommand, readSlot } from "../../services/browser/browserRequests";
import { assertAppPage } from "../windows";
import type { DesktopApp } from "../desktopApp";

export function registerBrowserIpc(desktopApp: DesktopApp): void {
  // The browser starts the project's commands and holds the User's sign-ins:
  // only the app's own page may ask for it.
  const handle = <T>(channel: string, answer: (browser: BrowserService, ...args: unknown[]) => T): void => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      assertAppPage(desktopApp, event, "The browser", "browser.refused-sender");
      return answer(desktopApp.browserService, ...args);
    });
  };

  handle("browser:state", (browser, conversationId) => browser.state(readConversationId(conversationId)));
  handle("browser:command", (browser, conversationId, command) => browser.command(readConversationId(conversationId), readBrowserCommand(command)));
  handle("browser:slot", (browser, slot) => browser.setSlot(readSlot(slot)));
  handle("browser:shows", (browser) => browser.panelsToShow());
  handle("browser:shown", (browser, conversationId) => browser.panelShown(readConversationId(conversationId)));
  handle("browser:machines", (browser) => browser.machinesWithBrowser());
  handle("browser:on-page", (browser, tabId, ask, paths) => browser.onMachinePage(String(tabId), readMachinePageAsk(ask), readPaths(paths)));
  handle("browser:still", (browser, conversationId) => browser.still(readConversationId(conversationId)));
  handle("browser:picture", (browser, conversationId, url) => browser.picture(readConversationId(conversationId), String(url)));
  handle("browser:servers", (browser, conversationId, machineId) => browser.listServers(readConversationId(conversationId), readMachineId(machineId)));
  handle("browser:server-command", (browser, conversationId, command, machineId) =>
    browser.serverCommand(readConversationId(conversationId), readServerCommand(command), readMachineId(machineId)));
  handle("browser:preferences", (browser) => browser.preferences());
  handle("browser:update-preferences", (browser, update) => browser.updatePreferences(readPreferencesUpdate(update)));
  handle("browser:clear-data", (browser, machineId) => browser.clearData(readMachineId(machineId)));
}
