import path from "node:path";
import { app } from "electron";
import { BrowserService } from "../services/browser/browserService";
import { chatFolderPath } from "../services/chat/store/chatFolder";
import { openExternalUrl } from "./windows";
import { sendToMainWindow } from "./windowState";
import type { DesktopApp } from "./desktopApp";

/** The browser of the chats' right panel (src/shared/browser.ts). */
export function createBrowser(desktopApp: DesktopApp): void {
  const userData = app.getPath("userData");
  desktopApp.browserService = new BrowserService({
    dataDir: path.join(userData, "browser"),
    window: () => desktopApp.mainWindow && !desktopApp.mainWindow.isDestroyed() ? desktopApp.mainWindow : undefined,
    emit: (event) => { sendToMainWindow(desktopApp, "browser:event", event); },
    projectRoot: async (conversationId) => {
      const chat = await desktopApp.storageService.conversationRepoPath(conversationId);
      return chat?.repoPath || chatFolderPath(userData, conversationId);
    },
    chatFolder: (conversationId) => chatFolderPath(userData, conversationId),
    openOutside: (url) => { void openExternalUrl(url).catch(() => undefined); },
    log: (event, payload) => { void desktopApp.debugLogService.write(event, payload); }
  });
}
