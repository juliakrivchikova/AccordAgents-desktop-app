import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, autoUpdater, BrowserWindow, dialog, net } from "electron";
import { t } from "../../shared/i18n";
import { userDataPath } from "../platform";
import {
  createLatestUpdateKeeper, isPrerelease, queryNewerRelease, updateCheckIntervalMs,
  type FeedFetch, type LatestUpdateKeeper, type LatestUpdateStatus
} from "./appUpdateLatest";
import { createTestNativeUpdater } from "./appUpdateTestFeed";
import { DebugLogService } from "./debugLogs";

export const STABLE_UPDATE_REPO = "juliakrivchikova/AccordAgents-Releases";
export const BETA_UPDATE_REPO = "juliakrivchikova/AccordAgents-Beta-Releases";

/** Windows ships only with stable releases, so a Windows app always follows
 *  the stable feed; Settings does not offer it beta updates. */
export function resolveUpdateRepo(betaUpdates: boolean, platform: NodeJS.Platform): string {
  return betaUpdates === true && platform !== "win32" ? BETA_UPDATE_REPO : STABLE_UPDATE_REPO;
}

export function supportsAutoUpdates(isPackaged: boolean, platform: NodeJS.Platform): boolean {
  return isPackaged && (platform === "darwin" || platform === "win32");
}

/** How often a pending update, or a machine waiting for idle, is re-checked
 *  when no event announces the change: a turn a phone started on a machine
 *  ends without one reaching this desktop. Asking a machine costs it a full
 *  greeting (provider detection, re-sent results), so this is minutes, not
 *  seconds; the events cover the common case. */
export const ACTIVITY_RECHECK_MS = 5 * 60_000;

/** How often a restart held only by a machine install looks at it. */
export const INSTALL_WATCH_MS = 5_000;

export interface UpdateRestartInfo {
  releaseName?: string;
  releaseNotes?: string;
  /** Where it was downloaded from; its address names its version. */
  updateURL?: string;
}

export interface UpdateRestartGateOptions {
  /** True while any participant is running anywhere: a local member's turn,
   *  a turn this desktop dispatched to a machine, or a turn a machine reports
   *  running. Asked afresh every time; a stale answer would restart the app
   *  underneath a member. */
  isBusy: () => Promise<boolean>;
  /** Called with a listener to re-check when work settles (a run ends, a
   *  machine reports in). Returns the unsubscribe. */
  onActivitySettled: (listener: () => void) => () => void;
  /** Called with a listener once the prompt had no window to show on; calls
   *  it when the User brings one up. Returns the unsubscribe. Only then:
   *  each busy check greets every machine, too dear for every focus. */
  onWindowAvailable?: (listener: () => void) => () => void;
  /** Whether a window to ask on is up now. Without one nothing is checked:
   *  the busy check greets every machine, and its answer could not be used. */
  canPrompt?: () => boolean;
  /** Shows the update prompt; resolves with what the User chose, or
   *  "unanswered" when it cannot be shown now (no window to show it in). */
  prompt: (info: UpdateRestartInfo) => Promise<"restart" | "later" | "unanswered">;
  /** Asked after the User chose Restart: false (she declined, e.g. to keep a
   *  terminal command running) counts as Later, and the update installs when
   *  the app next quits; undefined (the question went away unanswered, its
   *  window closed) keeps the update pending, to be asked again. */
  confirmRestart?: () => Promise<boolean | undefined>;
  /** Right before every restart for an update: makes what is downloaded the
   *  newest release, downloading a newer one first. Never rejects. */
  ensureLatest?: () => Promise<void>;
  /** The Update button found members working: asks whether to stop them now
   *  or restart once they finish. Without it the restart waits for them. */
  askMembersWorking?: () => Promise<MembersWorkingAnswer>;
  /** Whether members are working: the part of isBusy that "Restart now"
   *  may stop. Defaults to isBusy. */
  membersWorking?: () => Promise<boolean>;
  /** Work that "Restart now" never stops (a machine being installed or
   *  upgraded, which a quit would leave half done): the restart waits for
   *  it. */
  nonMemberWork?: () => boolean;
  /** Something the Update button shows changed. */
  onStateChanged?: () => void;
  quitAndInstall: () => void;
  log: (event: string, payload: Record<string, unknown>) => void;
  /** Safety net while an update waits: a machine turn started from the phone
   *  ends without an event this desktop subscribes to. */
  recheckIntervalMs?: number;
  installWatchMs?: number;
}

/** The answer to "Members are working. Restarting stops them." */
export type MembersWorkingAnswer = "restart-now" | "when-finished" | "unanswered";

/** What came of the Update button. */
export type UpdateRestartRequestOutcome =
  | "restarting"
  | "waiting-for-members"
  | "postponed"
  | "unanswered"
  | "in-progress"
  | "nothing-downloaded";

