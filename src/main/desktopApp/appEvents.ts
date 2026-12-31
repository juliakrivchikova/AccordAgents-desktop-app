import { app, autoUpdater, dialog } from "electron";
import { t } from "../../shared/i18n";
import type { SecondLaunch } from "../secondLaunch";
import { currentUpdateWindows } from "../services/appUpdater";
import { bringWindowForward, showWindow } from "../services/backgroundTestCopy";
import { chatRunsAfterEnd, endMembersForUpdate, openAfterQuit } from "./quit";
import { createWindow, openAppWindow } from "./windows";
import type { DesktopApp } from "./desktopApp";

export function listenToAppEvents(desktopApp: DesktopApp): void {
  app.on("window-all-closed", () => {
    desktopApp.debugLogService.writeNow("app-window.all-closed", { forUpdate: desktopApp.quittingForUpdate, quitting: desktopApp.quitCleanupStarted });
    // The loader closed by hand while the server updates: the app's window
    // still comes. With its icon in the notification area the app goes on
    // running, as it does in the Dock on macOS.
    if (process.platform !== "darwin" && !desktopApp.serverUpdateLoaderOpen && !desktopApp.backgroundTray) {
      app.quit();
    }
  });

  app.on("second-instance", (_event, _argv, _directory, launch) => {
    const mac = process.platform === "darwin";
    desktopApp.debugLogService.writeNow("app-second-launch", { quitting: desktopApp.quitCleanupStarted, forUpdate: desktopApp.quittingForUpdate });
    if (mac && desktopApp.quitCleanupStarted) {
      openAfterQuit(desktopApp, launch as SecondLaunch);
      return;
    }
    // The installer opens the app; a window made now could hold it up.
    if (mac && desktopApp.quittingForUpdate && !desktopApp.updateRestartStalled) return;
    showMainWindow(desktopApp, { stealFocus: mac });
  });

  autoUpdater.on("before-quit-for-update", () => {
    if (!desktopApp.updateRestartRequested) {
      // Electron asking again on its own after a restart that failed (every
      // time the windows all close): not a restart, and nothing is stopped.
      desktopApp.debugLogService.writeNow("app-update-before-quit-ignored", { windows: currentUpdateWindows() });
      return;
    }
    const again = desktopApp.quittingForUpdate;
    desktopApp.quittingForUpdate = true;
    desktopApp.debugLogService.writeNow("app-update-before-quit", { again, windows: currentUpdateWindows() });
    endMembersForUpdate(desktopApp);
  });

  /**
   * A restart for an update that did not happen. Electron closes every window
   * for it and then asks the native updater to install; when that finds nothing
   * to install ("No update available, can't quit and install") or cannot
   * relaunch, it reports an error and the app goes on running with no window
   * — on the User's desktop on 2026-10-29 it looked as if the app had updated,
   * and it was still beta.7. The window comes back and says what to do: the
   * downloaded update still installs when the app quits.
   */
  autoUpdater.on("error", (error: Error) => {
    if (!desktopApp.updateRestartRequested) return;
    desktopApp.updateRestartRequested = false;
    desktopApp.quittingForUpdate = false;
    chatRunsAfterEnd(desktopApp);
    // No quit happened: the next one asks about the terminal's commands again.
    desktopApp.quitConfirmation.revoke();
    desktopApp.debugLogService.writeNow("app-update-restart-failed", { message: error instanceof Error ? error.message : String(error) });
    setImmediate(() => {
      if (!desktopApp.mainWindow || desktopApp.mainWindow.isDestroyed()) createWindow(desktopApp);
      const window = desktopApp.mainWindow;
      if (!window) return;
      const say = (): void => {
        if (window.isDestroyed()) return;
        if (!window.isVisible()) showWindow(window);
        void dialog.showMessageBox(window, {
          type: "warning",
          buttons: [t("OK")],
          message: t("The update was not installed"),
          detail: t("Quit AccordAgents and open it again to finish installing it.")
        }).then(() => { void desktopApp.debugLogService.write("app-update-restart-failed-shown", {}); });
      };
      if (window.webContents.isLoading()) window.webContents.once("did-finish-load", say);
      else say();
    });
  });
}

/** A second launch (see launcher.ts) and the tray icon on Windows open the
 *  window; before the first one has opened, it is on its way anyway.
 *  stealFocus brings it over other apps on macOS, where the app that made the
 *  second launch is the active one. */
export function showMainWindow(desktopApp: DesktopApp, options: { stealFocus?: boolean } = {}): void {
  if (!desktopApp.appWindowOpened) return;
  // The app's own window, also one whose page crashed: that one is reloaded,
  // not joined by a second window.
  const window = openAppWindow(desktopApp);
  if (!window) {
    createWindow(desktopApp);
    if (options.stealFocus && desktopApp.mainWindow) bringWindowForward(desktopApp.mainWindow, options);
    return;
  }
  if (window.webContents.isCrashed()) window.webContents.reload();
  if (window.isMinimized()) window.restore();
  bringWindowForward(window, options);
}
