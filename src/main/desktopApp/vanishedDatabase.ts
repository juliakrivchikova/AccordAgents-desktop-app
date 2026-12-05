import { app, BrowserWindow, dialog } from "electron";
import { onDatabaseVanished } from "../services/databaseFileGuard";
import { stopCrashReporting } from "../services/crashReporting";
import type { DesktopApp } from "./desktopApp";

/** How long the quit may take before the app goes without it: nothing the
 *  quit's steps or a window could still hold it for is worth keeping. */
const QUIT_AT_MOST_MS = 15_000;

/**
 * The app's data deleted while it runs (an uninstaller, the profile folder
 * removed by hand) leaves nothing the app can work with: every read would
 * fail from then on, and its database is never made again empty
 * (databaseFileGuard.ts). The app quits, as the User decided (2026-12-05):
 * at once with no window open — the usual case, an uninstall with the app
 * left in the Dock — and after a short message when a window is open
 * (a minimized one is brought back for it). The reports of this launch stop
 * first: what fails meanwhile is not a fault of the app's (Sentry
 * ACCORDAGENTS-DESKTOP-M). The quit is not asked about again (the
 * terminal's question) and cannot be kept from happening: the app would go
 * on with nothing under it. The next launch starts fresh.
 */
export function quitWhenDataVanishes(desktopApp: DesktopApp): void {
  let quitting = false;
  onDatabaseVanished((error) => {
    if (quitting) return;
    quitting = true;
    desktopApp.debugLogService?.writeNow("storage.database-vanished", { how: error.how, file: error.dbPath });
    const reportsStopped = stopCrashReporting(app.getPath("userData")).catch(() => undefined);
    const window = openWindow(desktopApp);
    if (window?.isMinimized()) window.restore();
    const told = window
      ? dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Quit"],
        defaultId: 0,
        message: "AccordAgents' data was deleted",
        detail: "The folder with AccordAgents' chats and settings was removed while the app was running. AccordAgents will quit; it starts fresh the next time you open it."
      }).then(() => undefined, () => undefined)
      : Promise.resolve();
    void Promise.all([reportsStopped, told]).finally(() => {
      desktopApp.quitConfirmation?.allow();
      app.quit();
      setTimeout(() => app.exit(0), QUIT_AT_MOST_MS).unref();
    });
  });
}

/** The window the User has open (shown or minimized), if any. */
function openWindow(desktopApp: DesktopApp): BrowserWindow | undefined {
  const candidates = [desktopApp.mainWindow, ...BrowserWindow.getAllWindows()];
  return candidates.find((candidate): candidate is BrowserWindow =>
    Boolean(candidate) && !candidate!.isDestroyed() && (candidate!.isVisible() || candidate!.isMinimized()));
}