export interface UpdateRestartGate {
  /** The updater's update-downloaded hook. */
  onDownloaded: (info: UpdateRestartInfo) => void;
  /** The update waiting for a quiet moment to be asked about, if any. */
  pending: () => UpdateRestartInfo | undefined;
  /** The update downloaded and ready to install. Later keeps it (it installs
   *  on the next quit), so the Update button still offers it. */
  downloaded: () => UpdateRestartInfo | undefined;
  /** The Update button: restarts into the update, asking first when members
   *  are working. */
  requestRestart: () => Promise<UpdateRestartRequestOutcome>;
  /** A Beta updates switch waits to take effect: nothing is offered, asked
   *  or installed until it does (forget) or is undone (resume). */
  suspend: () => void;
  resume: () => void;
  /** The update channel changed: what is downloaded is no longer wanted. */
  forget: () => void;
  /** The download was deleted from disk (a check after a failed newer
   *  download): nothing is offered or installed until the next one lands. A
   *  "When they finish" still holds, for that one. */
  downloadGone: () => void;
  dispose: () => void;
}

type RestartSource = "prompt" | "button" | "when-finished";

/**
 * A downloaded update is applied only when nothing is running anywhere, or
 * when the User says to stop what is.
 *
 * Restarting the desktop kills the local members' CLI processes, and the new
 * desktop then upgrades every machine's runtime, which kills the members
 * there. So the prompt to restart is not shown while any member is working,
 * on this desktop or on a machine; it is shown as soon as they all settle.
 * "Later" keeps the library's meaning: no further prompt for this download,
 * the update installs on the next quit.
 *
 * The Update button asks instead of waiting: with members working, "Restart
 * now" stops them and "When they finish" restarts, unasked, once nothing runs
 * anywhere (the User, 2026-11-30). Every restart first makes sure of the
 * newest release (ensureLatest).
 */
