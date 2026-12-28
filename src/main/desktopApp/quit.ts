import { app, BrowserWindow } from "electron";
import { relaunchOptions, type SecondLaunch } from "../secondLaunch";
import { discardCrashReportData } from "../services/crashReportPreferences";
import { showMainWindow } from "./appEvents";
import { flushRendererFileEdits } from "./coreServices";
import type { DesktopApp } from "./desktopApp";

/** How long a quit may clean up before the app goes anyway. */
const QUIT_CLEANUP_MS = 5_000;

/** How long a quit lets the members it stops end their turns by themselves
 *  (a reply that was just written is kept whole), and then how long it waits
 *  for those ends to reach the User's server; together well inside
 *  QUIT_CLEANUP_MS. What is left goes at the next start. */
const QUIT_TURNS_END_MS = 1_000;

const QUIT_SERVER_SEND_MS = 1_500;

/** How long a quit waits for the first turns it ended to be told
 *  (first_turn_outcome) by the crash and usage reports, alongside the wait
 *  for the User's server: at most that long, and only when it ended one. */
const QUIT_USAGE_SEND_MS = 1_500;

/** How long after its last quit call a quit that ran its steps may take to
 *  reach will-quit before it counts as cancelled. */
const QUIT_CANCEL_DETECT_MS = 5_000;

const CLOSING_DRAFTS_MIN_MS = 500;

/** Ends members' turns and closes everything before the app goes. */
export function listenToQuit(desktopApp: DesktopApp): void {
  app.on("before-quit", (event) => {
    desktopApp.debugLogService.writeNow("app-quit.before-quit", {
      forUpdate: desktopApp.quittingForUpdate,
      cleanupStarted: desktopApp.quitCleanupStarted,
      cleanupFinished: desktopApp.quitCleanupFinished,
      heldForConfirmation: desktopApp.quitConfirmation.holding(),
      windows: BrowserWindow.getAllWindows().length
    });
    if (desktopApp.quittingForUpdate) {
      return;
    }
    // The User is being asked whether to stop the terminal's commands; the
    // quit goes on (or not) from her answer.
    if (desktopApp.quitConfirmation.holding()) {
      event.preventDefault();
      return;
    }
    if (desktopApp.quitCleanupFinished) {
      return;
    }
    event.preventDefault();
    if (desktopApp.quitCleanupStarted) {
      return;
    }
    desktopApp.quitCleanupStarted = true;
    desktopApp.scriptMoves.stop();
    const cleanupStartedAt = Date.now();
    let cleanupDone = false;
    const cleanup = Promise.allSettled([
      // The file panel saves first; its unsaved text is also in userData if it cannot.
      flushRendererFileEdits(desktopApp),
      stopMembersThenServerLink(desktopApp),
      desktopApp.scriptService.stop().then(() => desktopApp.appMcpService.stop())
    ]).then(() => { cleanupDone = true; });
    desktopApp.quitCleanupRun = cleanup;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, QUIT_CLEANUP_MS));
    void Promise.race([cleanup, timeout]).finally(() => {
      desktopApp.debugLogService.writeNow("app-quit.cleanup-finished", { ms: Date.now() - cleanupStartedAt, timedOut: !cleanupDone });
      desktopApp.quitCleanupFinished = true;
      // Quit again only after Electron's own quit call has returned. A quit
      // from the Quit menu (Cmd+Q), the Dock or a signal starts in native code,
      // so this promise can settle while that call is still emitting
      // before-quit: a nested app.quit() then runs inside it, and the outer call
      // overwrites the quitting state with "cancelled" on return. The windows
      // close and the app keeps running with none (2026-10-20, the User's
      // Cmd+Q at 08:45). The immediate runs at the loop's next wakeup, which
      // the quit's own file and network work brings at once (0 ms measured).
      setImmediate(() => {
        app.quit();
        // Nothing says a quit was cancelled; one that has not reached
        // will-quit by then was.
        if (desktopApp.quitCancelTimer) clearTimeout(desktopApp.quitCancelTimer);
        desktopApp.quitCancelTimer = setTimeout(() => {
          // Only with a window still open: one whose windows are gone is still
          // quitting, however slowly, and must not start anything again.
          const open = BrowserWindow.getAllWindows().some((window) => !window.isDestroyed());
          if (open) {
            quitWasCancelled(desktopApp, "no will-quit");
            return;
          }
          desktopApp.debugLogService.writeNow("app-quit.slow", { afterMs: QUIT_CANCEL_DETECT_MS });
          desktopApp.quitStuck = true;
          if (desktopApp.launchDuringQuit) endStuckQuit(desktopApp);
        }, QUIT_CANCEL_DETECT_MS);
        desktopApp.quitCancelTimer.unref?.();
      });
    });
  });

  app.on("will-quit", (event) => {
    desktopApp.debugLogService.writeNow("app-quit.will-quit", { forUpdate: desktopApp.quittingForUpdate });
    if (desktopApp.quitCancelTimer) clearTimeout(desktopApp.quitCancelTimer);
    desktopApp.quitCancelTimer = undefined;
    if (waitForClosingDrafts(desktopApp, event)) return;
    // Once more, for what started while the restart was held up.
    if (desktopApp.quittingForUpdate) endMembersForUpdate(desktopApp);
    stopWhatEndsWithTheApp(desktopApp);
  });

  app.on("quit", (_event, exitCode) => {
    // The app was opened again while it quit: that launch left to this copy,
    // so the app opens once this one has ended.
    const launch = desktopApp.launchDuringQuit;
    desktopApp.debugLogService.writeNow("app-quit.quit", { exitCode, forUpdate: desktopApp.quittingForUpdate, opensAgain: launch !== undefined });
    if (!launch) return;
    // It starts with this copy's environment: a development copy's page
    // server is not for it, and ends with that copy.
    delete process.env.VITE_DEV_SERVER_URL;
    app.relaunch(relaunchOptions(launch));
  });
}

