import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from "electron";
import { normalizeHexColor } from "../../../shared/appearance";
import { t } from "../../../shared/i18n";
import type { InspectLocalFileRequest, OpenLocalFileRequest, OpenLocalFolderRequest } from "../../../shared/types";
import { assertAppPage, openExternalUrl, openTerminal } from "../windows";
import { windowCrashWatch } from "../../services/windowCrashWatch";
import { WINDOW_STATE_CHANNEL } from "../../../shared/windowCrashDetails";
import type { DesktopApp } from "../desktopApp";
import { setWindowNeedsRoom } from "../windowSize";
import { appWindows } from "../windowState";

export function registerAppIpc(desktopApp: DesktopApp): void {
  ipcMain.handle("app:get-version", () => app.getVersion());
  ipcMain.handle("app:is-full-screen", (event) => BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false);
  ipcMain.on("app:window-needs-room", (event, needed: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) setWindowNeedsRoom(window, needed === true);
  });
  ipcMain.handle("app:open-external", (_event, url: unknown) => openExternalUrl(url));
  ipcMain.handle("app-update:state", () => desktopApp.appUpdates?.state() ?? { preparing: false });
  ipcMain.handle("app-update:restart", async (event) => {
    assertAppPage(desktopApp, event, "The update restart", "app-update.refused-sender");
    await desktopApp.appUpdates?.restart();
  });
  ipcMain.handle("app:open-terminal", () => openTerminal());
  ipcMain.handle("app:inspect-local-file", (_event, request: InspectLocalFileRequest) => desktopApp.localFileOpenerService.inspectLocalFile(request));
  ipcMain.handle("app:open-local-file", (_event, request: OpenLocalFileRequest) => desktopApp.localFileOpenerService.openLocalFile(request));
  ipcMain.handle("app:open-local-folder", (_event, request: OpenLocalFolderRequest) => desktopApp.localFileOpenerService.openLocalFolder(request));
  ipcMain.handle("app:list-file-open-targets", () => desktopApp.localFileOpenerService.listAvailableTargets());
  // What a crash report says about the window; kept only while reports are on.
  ipcMain.on(WINDOW_STATE_CHANNEL, (event, report: unknown) => windowCrashWatch.report(event.sender.id, report));
  ipcMain.on("app:window-appearance", (_event, raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const value = raw as Record<string, unknown>;
    if (value.mode === "system" || value.mode === "light" || value.mode === "dark") {
      nativeTheme.themeSource = value.mode;
    }
    const backgroundColor = normalizeHexColor(value.backgroundColor);
    if (!backgroundColor) return;
    desktopApp.windowBackgroundColor = backgroundColor;
    for (const window of appWindows(desktopApp)) window.setBackgroundColor(backgroundColor);
  });

  // Since Electron 43 a dialog without defaultPath opens in Downloads and the
  // system no longer remembers the last folder, so the picker reopens where
  // the previous choice was, or after a restart beside the last repository.
  let lastRepoParent: string | undefined;
  ipcMain.handle("dialog:select-repo", async () => {
    const defaultPath = lastRepoParent ?? await lastRepositoryParent(desktopApp);
    const options: Electron.OpenDialogOptions = {
      title: t("Select repository"),
      properties: ["openDirectory"],
      ...(defaultPath ? { defaultPath } : {})
    };
    const result = desktopApp.mainWindow ? await dialog.showOpenDialog(desktopApp.mainWindow, options) : await dialog.showOpenDialog(options);
    const selected = result.canceled ? undefined : result.filePaths[0];
    if (selected) lastRepoParent = path.dirname(selected);
    return selected;
  });
}

async function lastRepositoryParent(desktopApp: DesktopApp): Promise<string | undefined> {
  const lastRepoPath = await desktopApp.settingsService.getPublicSettings()
    .then((settings) => settings.lastRepoPath?.trim())
    .catch(() => undefined);
  return lastRepoPath ? path.dirname(lastRepoPath) : undefined;
}