export function createUpdateRestartGate(options: UpdateRestartGateOptions): UpdateRestartGate {
  let pending: UpdateRestartInfo | undefined;
  let downloaded: UpdateRestartInfo | undefined;
  /** A question or a restart is under way: nothing else starts one. */
  let busyFlow = false;
  let checking = false;
  /** "When they finish": restart, unasked, once nothing runs. */
  let restartWhenIdle = false;
  /** A Beta updates switch is waiting to take effect: the download may be
   *  the other channel's, so nothing is offered, asked or installed. */
  let suspended = false;
  let disposed = false;
  let deferredLogged = false;
  let unansweredLogged = false;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeWindow: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** While a restart waits only for a machine install, which ends without
   *  an event; checking it greets no machine, so it is looked at often. */
  let installWatch: ReturnType<typeof setInterval> | undefined;

  const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  /** Whether what a flow is about to do still applies. */
  const live = (): boolean => !suspended && !disposed && downloaded !== undefined;

  const stopWatching = (): void => {
    unsubscribe?.();
    unsubscribe = undefined;
    unsubscribeWindow?.();
    unsubscribeWindow = undefined;
    if (timer) clearInterval(timer);
    timer = undefined;
    if (installWatch) clearInterval(installWatch);
    installWatch = undefined;
  };

  const watch = (): void => {
    if (disposed) return;
    // A machine install ends without an event; looking at it greets no
    // machine, so a restart it holds is let through within seconds.
    if (!installWatch && nonMemberWorkNow()) {
      installWatch = setInterval(() => {
        if (nonMemberWorkNow()) return;
        if (installWatch) clearInterval(installWatch);
        installWatch = undefined;
        void attempt();
      }, options.installWatchMs ?? INSTALL_WATCH_MS);
      installWatch.unref?.();
    }
    if (unsubscribe) return;
    unsubscribe = options.onActivitySettled(() => { void attempt(); });
    timer = setInterval(() => { void attempt(); }, options.recheckIntervalMs ?? ACTIVITY_RECHECK_MS);
    timer.unref?.();
  };

  const waitForWindow = (info: UpdateRestartInfo): void => {
    if (!unansweredLogged) {
      unansweredLogged = true;
      options.log("app-update-prompt-waiting", { releaseName: info.releaseName ?? "" });
    }
    if (!unsubscribeWindow && options.onWindowAvailable) {
      unsubscribeWindow = options.onWindowAvailable(() => {
        unsubscribeWindow?.();
        unsubscribeWindow = undefined;
        void attempt();
      });
    }
    watch();
  };

  /** An answer that cannot be had counts as busy, never as idle. */
  const busyNow = async (): Promise<boolean> => {
    try {
      return await options.isBusy();
    } catch (error) {
      options.log("app-update-busy-check-error", { error: errorText(error) });
      return true;
    }
  };

  const membersNow = async (): Promise<boolean> => {
    if (!options.membersWorking) return busyNow();
    try {
      return await options.membersWorking();
    } catch (error) {
      options.log("app-update-busy-check-error", { error: errorText(error) });
      return true;
    }
  };

  const nonMemberWorkNow = (): boolean => {
    try {
      return options.nonMemberWork?.() ?? false;
    } catch {
      return true;
    }
  };

  const askMembers = async (): Promise<MembersWorkingAnswer> => {
    if (!options.askMembersWorking) return "when-finished";
    try {
      const answer = await options.askMembersWorking();
      options.log("app-update-members-answer", { answer });
      return answer;
    } catch (error) {
      options.log("app-update-members-question-error", { error: errorText(error) });
      return "unanswered";
    }
  };

  /** Restart, unasked, once nothing runs anywhere. */
  const waitForIdle = (reason: "asked" | "machine-install" | "busy"): UpdateRestartRequestOutcome => {
    if (!live()) return "nothing-downloaded";
    restartWhenIdle = true;
    options.log("app-update-restart-when-idle", { releaseName: downloaded?.releaseName ?? "", reason });
    watch();
    return "waiting-for-members";
  };

  /** Downloads a release newer than the download first, if there is one. */
  const ensureLatest = async (): Promise<void> => {
    if (!options.ensureLatest) return;
    try {
      await options.ensureLatest();
    } catch (error) {
      options.log("app-update-latest-error", { error: errorText(error) });
    }
  };

  /** From the User's Restart (or her "When they finish") to the restart.
   *  `latestEnsured`: the newest was made sure of just before she was asked
   *  about the members, so her "Restart now" stops the members she was told
   *  about, not ones that started during a long download. */
  const restart = async (source: RestartSource, stopMembers: boolean, latestEnsured = false): Promise<UpdateRestartRequestOutcome> => {
    if (!latestEnsured) await ensureLatest();
    if (!live()) return "nothing-downloaded";
    if (options.confirmRestart) {
      let confirmed: boolean | undefined = true;
      try {
        confirmed = await options.confirmRestart();
      } catch (error) {
        // A question that cannot be asked does not hold the User's Restart.
        options.log("app-update-confirm-error", { error: errorText(error) });
      }
      if (!live()) return "nothing-downloaded";
      if (confirmed === undefined) {
        if (source === "prompt" && pending) waitForWindow(pending);
        else if (source === "when-finished") watch();
        return "unanswered";
      }
      if (!confirmed) {
        options.log("app-update-postponed", { releaseName: downloaded?.releaseName ?? "", reason: "declined-at-restart" });
        pending = undefined;
        restartWhenIdle = false;
        return "postponed";
      }
    }
    // A member may have started while the questions were open or the newer
    // release downloaded. "Restart now" stops members, never a machine
    // being installed (a quit would leave it half done): that one is waited
    // for, and so is everything else by then.
    if (stopMembers) {
      if (nonMemberWorkNow()) return waitForIdle("machine-install");
    } else if (await busyNow()) {
      if (!live()) return "nothing-downloaded";
      if (source !== "button") {
        options.log("app-update-restart-deferred", { releaseName: downloaded?.releaseName ?? "" });
        deferredLogged = false;
        watch();
        return "waiting-for-members";
      }
      if (nonMemberWorkNow()) return waitForIdle("machine-install");
      if (!(await membersNow())) return waitForIdle("busy");
      const answer = await askMembers();
      if (!live()) return "nothing-downloaded";
      if (answer === "unanswered") return "unanswered";
      if (answer === "when-finished") return waitForIdle("asked");
      if (nonMemberWorkNow()) return waitForIdle("machine-install");
    }
    if (!live()) return "nothing-downloaded";
    options.log("app-update-restarting", { releaseName: downloaded?.releaseName ?? "", source });
    pending = undefined;
    restartWhenIdle = false;
    stopWatching();
    options.quitAndInstall();
    return "restarting";
  };

  const runFlow = async (flow: () => Promise<UpdateRestartRequestOutcome>): Promise<UpdateRestartRequestOutcome> => {
    const pendingAtStart = pending;
    busyFlow = true;
    options.onStateChanged?.();
    let outcome: UpdateRestartRequestOutcome = "unanswered";
    try {
      outcome = await flow();
      return outcome;
    } finally {
      busyFlow = false;
      // A newer release that downloaded while the flow ran, and was not
      // asked about, is asked about now, or at the next quiet moment.
      if (pending && live() && outcome !== "restarting") {
        watch();
        if (pending !== pendingAtStart) setImmediate(() => { void attempt(); });
      }
      options.onStateChanged?.();
    }
  };

  const attempt = async (): Promise<void> => {
    if (busyFlow || checking || !live()) return;
    const whenIdle = restartWhenIdle;
    if (!whenIdle && !pending) return;
    // "When they finish" asks nothing, so it needs no window.
    if (!whenIdle && options.canPrompt && !options.canPrompt()) {
      waitForWindow(pending!);
      return;
    }
    checking = true;
    let busy = true;
    try {
      busy = await busyNow();
    } finally {
      checking = false;
    }
    if (busyFlow || !live()) return;
    if (!restartWhenIdle && !pending) return;
    if (busy) {
      if (!deferredLogged) {
        deferredLogged = true;
        options.log("app-update-deferred", { releaseName: (pending ?? downloaded)?.releaseName ?? "" });
      }
      watch();
      return;
    }
    stopWatching();
    if (restartWhenIdle) {
      await runFlow(() => restart("when-finished", false));
      return;
    }
    const info = pending!;
    await runFlow(async () => {
      let choice: "restart" | "later" | "unanswered" = "unanswered";
      try {
        choice = await options.prompt(info);
      } catch (error) {
        options.log("app-update-prompt-error", { error: errorText(error) });
      }
      if (!live()) return "nothing-downloaded";
      if (choice === "unanswered") {
        // The dialog could not be shown (no window yet): the update is still
        // pending, and the next quiet moment (or the window coming back) asks
        // again.
        waitForWindow(info);
        return "unanswered";
      }
      if (choice === "later") {
        options.log("app-update-postponed", { releaseName: info.releaseName ?? "" });
        // A newer release that downloaded while she was asked was not what
        // she answered about.
        if (pending === info) pending = undefined;
        return "postponed";
      }
      return restart("prompt", false);
    });
  };

  return {
    onDownloaded: (info) => {
      pending = info;
      downloaded = info;
      deferredLogged = false;
      unansweredLogged = false;
      options.log("app-update-downloaded", { releaseName: info.releaseName ?? "" });
      options.onStateChanged?.();
      void attempt();
    },
    pending: () => (suspended ? undefined : pending),
    downloaded: () => (suspended ? undefined : downloaded),
    requestRestart: async () => {
      if (!live()) return "nothing-downloaded";
      if (busyFlow) return "in-progress";
      options.log("app-update-button", { releaseName: downloaded?.releaseName ?? "" });
      return runFlow(async () => {
        // A machine being installed is waited for before anything is asked:
        // "Restart now" could not stop it anyway.
        if (nonMemberWorkNow()) return waitForIdle("machine-install");
        // The newest first (the spinner), then the question, so that what
        // she answers about is what runs when the app quits.
        await ensureLatest();
        if (!live()) return "nothing-downloaded";
        if (nonMemberWorkNow()) return waitForIdle("machine-install");
        let stopMembers = false;
        if (await membersNow()) {
          if (!live()) return "nothing-downloaded";
          const answer = await askMembers();
          if (!live()) return "nothing-downloaded";
          if (answer === "unanswered") return "unanswered";
          if (answer === "when-finished") return waitForIdle("asked");
          stopMembers = true;
        }
        return restart("button", stopMembers, true);
      });
    },
    suspend: () => {
      if (suspended) return;
      suspended = true;
      stopWatching();
      options.log("app-update-suspended", {});
      options.onStateChanged?.();
    },
    resume: () => {
      if (!suspended) return;
      suspended = false;
      options.log("app-update-resumed", {});
      options.onStateChanged?.();
      if (pending || restartWhenIdle) watch();
      void attempt();
    },
    downloadGone: () => {
      pending = undefined;
      downloaded = undefined;
      stopWatching();
      options.onStateChanged?.();
    },
    forget: () => {
      suspended = false;
      pending = undefined;
      downloaded = undefined;
      restartWhenIdle = false;
      stopWatching();
      options.onStateChanged?.();
    },
    dispose: () => {
      disposed = true;
      stopWatching();
    }
  };
}

