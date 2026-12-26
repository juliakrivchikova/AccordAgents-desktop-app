import path from "node:path";
import { app } from "electron";
import { BrowserService } from "../services/browser/browserService";
import { chatFolders } from "../browserWiring";
import { openExternalUrl } from "./windows";
import { sendToMainWindow } from "./windowState";
import type { MachineBrowserSettings } from "../../shared/machineBrowser";
import type { MachineLinkService } from "../services/machineLink";
import type { DesktopApp } from "./desktopApp";

/** The browser of the chats' right panel (src/shared/browser.ts). */
export function createBrowser(desktopApp: DesktopApp): void {
  const userData = app.getPath("userData");
  const log = (event: string, payload: Record<string, unknown>): void => { void desktopApp.debugLogService.write(event, payload); };
  desktopApp.browserService = new BrowserService({
    dataDir: path.join(userData, "browser"),
    window: () => desktopApp.mainWindow && !desktopApp.mainWindow.isDestroyed() ? desktopApp.mainWindow : undefined,
    emit: (event) => { sendToMainWindow(desktopApp, "browser:event", event); },
    ...chatFolders(desktopApp.storageService, userData),
    openOutside: (url) => { void openExternalUrl(url).catch(() => undefined); },
    machines: () => desktopApp.machineLinkService?.browserMachines(),
    askMachine: async (machineId, requestId, ask) => {
      if (!desktopApp.machineLinkService) throw new Error("This computer is not linked to the server.");
      await desktopApp.machineLinkService.askBrowser(machineId, requestId, ask);
    },
    preferencesChanged: () => { void desktopApp.machineLinkService?.syncSettings().catch((error: Error) => log("machine-link.settings.sync-error", { message: error.message })); },
    log
  });
}

/** The machines' browsers are part of it from here on. */
export function linkMachineBrowsers(desktopApp: DesktopApp, link: MachineLinkService): void {
  link.onStatus(() => desktopApp.browserService.machinesChanged());
  link.onBrowserNews((machineId, news) => desktopApp.browserService.fromMachine(machineId, news));
}

/** How a machine's browser is used: as the one here, and as if it were here. */
export function machineBrowserSettings(desktopApp: DesktopApp): MachineBrowserSettings {
  const { membersMayUse, keepCookies, allowedSites } = desktopApp.browserService.preferences();
  return {
    membersMayUse, keepCookies, allowedSites, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    languages: app.getPreferredSystemLanguages().filter((language) => /^[A-Za-z0-9-]{2,24}$/.test(language)).slice(0, 10)
  };
}
