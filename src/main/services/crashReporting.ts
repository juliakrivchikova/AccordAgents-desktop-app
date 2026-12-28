import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import os from "node:os";
import { app, powerMonitor } from "electron";
import type * as SentryMain from "@sentry/electron/main";
import { CRASH_REPORT_EXCLUDED_INTEGRATIONS, scrubCrashReportBreadcrumb, scrubCrashReportEvent, scrubUsageLog } from "../../shared/crashReportPrivacy";
import { crashReportReleaseName, type UsageSignalAttributes } from "../../shared/usageSignals";
import { discardCrashReportData } from "./crashReportPreferences";
import { outgoingEnvelopeIntegration } from "./crashReportEnvelope";
import { closeReporting, closingSignal, mayLeaveAfterStop } from "./crashReportShutdown";
import { windowCrashWatch } from "./windowCrashWatch";
import { BackgroundFailureSeries, type BackgroundFailureArea } from "./backgroundFailures";
import { anyDatabaseVanished } from "./databaseFileGuard";
import { withSqliteOperationFacts } from "./sqliteSession";
import { WindowsSessionEnd } from "./windowsSessionEnd";
import {
  SDK_REPORTED_PROCESS_EXITS,
  isReportedWindowExit,
  isSdkWindowExitReport,
  windowExitLevel,
  windowExitMessage
} from "../../shared/windowCrashDetails";

// The project's ingest key. A DSN only allows sending events to this project,
// so it ships inside the app like every client-side Sentry key.
export const CRASH_REPORT_DSN = "https://e312c8c90f8caaf73fcdcc0485b4edb1@o4512180528611328.ingest.de.sentry.io/4512180670365776";

/** Tells the window's preload that reports are running for this launch; the
 *  sandboxed preload cannot import it, so it repeats the literal. */
export const CRASH_REPORTS_ACTIVE_ARG = "--accordagents-crash-reports=on";

/** A desktop left open for days still counts as active every day. */
const SESSION_ROLLOVER_MS = 24 * 60 * 60 * 1000;
/** How long a usage signal's send may take before it is left to the queue. */
const USAGE_SIGNAL_FLUSH_MS = 5000;

let active = false;
// Loaded only when reports are on, so a launch with them off pays nothing.
let Sentry: typeof SentryMain | undefined;
let rolloverTimer: ReturnType<typeof setInterval> | undefined;
let windowCrashListening = false;
let teamDevice = false;
/** A Mac or Linux computer shuts down, restarts or logs out: the system ends
 *  the windows. */
let systemEnding = false;
/** The same on Windows, which ends the helper processes too and does not go
 *  through before-quit: nothing is reported meanwhile. */
const windowsSessionEnd = new WindowsSessionEnd();

export function crashReportEnvironment(isPackaged: boolean, version: string): string {
  if (!isPackaged) return "development";
  return version.includes("-beta") ? "beta" : "production";
}

export interface CrashReportingStartResult {
  active: boolean;
  loadMs?: number;
  error?: string;
}

export interface CrashReportingOptions {
  /** One of the team's own installations (teamDevice.ts): its error reports
   *  are tagged and its sessions go to their own environment. */
  teamDevice: boolean;
  /** True while the app quits (or restarts for an update): a window the
   *  system ends then is part of quitting, not reported. */
  quitting?: () => boolean;
}

/**
 * Starts error and session reporting. Must run before the app is ready: the
 * SDK registers the privileged scheme the window reports through.
 */
