import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { BrowserService } from "../../services/browser/browserService";
import { readBrowserCommand, readConversationId, readPreferencesUpdate, readServerCommand, readSlot } from "../../services/browser/browserRequests";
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
  handle("browser:still", (browser, conversationId) => browser.still(readConversationId(conversationId)));
  handle("browser:picture", (browser, conversationId, url) => browser.picture(readConversationId(conversationId), String(url)));
  handle("browser:servers", (browser, conversationId) => browser.servers(readConversationId(conversationId)));
  handle("browser:server-command", (browser, conversationId, command) => browser.serverCommand(readConversationId(conversationId), readServerCommand(command)));
  handle("browser:preferences", (browser) => browser.preferences());
  handle("browser:update-preferences", (browser, update) => browser.updatePreferences(readPreferencesUpdate(update)));
  handle("browser:clear-data", (browser) => browser.clearData());
}
