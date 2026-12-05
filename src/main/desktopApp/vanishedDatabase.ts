import { app, BrowserWindow, dialog } from "electron";
import { onDatabaseVanished } from "../services/databaseFileGuard";
import { stopCrashReporting } from "../services/crashReporting";
import { discardCrashReportData } from "../services/crashReportPreferences";
import type { DesktopApp } from "./desktopApp";

/** How long after the data went the app may still be there: long enough to
 *  quit by its own steps, or to read the message when a window is open.
 *  Nothing the quit or a window could still hold it for is worth keeping. */
const QUIT_AT_MOST_MS = 15_000;
const QUIT_AFTER_MESSAGE_AT_MOST_MS = 60_000;

/**
 * The app's data deleted while it runs (an uninstaller, the profile folder
 * removed by hand) leaves nothing the app can work with: every read would
 * fail from then on, and its database is never made again empty
 * (databaseFileGuard.ts). The app quits, as the User decided (2026-12-05):
 * at once with no window open — the usual case, an uninstall with the app
 * left in the Dock — and after a short message when a window is open
 * (a minimized one, or one of a hidden app, is brought back for it). The
 * reports of this launch stop first: what fails meanwhile is not a fault of
 * the app's (Sentry ACCORDAGENTS-DESKTOP-M). The quit is not asked about
 * again (the terminal's question), a quit that does not happen ends the app
 * (quit.ts), and from the moment the data went the app is gone within a set
 * time whatever holds it, the message or another one waiting before it
 * included. The next launch starts fresh.
 */
export function quitWhenDataVanishes(desktopApp: DesktopApp): void {
  onDatabaseVanished((error) => {
    if (desktopApp.dataVanished) return;
    desktopApp.dataVanished = true;
    desktopApp.debugLogService?.writeNow("storage.database-vanished", { how: error.how, file: error.dbPath });
    const reportsStopped = stopCrashReporting(app.getPath("userData")).catch(() => undefined);
    const window = openWindow(desktopApp);
    setTimeout(() => exitWithDataGone(desktopApp, "time limit"), window ? QUIT_AFTER_MESSAGE_AT_MOST_MS : QUIT_AT_MOST_MS).unref();
    const told = window ? tell(window) : Promise.resolve();
    void Promise.all([reportsStopped, told]).finally(() => {
      desktopApp.quitConfirmation?.allow();
      app.quit();
    });
  });
}

/**
 * Ends the app at once, without the quit's steps. The error reporter clears
 * the session file it keeps writing (every minute, into the deleted folder
 * too) only in a quit's last step: left, the next launch would send it as a
 * session that ended abnormally, so it goes first.
 */
export function exitWithDataGone(desktopApp: DesktopApp, reason: string): void {
  desktopApp.debugLogService?.writeNow("storage.database-vanished.exit", { reason, quitStarted: desktopApp.quitCleanupStarted ?? false });
  try {
    discardCrashReportData(app.getPath("userData"));
  } catch {
    // The app ends either way.
  }
  app.exit(0);
}

function tell(window: BrowserWindow): Promise<void> {
  if (process.platform === "darwin" && app.isHidden()) app.show();
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  return dialog.showMessageBox(window, {
    type: "warning",
    buttons: ["Quit"],
    defaultId: 0,
    message: "AccordAgents' data was deleted",
    detail: "The folder with AccordAgents' chats and settings was removed while the app was running. AccordAgents will quit; it starts fresh the next time you open it."
  }).then(() => undefined, () => undefined);
}

/** The window the User has open, if any: the app's window (a closed one is
 *  destroyed, a hidden or minimized one is still open), or another one shown. */
function openWindow(desktopApp: DesktopApp): BrowserWindow | undefined {
  const main = desktopApp.mainWindow;
  if (main && !main.isDestroyed()) return main;
  return BrowserWindow.getAllWindows().find((candidate) =>
    !candidate.isDestroyed() && (candidate.isVisible() || candidate.isMinimized()));
}
