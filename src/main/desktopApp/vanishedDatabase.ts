import { stat } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog } from "electron";
import { onDatabaseVanished } from "../services/databaseFileGuard";
import { stopCrashReporting } from "../services/crashReporting";
import type { DesktopApp } from "./desktopApp";
import { exitWithDataGone } from "./quit";

/** How long the app may still be there once it starts to quit (with no
 *  window, from the moment the data went): long enough to quit by its own
 *  steps (5 s, then 5 s to notice a quit that did not happen, quit.ts).
 *  How long a message may wait for its answer. Nothing the quit or a window
 *  could still hold the app for is worth keeping. */
const QUIT_AT_MOST_MS = 15_000;
const MESSAGE_AT_MOST_MS = 60_000;
const LOOK_AT_MOST_MS = 1_000;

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
 * (quit.ts), and the app is gone within a set time whatever holds it, the
 * message or another one waiting before it included. The next launch starts
 * fresh.
 */
export function quitWhenDataVanishes(desktopApp: DesktopApp): void {
  onDatabaseVanished((error) => {
    if (desktopApp.dataVanished) return;
    desktopApp.dataVanished = true;
    desktopApp.debugLogService?.writeNow("storage.database-vanished", { how: error.how, file: error.dbPath });
    const reportsStopped = stopCrashReporting(app.getPath("userData")).catch(() => undefined);
    const window = openWindow(desktopApp);
    let limit = endWithin(desktopApp, window ? MESSAGE_AT_MOST_MS : QUIT_AT_MOST_MS);
    const told = window ? profileGone().then((gone) => tell(window, gone)) : Promise.resolve();
    void Promise.all([reportsStopped, told]).finally(() => {
      // Answered: the quit's own steps get their full time from now.
      if (window) {
        clearTimeout(limit);
        limit = endWithin(desktopApp, QUIT_AT_MOST_MS);
      }
      desktopApp.quitConfirmation?.allow();
      app.quit();
    });
  });
}

function endWithin(desktopApp: DesktopApp, ms: number): NodeJS.Timeout {
  const timer = setTimeout(() => exitWithDataGone(desktopApp, "time limit"), ms);
  timer.unref();
  return timer;
}

/** Whether the profile's own database went (the folder with the chats and
 *  settings), not only another store's file (the local server's), or one
 *  put back from a copy. Unknown counts as not. */
async function profileGone(): Promise<boolean> {
  const mainDatabase = path.join(app.getPath("userData"), "accordagents.sqlite3");
  const looked = stat(mainDatabase).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR");
  const late = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), LOOK_AT_MOST_MS).unref(); });
  return Promise.race([looked, late]);
}

function tell(window: BrowserWindow, profileWasDeleted: boolean): Promise<void> {
  if (process.platform === "darwin" && app.isHidden()) app.show();
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  // Behind another app the message would go unseen: the Dock icon bounces
  // (the taskbar button flashes) as for any alert, without taking the focus.
  if (!window.isFocused()) {
    if (process.platform === "darwin") app.dock?.bounce("informational");
    else window.flashFrame(true);
  }
  const words = profileWasDeleted
    ? {
      message: "AccordAgents' data was deleted",
      detail: "The folder with AccordAgents' chats and settings was removed while the app was running. AccordAgents will quit; it starts fresh the next time you open it."
    }
    : {
      message: "Some of AccordAgents' data was removed or replaced",
      detail: "A file AccordAgents keeps its data in was removed or replaced by another program while the app was running. AccordAgents will quit; open it again to go on."
    };
  return dialog.showMessageBox(window, { type: "warning", buttons: ["Quit"], defaultId: 0, ...words })
    .then(() => undefined, () => undefined);
}

/** The window the User has open, if any: the app's window (a closed one is
 *  destroyed, a hidden or minimized one is still open), or another one shown. */
function openWindow(desktopApp: DesktopApp): BrowserWindow | undefined {
  const main = desktopApp.mainWindow;
  if (main && !main.isDestroyed()) return main;
  return BrowserWindow.getAllWindows().find((candidate) =>
    !candidate.isDestroyed() && (candidate.isVisible() || candidate.isMinimized()));
}