/** Where Electron's public update service answers for this build. */
export function updateFeedUrl(repo: string, version: string, platform: NodeJS.Platform, arch: string, windowsStore = false, host = UPDATE_SERVICE_HOST): string {
  return `${host}/${repo}/${platform}-${arch}${windowsStore ? "/msix" : ""}/${version}`;
}

export const UPDATE_SERVICE_HOST = "https://update.electronjs.org";

/** Below every release: the stable feed asked from it offers the newest
 *  stable release whatever it is, an older one included. */
export const BELOW_EVERY_RELEASE = "0.0.0";

/**
 * The feed the native updater asks: the chosen channel's, for the running
 * version. A beta app whose User turned Beta updates off asks the stable feed
 * from below every release, so the newest stable installs even when it is
 * older than the running beta (the User, 2026-11-30: turning beta off goes
 * back to stable). Only her own switch does that (returnToStable): a beta
 * installed by hand with the switch never touched, or settings that could not
 * be read, never move anyone back. Windows has no beta channel.
 */
export function updateFeedFor(options: { betaUpdates: boolean; returnToStable: boolean; runningVersion: string; platform: NodeJS.Platform }): { repo: string; feedVersion: string; downgradeAllowed: boolean } {
  const repo = resolveUpdateRepo(options.betaUpdates, options.platform);
  const onBeta = isPrerelease(options.runningVersion);
  const downgradeAllowed = repo === STABLE_UPDATE_REPO && options.returnToStable && onBeta && options.platform !== "win32";
  return { repo, feedVersion: downgradeAllowed ? BELOW_EVERY_RELEASE : options.runningVersion, downgradeAllowed };
}

