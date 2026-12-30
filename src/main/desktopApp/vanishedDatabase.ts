import { stat } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog } from "electron";
import { t } from "../../shared/i18n";
import { noteDataFolder, onDatabaseVanished, stillVanished, type DatabaseVanishedError } from "../services/databaseFileGuard";
import { stopCrashReporting } from "../services/crashReporting";
import { backgroundTestCopy, showWindow } from "../services/backgroundTestCopy";
import type { DesktopApp } from "./desktopApp";
import { exitWithDataGone } from "./quit";

/** How long a missing file has to stay away before the app quits for it: a
 *  network home or an external drive away a moment (a reconnect after sleep)
 *  comes back as the same file, and the app goes on. */
const STILL_GONE_AFTER_MS = 10_000;
const LOOK_AGAIN_EVERY_MS = 1_000;

/** How long the app may still be there once it starts to quit (with no
 *  window, from then on): long enough to quit by its own steps (5 s, then
 *  5 s to notice a quit that did not happen, quit.ts). How long a message
 *  may wait for its answer. Nothing the quit or a window could still hold
 *  the app for is worth keeping. */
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
 * (a minimized one, or one of a hidden app, is brought back for it). Nothing
 * is reported meanwhile (crashReporting.ts), and the reports of this launch
 * stop: what fails is not a fault of the app's (Sentry
 * ACCORDAGENTS-DESKTOP-M). A missing file is looked at again for
 * STILL_GONE_AFTER_MS first; one back as the same file is used again. The
 * quit is not asked about again (the terminal's question), a quit that does
 * not happen ends the app (quit.ts), and the app is gone within a set time
 * whatever holds it, the message or another one waiting before it included.
 * The next launch starts fresh.
 */
export function quitWhenDataVanishes(desktopApp: DesktopApp): void {
  // The profile folder itself: the app's timers write files there too while
  // it waits to quit, and none may bring the folder back. A new profile's
  // folder is there once the app is ready (Chromium makes it).
  const userData = app.getPath("userData");
  noteDataFolder(userData);
  void app.whenReady().then(() => noteDataFolder(userData));
  onDatabaseVanished((error) => {
    if (desktopApp.dataVanished) return;
    desktopApp.debugLogService?.writeNow("storage.database-vanished", { how: error.how, file: error.dbPath });
    void goneForGood(error).then(async (gone) => {
      if (!gone) {
        desktopApp.debugLogService?.writeNow("storage.database-back", { file: error.dbPath });
        return;
      }
      if (desktopApp.dataVanished) return;
      desktopApp.dataVanished = "file";
      const profile = await profileGone();
      if (profile) desktopApp.dataVanished = "profile";
      desktopApp.debugLogService?.writeNow("storage.database-vanished.quit", { profileGone: profile });
      quitForGoneData(desktopApp, profile);
    });
  });
}

async function goneForGood(error: DatabaseVanishedError): Promise<boolean> {
  if (error.how === "replaced") return true;
  const until = Date.now() + STILL_GONE_AFTER_MS;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_EVERY_MS));
    if (!(await stillVanished(error.dbPath))) return false;
  }
  return true;
}

function quitForGoneData(desktopApp: DesktopApp, profile: boolean): void {
  // With the profile gone nothing of it is kept; one still there keeps what
  // earlier launches queued.
  const reportsStopped = stopCrashReporting(app.getPath("userData"), { discard: profile }).catch(() => undefined);
  const window = openWindow(desktopApp);
  let limit = endWithin(desktopApp, window ? MESSAGE_AT_MOST_MS : QUIT_AT_MOST_MS);
  const told = window ? tell(window, profile) : Promise.resolve();
  void Promise.all([reportsStopped, told]).finally(() => {
    // Answered: the quit's own steps get their full time from now.
    if (window) {
      clearTimeout(limit);
      limit = endWithin(desktopApp, QUIT_AT_MOST_MS);
    }
    desktopApp.quitConfirmation?.allow();
    app.quit();
  });
}

function endWithin(desktopApp: DesktopApp, ms: number): NodeJS.Timeout {
  const timer = setTimeout(() => exitWithDataGone(desktopApp, "time limit"), ms);
  timer.unref();
  return timer;
}

/** Whether the profile itself was deleted: its own database is missing while
 *  the folder it sits in is there (not a whole volume away). Not when only
 *  another store's file went (the local server's), nor when another file
 *  took the database's place. Unknown counts as not. */
async function profileGone(): Promise<boolean> {
  const userData = app.getPath("userData");
  const missing = (file: string): Promise<boolean> =>
    stat(file).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR");
  const answer = Promise.all([missing(path.join(userData, "accordagents.sqlite3")), missing(path.dirname(userData))])
    .then(([database, volume]) => database && !volume);
  const late = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), LOOK_AT_MOST_MS).unref(); });
  return Promise.race([answer, late]);
}

async function tell(window: BrowserWindow, profileWasDeleted: boolean): Promise<void> {
  try {
    // Closed meanwhile: the app quits with no message, as with no window.
    if (window.isDestroyed()) return;
    if (backgroundTestCopy()) {
      // A test copy shows it behind the User's windows and never takes the
      // focus (backgroundTestCopy.ts).
      showWindow(window);
    } else {
      if (process.platform === "darwin" && app.isHidden()) app.show();
      if (window.isMinimized()) window.restore();
      if (!window.isVisible()) window.show();
    }
    // Behind another app the message would go unseen: the Dock icon bounces
    // (the taskbar button flashes) as for any alert, without taking the focus.
    if (!window.isFocused() && !backgroundTestCopy()) {
      if (process.platform === "darwin") app.dock?.bounce("informational");
      else window.flashFrame(true);
    }
    const words = profileWasDeleted
      ? {
        message: t("AccordAgents' data was deleted"),
        detail: t("The folder with AccordAgents' chats and settings was removed while the app was running. AccordAgents will quit; it starts fresh the next time you open it.")
      }
      : {
        message: t("AccordAgents' data is no longer available"),
        detail: t("A file AccordAgents keeps its chats and settings in was removed, replaced or could not be reached while the app was running. AccordAgents will quit.")
      };
    await dialog.showMessageBox(window, { type: "warning", buttons: [t("Quit")], defaultId: 0, ...words });
  } catch {
    // The quit goes on without the message.
  }
}

/** The window the User has open, if any: the app's window (a closed one is
 *  destroyed, a hidden or minimized one is still open), or another one shown. */
function openWindow(desktopApp: DesktopApp): BrowserWindow | undefined {
  const main = desktopApp.mainWindow;
  if (main && !main.isDestroyed()) return main;
  return BrowserWindow.getAllWindows().find((candidate) =>
    !candidate.isDestroyed() && (candidate.isVisible() || candidate.isMinimized()));
}