/** The app was opened again while it quits (macOS): it opens once this copy
 *  has ended. A quit that closed every window and then stopped is ended here:
 *  nothing else would bring the User a window. */
export function openAfterQuit(desktopApp: DesktopApp, launch: SecondLaunch): void {
  desktopApp.launchDuringQuit = launch;
  // Once that launch has its answer: without one it opens the app as well.
  if (desktopApp.quitStuck) setImmediate(() => endStuckQuit(desktopApp));
}

function endStuckQuit(desktopApp: DesktopApp): void {
  stopWhatEndsWithTheApp(desktopApp);
  app.exit(0);
}

let closingDraftsAwaited = false;

/** The composer drafts a closing window sent last (a change the app made
 *  after its save: a sent draft cleared, a picture read late) are written
 *  before the app goes: until the deadline of that save, not past it (the
 *  quit waits for drafts that long in all), or CLOSING_DRAFTS_MIN_MS when no
 *  save set one. Then the quit goes on. Not for an update's restart, whose
 *  installer waits for this quit: it saved before its windows closed
 *  (startup.ts). */
function waitForClosingDrafts(desktopApp: DesktopApp, event: Electron.Event): boolean {
  if (closingDraftsAwaited || desktopApp.quittingForUpdate || !desktopApp.composerDraftStore?.busy()) return false;
  const deadline = desktopApp.composerDraftsDeadline;
  const wait = deadline === undefined ? CLOSING_DRAFTS_MIN_MS : deadline - Date.now();
  if (wait <= 0) return false;
  closingDraftsAwaited = true;
  event.preventDefault();
  let timer: ReturnType<typeof setTimeout> | undefined;
  void Promise.race([desktopApp.composerDraftStore.idle(), new Promise<void>((resolve) => { timer = setTimeout(resolve, wait); })]).finally(() => {
    clearTimeout(timer);
    desktopApp.debugLogService.writeNow("app-quit.drafts-written", { waitedUpToMs: wait });
    app.quit();
  });

  return true;
}

let endedWithTheApp = false;

/** What ends with the app on any kind of quit: in will-quit (not in
 *  before-quit, which an update's restart skips), and before an app that
 *  must go ends without its quit (exitWithDataGone). */