/** The parts of Electron's native updater used here; a test run on an
 *  unpackaged build stands one in (appUpdateTestFeed.ts). */
export interface NativeUpdater {
  setFeedURL: (options: { url: string; headers?: Record<string, string>; serverType?: "default" | "json" }) => void;
  checkForUpdates: () => void;
  quitAndInstall: () => void;
}

let nativeUpdater: NativeUpdater = autoUpdater;

export interface AppUpdateController {
  keeper: LatestUpdateKeeper;
  /** Beta updates switched in Settings: the other feed, checked at once,
   *  with no restart (the User, 2026-11-30). */
  setBetaUpdates: (enabled: boolean) => Promise<void>;
}

export interface BootstrapAppUpdaterOptions {
  debugLogs: DebugLogService;
  betaUpdates: boolean;
  gate: UpdateRestartGate;
  onStatus: (status: LatestUpdateStatus) => void;
}

export function bootstrapAppUpdater(options: BootstrapAppUpdaterOptions): AppUpdateController | undefined {
  const { debugLogs, gate } = options;
  const testFeedHost = testUpdateFeedHost(app.isPackaged);
  if (!testFeedHost && !supportsAutoUpdates(app.isPackaged, process.platform)) {
    return undefined;
  }
  const host = testFeedHost ?? UPDATE_SERVICE_HOST;
  const log = (event: string, payload: Record<string, unknown>): void => { void debugLogs.write(event, payload); };
  const headers = { "User-Agent": `AccordAgents/${app.getVersion()} (${process.platform}: ${process.arch})` };
  const windowsStore = Boolean(process.windowsStore);
  // The channel the native updater is pointed at; a switch waits for the
  // running check, so this changes only together with that feed.
  let betaUpdates = options.betaUpdates;
  let returnToStable = readReturnToStable(app.getVersion(), (event, payload) => { void debugLogs.write(event, payload); });
  /** The last switch asked for, applied in order; unknown at first, since
   *  the start may have read the settings wrong (read failed). */
  let requestedBetaUpdates: boolean | undefined;
  const feed = (): ReturnType<typeof updateFeedFor> => updateFeedFor({ betaUpdates, returnToStable, runningVersion: app.getVersion(), platform: process.platform });
  /** The feed her latest switch asks for: ahead of feed() while the switch
   *  waits for the running check. */
  const wantedFeed = (): ReturnType<typeof updateFeedFor> => {
    if (requestedBetaUpdates === undefined) return feed();
    return updateFeedFor({
      betaUpdates: requestedBetaUpdates,
      returnToStable: !requestedBetaUpdates && isPrerelease(app.getVersion()),
      runningVersion: app.getVersion(),
      platform: process.platform
    });
  };
  const sameFeed = (a: ReturnType<typeof updateFeedFor>, b: ReturnType<typeof updateFeedFor>): boolean => a.repo === b.repo && a.feedVersion === b.feedVersion;
  /** The current feed's download that landed while a switch away from it
   *  waited: offered after all if the switch is undone. */
  let rejectedDuringSwitch: UpdateRestartInfo | undefined;
  const applyFeed = (): void => {
    const current = feed();
    nativeUpdater.setFeedURL({ url: updateFeedUrl(current.repo, current.feedVersion, process.platform, process.arch, windowsStore, host), headers, serverType: "default" });
    log("app-update-feed", {
      channel: current.repo === BETA_UPDATE_REPO ? "beta" : "stable",
      repo: current.repo,
      feedVersion: current.feedVersion,
      downgradeAllowed: current.downgradeAllowed,
      ...(testFeedHost ? { testFeed: testFeedHost } : {})
    });
  };

  try {
    if (testFeedHost) {
      nativeUpdater = createTestNativeUpdater({
        emit: (event, ...args) => autoUpdater.emit(event, ...args),
        log,
        quit: () => app.quit()
      });
    }
    void debugLogs.write("app-updater-bootstrap", {
      channel: feed().repo === BETA_UPDATE_REPO ? "beta" : "stable",
      repo: feed().repo
    });
    let keeper: LatestUpdateKeeper | undefined;
    // The library reports these only to the console, which a packaged app
    // does not keep; an update that never offers itself or never installs is
    // otherwise invisible. Registered before the first check.
    autoUpdater.on("checking-for-update", () => { void debugLogs.write("app-update-checking", {}); });
    autoUpdater.on("update-available", () => {
      void debugLogs.write("app-update-available", {});
      keeper?.available();
    });
    autoUpdater.on("update-not-available", () => {
      void debugLogs.write("app-update-not-available", {});
      keeper?.notAvailable();
    });
    // A failed install ("No update available, can't quit and install", a
    // relaunch error) arrives here, not as a throw, and can be the last thing
    // the process does: written before returning.
    autoUpdater.on("error", (error: Error & { code?: unknown; domain?: unknown }) => {
      const message = error instanceof Error ? error.message : String(error);
      debugLogs.writeNow("app-update-error", {
        message,
        ...(error && error.code !== undefined ? { code: error.code } : {}),
        ...(error && error.domain !== undefined ? { domain: error.domain } : {})
      });
      keeper?.failed(message);
    });
    autoUpdater.on("update-downloaded", (_event, releaseNotes, releaseName, _releaseDate, updateURL) => {
      // The old channel's download finishing while a switch waits for it:
      // that check is over, and what it brought is not offered. The new
      // feed's first check removes it from disk on macOS.
      const from = releaseRepo(updateURL);
      if (otherChannelRelease(updateURL, wantedFeed().repo, !sameFeed(feed(), wantedFeed()))) {
        log("app-update-downloaded-other-channel", { releaseName: releaseName ?? null, repo: from ?? null });
        rejectedDuringSwitch = { releaseName, releaseNotes, updateURL };
        keeper?.failed("other channel");
        return;
      }
      const release = { releaseName, releaseNotes, updateURL };
      rejectedDuringSwitch = undefined;
      keeper?.downloaded(release);
      gate.onDownloaded(release);
    });
    applyFeed();
    const fetchFeed: FeedFetch = testFeedHost ? (url, init) => fetch(url, init) : (url, init) => net.fetch(url, init);
    keeper = createLatestUpdateKeeper({
      check: () => nativeUpdater.checkForUpdates(),
      newerThan: (version) => queryNewerRelease({
        url: updateFeedUrl(feed().repo, version, process.platform, process.arch, windowsStore, host),
        version,
        headers,
        fetch: fetchFeed
      }),
      intervalMs: updateCheckIntervalMs(),
      log,
      onStatus: options.onStatus,
      onDownloadGone: () => { gate.downloadGone(); }
    });
    const started = keeper;
    return {
      keeper: started,
      setBetaUpdates: async (enabled) => {
        // Her switch, kept across a restart: off on a beta goes back to
        // stable even if the app quits before the stable one downloads.
        if (process.platform !== "win32") writeReturnToStable(!enabled && isPrerelease(app.getVersion()), log);
        if (enabled === requestedBetaUpdates) return;
        const wantedBefore = wantedFeed();
        requestedBetaUpdates = enabled;
        const wantedNow = wantedFeed();
        log("app-update-channel-changed", { betaUpdates: enabled, repo: wantedNow.repo, feedVersion: wantedNow.feedVersion });
        // Windows follows the stable feed either way.
        if (sameFeed(wantedBefore, wantedNow)) return;
        // The download may be the other feed's now: nothing is offered,
        // asked or installed while the switch waits for a running download
        // to end (its answer belongs to the old feed). The new feed's release
        // is offered once it is downloaded; on macOS that feed's first check
        // also removes the old download from disk, before it asks the
        // network, so it does not install on quit.
        gate.suspend();
        await started.startOver(() => {
          const before = feed();
          betaUpdates = requestedBetaUpdates ?? betaUpdates;
          returnToStable = !betaUpdates && isPrerelease(app.getVersion());
          if (sameFeed(before, feed())) {
            // Switched back before the switch took effect: all as it was.
            const late = rejectedDuringSwitch;
            rejectedDuringSwitch = undefined;
            gate.resume();
            if (late && releaseRepo(late.updateURL)?.toLowerCase() === feed().repo.toLowerCase()) {
              keeper?.downloaded(late);
              gate.onDownloaded(late);
            }
            return false;
          }
          rejectedDuringSwitch = undefined;
          applyFeed();
          gate.forget();
          return true;
        });
      }
    };
  } catch (error) {
    void debugLogs.write("app-updater-bootstrap-error", {
      error: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  }
}

/** A download not to offer: the other channel's release or, while a switch
 *  waits, any release not plainly the wanted channel's. A repository named
 *  otherwise (one renamed on GitHub) is not refused outside a switch: that
 *  would refuse every update. */
export function otherChannelRelease(updateURL: string | undefined, wantedRepo: string, switching: boolean): boolean {
  const from = releaseRepo(updateURL)?.toLowerCase();
  const wanted = wantedRepo.toLowerCase();
  const other = (wanted === BETA_UPDATE_REPO.toLowerCase() ? STABLE_UPDATE_REPO : BETA_UPDATE_REPO).toLowerCase();
  return from === other || (switching && from !== wanted);
}

/** The GitHub repository a release was downloaded from, when its address
 *  names one. */
export function releaseRepo(updateURL: string | undefined): string | undefined {
  return updateURL ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\//.exec(updateURL)?.[1] : undefined;
}

/** Kept next to settings.json while the User's switch has sent this beta
 *  back to stable; removed once a stable runs or she turns beta on. */
const RETURN_TO_STABLE_FILE = "update-return-to-stable";

function readReturnToStable(runningVersion: string, log: (event: string, payload: Record<string, unknown>) => void): boolean {
  const file = path.join(userDataPath(), RETURN_TO_STABLE_FILE);
  if (!isPrerelease(runningVersion)) {
    if (existsSync(file)) writeReturnToStable(false, log);
    return false;
  }
  return existsSync(file);
}

function writeReturnToStable(on: boolean, log: (event: string, payload: Record<string, unknown>) => void): void {
  const file = path.join(userDataPath(), RETURN_TO_STABLE_FILE);
  try {
    if (on) writeFileSync(file, `${new Date().toISOString()}\n`);
    else rmSync(file, { force: true });
  } catch (error) {
    log("app-update-return-to-stable-error", { on, error: error instanceof Error ? error.message : String(error) });
  }
}

/** The local feed an unpackaged test run asks instead of the update service
 *  (ACCORDAGENTS_TEST_UPDATE_FEED); never in a packaged app. */
export function testUpdateFeedHost(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (isPackaged) return undefined;
  const host = env.ACCORDAGENTS_TEST_UPDATE_FEED?.trim();
  return host && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(host) ? host : undefined;
}

/** The question when the Update button finds members working, as a sheet on
 *  the window like the update prompt (never without one: see below). */
export function showMembersWorkingQuestion(
  window: BrowserWindow | undefined,
  quitHeld: () => boolean = () => false
): Promise<MembersWorkingAnswer> {
  if (!updatePromptWindowShown(window)) return Promise.resolve("unanswered");
  let quitting = false;
  const onQuit = (): void => { if (!quitHeld()) quitting = true; };
  const onClose = (): void => { quitting = true; };
  app.on("before-quit", onQuit);
  window.once("close", onClose);
  return dialog.showMessageBox(window, {
    type: "question",
    buttons: [t("Restart now"), t("When they finish")],
    defaultId: 0,
    // Escape waits for them: never stops a member the User did not choose to.
    cancelId: 1,
    message: t("Members are working. Restarting stops them.")
  }).then(({ response }): MembersWorkingAnswer => (quitting ? "unanswered" : response === 0 ? "restart-now" : "when-finished"))
    .finally(() => {
      app.removeListener("before-quit", onQuit);
      if (!window.isDestroyed()) window.removeListener("close", onClose);
    });
}

/** The library's own prompt, so the User sees the same dialog as before —
 *  just not while a member is working — attached to the app's window.
 *
 *  Never without a window: on macOS a message box with no parent window runs
 *  modally inside the call, and the whole main process waits for the answer.
 *  On 2026-10-20 that stopped every member, the phone and the machines for 4
 *  and then 8 hours, until the User came back and pressed Restart. A sheet on
 *  the window waits without stopping anything; with no window open, the
 *  question waits for one. */
export function showUpdateRestartPrompt(
  info: UpdateRestartInfo,
  window: BrowserWindow | undefined,
  /** A quit held for the User's answer to another question (the terminal's
   *  running commands) is not a quit yet, and does not end this one. */
  quitHeld: () => boolean = () => false
): Promise<"restart" | "later" | "unanswered"> {
  // A hidden or minimized window waits too: newer Electron versions run the
  // box modally for a parent that is not shown, which is the freeze again.
  if (!updatePromptWindowShown(window)) return Promise.resolve("unanswered");
  // Quitting (Cmd+Q, the Dock, logging out) ends the sheet before the window
  // closes, and an ended sheet reports its cancel button, which is Restart
  // here: that is no answer, and the update still installs as the app quits.
  let quitting = false;
  const onQuit = (): void => { if (!quitHeld()) quitting = true; };
  // A window that closes ends this sheet whether or not a quit is held, so
  // its close always counts as no answer.
  const onClose = (): void => { quitting = true; };
  app.on("before-quit", onQuit);
  window.once("close", onClose);
  return dialog.showMessageBox(window, {
    type: "info",
    buttons: [t("Restart"), t("Later")],
    title: t("Application Update"),
    message: process.platform === "win32" ? (info.releaseNotes ?? info.releaseName ?? t("Update")) : (info.releaseName ?? t("Update")),
    detail: t("A new version has been downloaded. Restart the application to apply the updates.")
  }).then(({ response }) => (quitting ? "unanswered" : response === 0 ? "restart" : "later"))
    .finally(() => {
      app.removeListener("before-quit", onQuit);
      if (!window.isDestroyed()) window.removeListener("close", onClose);
    });
}

/** A window the question can be asked on: there, shown, not minimized. */
export function updatePromptWindowShown(window: Pick<BrowserWindow, "isDestroyed" | "isVisible" | "isMinimized"> | undefined): window is BrowserWindow {
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
}

export function quitAndInstallUpdate(): void {
  nativeUpdater.quitAndInstall();
}

/** A window as it stands when the app restarts for an update: Electron
 *  installs only once every window has closed, so a window that stays open
 *  holds the restart. */
export interface UpdateWindowState {
  id?: number;
  destroyed?: boolean;
  visible?: boolean;
  enabled?: boolean;
  childWindows?: number;
  focused?: boolean;
  minimized?: boolean;
  fullScreen?: boolean;
  closable?: boolean;
  rendererCrashed?: boolean;
  /** The page is gone while the window is still open. */
  contentsDestroyed?: boolean;
  loading?: boolean;
  /** The window could not be read (it went away while being read). */
  error?: string;
}

/** The parts of a window read here; a BrowserWindow is one. */
export interface UpdateWindowLike {
  id: number;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  isFullScreen(): boolean;
  isClosable(): boolean;
  isEnabled(): boolean;
  getChildWindows(): unknown[];
  webContents: { isDestroyed(): boolean; isCrashed(): boolean; isLoading(): boolean } | null;
}

/** Never throws: it is read inside the quit path, where an exception would
 *  stop the quit itself. */
export function describeUpdateWindows(windows: UpdateWindowLike[]): UpdateWindowState[] {
  return windows.map((window) => {
    let id: number | undefined;
    try {
      id = window.id;
      if (window.isDestroyed()) return { id, destroyed: true };
      const contents = window.webContents && !window.webContents.isDestroyed() ? window.webContents : undefined;
      return {
        id,
        destroyed: false,
        visible: window.isVisible(),
        enabled: window.isEnabled(),
        focused: window.isFocused(),
        minimized: window.isMinimized(),
        fullScreen: window.isFullScreen(),
        closable: window.isClosable(),
        childWindows: window.getChildWindows().length,
        ...(contents ? { rendererCrashed: contents.isCrashed(), loading: contents.isLoading() } : { contentsDestroyed: true })
      };
    } catch (error) {
      return { ...(id !== undefined ? { id } : {}), error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function currentUpdateWindows(): UpdateWindowState[] {
  try {
    return describeUpdateWindows(BrowserWindow.getAllWindows());
  } catch (error) {
    return [{ error: error instanceof Error ? error.message : String(error) }];
  }
}

/** Whether the app itself is hidden (Cmd+H): a hidden app's windows are
 *  closed all the same, but it is worth seeing next to a stall. */
export function appHiddenForUpdate(): boolean | undefined {
  try {
    return process.platform === "darwin" ? app.isHidden() : undefined;
  } catch {
    return undefined;
  }
}

/** When to record that the app still runs after it was asked to restart. */
export const UPDATE_RESTART_STALL_MS = [30_000, 5 * 60_000];

export interface UpdateRestartOptions {
  quitAndInstall: () => void;
  windows: () => UpdateWindowState[];
  appHidden?: () => boolean | undefined;
  log: (event: string, payload: Record<string, unknown>) => void;
  /** The app still runs a while after it was asked to restart: told once. */
  onStalled?: () => void;
  stallAfterMs?: number[];
}

/**
 * The restart for an update, recorded: what every window looked like when it
 * was asked for and when the call returned, and, if the app is still running
 * a while later, that it is and what holds it. Electron closes the windows
 * inside the call, so a window close logged between the first two records
 * means the close was asked; a window still open with none means it was not
 * even tried. The app quitting ends the process and with it these timers; a
 * stall record means it did not.
 */
export function createUpdateRestart(options: UpdateRestartOptions): () => void {
  let timers: Array<ReturnType<typeof setTimeout>> = [];
  return () => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    options.log("app-update-quit-and-install", { windows: options.windows(), appHidden: options.appHidden?.() });
    try {
      options.quitAndInstall();
    } catch (error) {
      options.log("app-update-quit-and-install-error", { message: error instanceof Error ? error.message : String(error) });
    }
    options.log("app-update-quit-and-install-returned", { windows: options.windows() });
    for (const [index, afterMs] of (options.stallAfterMs ?? UPDATE_RESTART_STALL_MS).entries()) {
      const timer = setTimeout(() => {
        options.log("app-update-restart-stalled", { afterMs, windows: options.windows(), appHidden: options.appHidden?.() });
        if (index === 0) options.onStalled?.();
      }, afterMs);
      timer.unref?.();
      timers.push(timer);
    }
  };
}