export function startCrashReporting(installId: string, options: CrashReportingOptions): CrashReportingStartResult {
  if (active) {
    return { active: true };
  }
  const homeDir = os.homedir();
  const loadStarted = Date.now();
  try {
    const sdk: typeof SentryMain = require("@sentry/electron/main");
    Sentry = sdk;
    const loadMs = Date.now() - loadStarted;
    teamDevice = options.teamDevice;
    // A window that went away is reported by the app itself, with what the
    // window had said (windowCrashWatch.ts); the SDK's own report of it is
    // dropped in beforeSend.
    if (!windowCrashListening) {
      windowCrashListening = true;
      app.on("child-process-gone", (_event, details) => windowsSessionEnd.processExited(details.exitCode));
      // The processes the app starts itself (sqlite3, the CLIs) are not among
      // Electron's, and Windows may end them first: Node names each here.
      subscribe("child_process", (started) => {
        (started as { process: ChildProcess }).process.once("exit", (code) => windowsSessionEnd.processExited(code ?? 0));
      });
      app.on("before-quit", () => windowsSessionEnd.settle());
      app.on("render-process-gone", (_event, contents, details) => {
        windowsSessionEnd.processExited(details.exitCode);
        if (!active || !Sentry) return;
        const context = windowCrashWatch.recordCrash(contents, details);
        if (!isReportedWindowExit(details.reason)) return;
        if (details.reason === "killed" && (systemEnding || options.quitting?.())) return;
        try {
          Sentry.captureMessage(windowExitMessage(details.reason), {
            level: windowExitLevel(details.reason),
            contexts: { window_crash: { ...context } },
            tags: { window_screen: context.screen }
          });
        } catch {
          // Reporting must never break the main process.
        }
      });
      app.on("browser-window-created", (_event, window) => {
        window.on("query-session-end", () => windowsSessionEnd.announced());
        window.on("session-end", () => windowsSessionEnd.announced());
      });
      void app.whenReady().then(() => {
        powerMonitor.on("shutdown", () => { systemEnding = true; });
      }).catch(() => undefined);
    }
    sdk.init({
      dsn: CRASH_REPORT_DSN,
      // The window reports through the SDK's protocol. Its other way needs
      // the SDK's own preload file from node_modules, which the packaged
      // app, its main process bundled, does not have (scripts/main-bundle.cjs).
      ipcMode: sdk.IPCMode.Protocol,
      environment: crashReportEnvironment(app.isPackaged, app.getVersion()),
      // The system is part of the release so active installs can be counted
      // per system: Sentry groups sessions only by release and environment.
      release: crashReportReleaseName(app.getVersion(), process.platform),
      sendDefaultPii: false,
      includeLocalVariables: false,
      attachScreenshot: false,
      // A tag value is text: Sentry would store a boolean as "True".
      initialScope: { user: { id: installId }, tags: { team_device: options.teamDevice ? "true" : "false" } },
      // Without this the SDK adds sentry-trace and baggage headers (project
      // key, release, trace id) to every request the app makes: providers,
      // AWS, the relay. Nothing outside Sentry gets them.
      tracePropagationTargets: [],
      // The offline queue resends on its own timer, past the client; once
      // reports are off it neither sends nor keeps anything, but for the
      // signal that they were turned off (which is not kept either).
      transportOptions: {
        shouldSend: (envelope) => active || mayLeaveAfterStop(envelope),
        shouldStore: () => active
      },
      integrations: (defaults) => [
        // Every log on its way out is checked again, and a team device's
        // sessions move to their own environment; listening from the start,
        // so the launch's first session is covered too.
        outgoingEnvelopeIntegration({ teamDevice: options.teamDevice, onlySignal: closingSignal }),
        ...defaults.filter((integration) => !CRASH_REPORT_EXCLUDED_INTEGRATIONS.has(integration.name)
          && integration.name !== "MainProcessSession" && integration.name !== "ChildProcess"),
        // Sent when the app starts, not only when it quits, so a running
        // desktop is counted even if it is never closed.
        sdk.mainProcessSessionIntegration({ sendOnCreate: true }),
        // Without crash dumps, a crashed helper is reported by its exit
        // reason alone; a crashed window also by its sizes, exit code, screen
        // and hang time, in the app's own report.
        sdk.childProcessIntegration({ events: [...SDK_REPORTED_PROCESS_EXITS] })
      ],
      // While a database of the app's is gone (databaseFileGuard.ts), what
      // fails is not the app's fault: nothing is sent until it is back, or
      // until the app quits for it (vanishedDatabase.ts). Nor is what fails
      // while Windows ends the session (windowsSessionEnd.ts).
      // A failed database operation's report also says what its process had
      // done (numbers only; sqliteSession.ts).
      beforeSend: (event, hint) => {
        if (isSdkWindowExitReport(event) || anyDatabaseVanished()) return null;
        const report = scrubCrashReportEvent(withSqliteOperationFacts(event, hint.originalException), homeDir);
        return windowsSessionEnd.reportsNow(() => sdk.getClient()?.sendEvent(report)) ? report : null;
      },
      // Usage signals are logs, so they never show among the errors; no
      // other log leaves the computer.
      enableLogs: true,
      beforeSendLog: (log) => scrubUsageLog(log),
      beforeBreadcrumb: (breadcrumb) => scrubCrashReportBreadcrumb(breadcrumb, homeDir)
    });
    active = true;
    windowCrashWatch.start();
    rolloverTimer = setInterval(() => {
      if (!active || !Sentry) return;
      Sentry.endSession();
      Sentry.startSession();
      Sentry.captureSession();
    }, SESSION_ROLLOVER_MS);
    rolloverTimer.unref?.();
    return { active: true, loadMs };
  } catch (error) {
    // A client may already be installed when init throws part way.
    void Sentry?.close(0).catch(() => false);
    return { active: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function crashReportingActive(): boolean {
  return active;
}

/**
 * Sends one usage signal as an info log and sends it on at once (the SDK
 * otherwise holds logs for a while, and the app may quit first). False when
 * reports are off: nothing is sent or kept, and the caller does not count the
 * signal as sent.
 */
export function sendUsageSignal(name: string, attributes: UsageSignalAttributes): boolean {
  if (!active || !Sentry) return false;
  try {
    Sentry.logger.info(name, attributes);
    void Sentry.flush(USAGE_SIGNAL_FLUSH_MS).catch(() => false);
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits until the usage signals handed over so far have left the computer:
 * sent, or kept by the SDK's offline queue to send at the next start. False
 * when that did not happen in time, or reports are off.
 */
export async function flushUsageSignals(timeoutMs: number): Promise<boolean> {
  if (!active || !Sentry) return false;
  try {
    return await Sentry.flush(timeoutMs);
  } catch {
    return false;
  }
}

/** A background loop's failure that keeps coming back (backgroundFailures.ts):
 *  the error as it is, tagged with its loop and grouped per loop. */
function reportBackgroundFailure(area: BackgroundFailureArea, error: unknown, failures: number): void {
  if (!active || !Sentry) return;
  Sentry.captureException(error, {
    level: "error",
    tags: { background_area: area, background_failures: String(failures) },
    fingerprint: ["{{ default }}", "background-failure", area]
  });
}

/** Told of every attempt of the app's background loops; reports a series of
 *  failures once (nothing while reports are off). */
export const backgroundFailures = new BackgroundFailureSeries({
  report: reportBackgroundFailure,
  ignoring: () => windowsSessionEnd.underway()
});

export interface StopCrashReportingOptions {
  /** False keeps what earlier launches queued for the next one to send. */
  discard?: boolean;
  /** The User turned reports off in Settings: if they ran in this launch,
   *  that fact is sent as the very last record. */
  turnedOff?: boolean;
}

/** Turning reports off takes effect at once: nothing more is sent from this
 *  launch, including what the window reports, and nothing kept for later
 *  (unless `discard` is false: what earlier launches queued stays for the
 *  next one to send). Turned off in Settings, the one exception is the
 *  signal saying so, sent alone. */
export async function stopCrashReporting(userDataDir: string, options: StopCrashReportingOptions = {}): Promise<void> {
  const wasActive = active;
  active = false;
  windowCrashWatch.stop();
  if (rolloverTimer) clearInterval(rolloverTimer);
  rolloverTimer = undefined;
  if (Sentry) {
    const turnedOff = options.turnedOff === true && wasActive ? { teamDevice } : undefined;
    const closed = closeReporting(Sentry, turnedOff);
    if (turnedOff) {
      // The switch answers at once instead of after the signal's trip over
      // the network; what the SDK keeps until it has closed is removed then.
      void closed.then(() => discardKeptData(userDataDir, options));
    } else {
      await closed;
    }
  }
  discardKeptData(userDataDir, options);
}

function discardKeptData(userDataDir: string, options: StopCrashReportingOptions): void {
  if (options.discard === false) return;
  try {
    discardCrashReportData(userDataDir);
  } catch {
    // Whatever is left cannot be sent: the transport refuses while off, and a
    // launch with reports off removes it.
  }
}