function stopWhatEndsWithTheApp(desktopApp: DesktopApp): void {
  if (endedWithTheApp) return;
  endedWithTheApp = true;
  const stops: Array<() => unknown> = [
    // Every shell in the terminal panel gets its hangup.
    () => desktopApp.terminalService.shutdown(),
    // The dev servers the browser started end with it, and its tabs are written down.
    () => desktopApp.browserService.quit(),
    // The speech model leaves memory with the app (its engine would also
    // stop on its own once the app is gone).
    () => desktopApp.speechToTextService.shutdown(),
    () => desktopApp.localCliSignInService.shutdown(),
    // Its live link to the server and its timers end with the app.
    () => desktopApp.planUsageLink.stop(),
    () => desktopApp.machineStartsWatch?.stop(),
    () => desktopApp.cliMemorySync?.stop()
  ];
  // One that fails leaves the others to stop.
  for (const stop of stops) {
    try {
      void Promise.resolve(stop()).catch(() => undefined);
    } catch {
      // The next one still stops.
    }
  }
}

/**
 * The app's data was deleted and its quit did not end it (vanishedDatabase.ts):
 * it ends at once, without the rest of the quit's steps. What ends with the
 * app ends first (app.exit skips will-quit). The error reporter clears the
 * session file it keeps writing (every minute, into the deleted folder too)
 * only in a quit's last step: left, the next launch would send it as a
 * session that ended abnormally, so it goes too.
 */
export function exitWithDataGone(desktopApp: DesktopApp, reason: string): void {
  desktopApp.debugLogService?.writeNow("storage.database-vanished.exit", { reason, quitStarted: desktopApp.quitCleanupStarted ?? false });
  stopWhatEndsWithTheApp(desktopApp);
  // Only with the profile gone: a profile still there keeps what earlier
  // launches queued.
  if (desktopApp.dataVanished === "profile") {
    try {
      discardCrashReportData(app.getPath("userData"));
    } catch {
      // The app ends either way.
    }
  }
  app.exit(0);
}

/**
 * Quitting stops the members as a machine does (src/machine/main.ts): their
 * turns end, how they ended goes to the User's server while the link still
 * stands, and only then does the link close. The phone sees them end at
 * once; before, the link closed alongside and a turn's end waited for the
 * app's next start (2026-11-22). No turn the server asks starts meanwhile.
 * Closing the members' processes runs alongside: it can take seconds.
 */
async function stopMembersThenServerLink(desktopApp: DesktopApp): Promise<void> {
  desktopApp.chatService.beginQuit();
  const membersClosed = desktopApp.cliAgentRunner.shutdownWarmAgents();
  try {
    const ended = await desktopApp.chatService.waitForRunsToEnd(QUIT_TURNS_END_MS);
    // The rest end now, as the next start would have closed them.
    let interrupted = 0;
    let endError: string | undefined;
    if (!ended) {
      interrupted = await desktopApp.chatService.endTurnsForQuit().catch((error: unknown) => {
        endError = error instanceof Error ? error.message : String(error);
        return 0;
      });
    }
    const [queued, usage] = await Promise.all([
      desktopApp.serverChatLink.waitUntilSent(QUIT_SERVER_SEND_MS),
      // The first turns the quit ended are told now, not at the next start.
      desktopApp.usageMilestones?.deliverQuitSignals(QUIT_USAGE_SEND_MS).catch(() => undefined)
    ]);
    desktopApp.debugLogService.writeNow("app-quit.server-sent", {
      turnsEnded: ended, interrupted, queued: queued ?? null, ...(endError ? { endError } : {}), ...(usage && usage.sent > 0 ? { usage } : {})
    });
  } finally {
    desktopApp.desktopTasks?.stop();
    desktopApp.taskSync?.stop();
    await desktopApp.serverChatLink.stop();
  }
  await membersClosed;
}

/**
 * A quit that ran its steps and then did not happen (a window kept its page
 * from unloading, or the native quit was cancelled): the app goes on as it
 * was. What the steps stopped starts again, and turns run again: left
 * quitting, it took no turn the server asked and resumed no requester, with
 * its link to the server closed (2026-11-22 review).
 */
export function quitWasCancelled(desktopApp: DesktopApp, reason: string): void {
  if (desktopApp.quitCancelTimer) clearTimeout(desktopApp.quitCancelTimer);
  desktopApp.quitCancelTimer = undefined;
  // Only a quit that ran its steps and closes the windows can be cancelled.
  if (!desktopApp.quitCleanupStarted || !desktopApp.quitCleanupFinished) return;
  desktopApp.debugLogService.writeNow("app-quit.cancelled", { reason, dataVanished: desktopApp.dataVanished ?? false });
  // With the app's data gone nothing it would start again has anything to
  // work with: the app ends (vanishedDatabase.ts).
  if (desktopApp.dataVanished) {
    exitWithDataGone(desktopApp, reason);
    return;
  }
  desktopApp.quitCleanupStarted = false;
  desktopApp.quitCleanupFinished = false;
  // The window's close ran before its page kept itself open, and let go of
  // it as the main window: it is that again, so it gets the chat's updates.
  if ((!desktopApp.mainWindow || desktopApp.mainWindow.isDestroyed()) && desktopApp.mainWindowLetGoByQuit && !desktopApp.mainWindowLetGoByQuit.isDestroyed()) {
    desktopApp.mainWindow = desktopApp.mainWindowLetGoByQuit;
  }
  desktopApp.mainWindowLetGoByQuit = undefined;
  // The app was opened again meanwhile, and goes on: its window is shown.
  if (desktopApp.launchDuringQuit) {
    desktopApp.launchDuringQuit = undefined;
    showMainWindow(desktopApp, { stealFocus: true });
  }
  // Its composers take typing again.
  desktopApp.fileEditFlusher.cancel();
  // The next quit asks about the terminal's commands again.
  desktopApp.quitConfirmation.revoke();
  // Once the quit's own steps have really ended (they may outlast its time
  // limit): started earlier, their stops would close what starts here.
  const cleaned = desktopApp.quitCleanupRun ?? Promise.resolve();
  desktopApp.quitCleanupRun = undefined;
  void cleaned.then(async () => {
    // A quit begun again meanwhile owns what runs now.
    if (desktopApp.quitCleanupStarted) return;
    desktopApp.chatService.endQuit();
    const failed = (part: string) => (error: unknown) => {
      void desktopApp.debugLogService.write("app-quit.cancelled.restart-error", { part, message: error instanceof Error ? error.message : String(error) });
    };
    // As the app starts: its local API before the scripts that call it.
    await desktopApp.appMcpService.start().catch(failed("app tools"));
    if (desktopApp.quitCleanupStarted) return;
    void desktopApp.scriptService.start().then(() => desktopApp.scriptMoves.start()).catch(failed("scripts"));
    await desktopApp.serverChatLink.start().catch(failed("server link"));
    if (!desktopApp.quitCleanupStarted) membersGoOnAfterEnd(desktopApp);
  });
}

/** A restart for an update ends the members' turns, as a quit does. The
 *  updater cannot await the quit's own steps: the CLIs' process trees are
 *  killed synchronously, so detached background work cannot outlive the app
 *  and keep mutating the repository during installation. */
export function endMembersForUpdate(desktopApp: DesktopApp): void {
  desktopApp.chatService.beginQuit();
  desktopApp.cliAgentRunner.terminateWarmAgentsImmediately("update installation");
}

/** A restart for an update that did not happen, or not yet: turns start and
 *  the members it cut go on. Should the app end after all, its next start
 *  finds what they were at, as after a crash. */
export function chatRunsAfterEnd(desktopApp: DesktopApp): void {
  desktopApp.chatService.endQuit(true);
  membersGoOnAfterEnd(desktopApp);
}

/** The app goes on after an end that cut its members' work and did not
 *  happen: they go on as after a restart (CutMembers). */
function membersGoOnAfterEnd(desktopApp: DesktopApp): void {
  void desktopApp.chatService.cutMembers.appRuns().then(() => {
    const window = desktopApp.mainWindow;
    if (window && !window.isDestroyed()) window.webContents.send("chat:cut-members-changed");
  });
}
