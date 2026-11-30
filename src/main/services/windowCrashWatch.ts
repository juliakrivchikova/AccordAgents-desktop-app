import { app, type BrowserWindow, type ProcessMetric, type RenderProcessGoneDetails, type WebContents } from "electron";
import {
  WINDOW_SCREEN_UNKNOWN,
  parseWindowStateReport,
  rendererGoneReason,
  type WindowCrashContext
} from "../../shared/windowCrashDetails";

/** How often the window process's memory is read while reports are on. The
 *  main process reads it, so the samples go on while the window hangs. */
const MEMORY_SAMPLE_MS = 5_000;
/** A crash waits this long for the SDK's report about it. */
const CRASH_KEPT_MS = 60_000;
const CRASHES_KEPT = 8;

interface WatchedWindow {
  contents: WebContents;
  isVisible: () => boolean;
  memoryKb?: number;
  peakMemoryKb?: number;
  heapUsedKb?: number;
  heapLimitKb?: number;
  screen?: string;
  reportedAt?: number;
  unresponsiveSince?: number;
}

interface RecordedCrash {
  reason: string;
  at: number;
  context: WindowCrashContext;
}

export interface WindowCrashWatchOptions {
  now?: () => number;
  appMetrics?: () => ProcessMetric[];
}

/** The minimal event shape withWindowCrashDetails reads and writes. */
export interface WindowCrashEvent {
  message?: string;
  exception?: unknown;
  tags?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown> | undefined>;
}

/**
 * What a crash report says about a window that crashed (windowCrashDetails.ts).
 * The window tells which screen it shows and how big its JavaScript heap is;
 * the main process reads its memory and notes when it stops responding; when
 * its renderer goes, that is kept until the SDK's report about it is sent.
 */
export class WindowCrashWatch {
  private readonly windows = new Map<number, WatchedWindow>();
  private readonly crashes: RecordedCrash[] = [];
  private sampler: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;
  private readonly appMetrics: () => ProcessMetric[];

  constructor(options: WindowCrashWatchOptions = {}) {
    this.now = options.now ?? Date.now;
    this.appMetrics = options.appMetrics ?? (() => app.getAppMetrics());
  }

  watch(window: BrowserWindow): void {
    const contents = window.webContents;
    const id = contents.id;
    const watched: WatchedWindow = {
      contents,
      isVisible: () => !window.isDestroyed() && window.isVisible() && !window.isMinimized()
    };
    this.windows.set(id, watched);
    window.on("unresponsive", () => {
      watched.unresponsiveSince ??= this.now();
      this.sample();
    });
    window.on("responsive", () => {
      watched.unresponsiveSince = undefined;
    });
    contents.once("destroyed", () => {
      if (this.windows.get(id) === watched) this.windows.delete(id);
    });
  }

  /** The window's own report (its preload sends it every few seconds). */
  report(contentsId: number, value: unknown): void {
    const watched = this.windows.get(contentsId);
    if (!watched) return;
    const report = parseWindowStateReport(value);
    watched.reportedAt = this.now();
    if (report.screen !== undefined) watched.screen = report.screen;
    watched.heapUsedKb = report.heapUsedKb;
    watched.heapLimitKb = report.heapLimitKb;
  }

  /** Memory samples run only while reports are on. */
  start(): void {
    if (this.sampler) return;
    this.sampler = setInterval(() => this.sample(), MEMORY_SAMPLE_MS);
    this.sampler.unref?.();
  }

  stop(): void {
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = undefined;
    this.crashes.length = 0;
  }

  sample(): void {
    if (this.windows.size === 0) return;
    let metrics: ProcessMetric[];
    try {
      metrics = this.appMetrics();
    } catch {
      return;
    }
    const byPid = new Map(metrics.map((metric) => [metric.pid, metric]));
    for (const watched of this.windows.values()) {
      const pid = processIdOf(watched.contents);
      const memory = pid === undefined ? undefined : byPid.get(pid)?.memory;
      if (!memory) continue;
      watched.memoryKb = memory.workingSetSize;
      watched.peakMemoryKb = memory.peakWorkingSetSize;
    }
  }

  /** Called on the app's render-process-gone, before the SDK's own listener
   *  reports it; what the window had said goes with that report. */
  recordCrash(contents: WebContents, details: Pick<RenderProcessGoneDetails, "reason" | "exitCode">): void {
    const at = this.now();
    const watched = this.windows.get(contents.id);
    const context: WindowCrashContext = {
      screen: watched?.screen ?? WINDOW_SCREEN_UNKNOWN,
      ...(Number.isFinite(details.exitCode) ? { exit_code: details.exitCode } : {}),
      ...megabytes("memory_mb", watched?.memoryKb),
      ...megabytes("peak_memory_mb", watched?.peakMemoryKb),
      ...megabytes("js_heap_mb", watched?.heapUsedKb),
      ...megabytes("js_heap_limit_mb", watched?.heapLimitKb),
      ...secondsSince("unresponsive_seconds", watched?.unresponsiveSince, at),
      ...secondsSince("silent_seconds", watched?.reportedAt, at),
      ...(watched ? { window_visible: watched.isVisible() } : {})
    };
    this.crashes.push({ reason: details.reason, at, context });
    this.dropOldCrashes(at);
    if (watched) {
      // The page is gone: a reload reports afresh, and nothing of the dead
      // page goes with a later crash.
      this.windows.set(contents.id, { contents: watched.contents, isVisible: watched.isVisible });
    }
  }

  /** The oldest crash with this exit reason not yet reported, if recent. */
  takeCrash(reason: string): WindowCrashContext | undefined {
    this.dropOldCrashes(this.now());
    const index = this.crashes.findIndex((crash) => crash.reason === reason);
    if (index < 0) return undefined;
    return this.crashes.splice(index, 1)[0].context;
  }

  /** The SDK's report of a window that went away, with what was kept about
   *  that window; any other event as it is. */
  withWindowCrashDetails<T extends WindowCrashEvent>(event: T): T {
    const reason = event.exception ? undefined : rendererGoneReason(event.message);
    if (!reason) return event;
    const context = this.takeCrash(reason);
    if (!context) return event;
    return {
      ...event,
      tags: { ...event.tags, window_screen: context.screen },
      contexts: { ...event.contexts, window_crash: { ...context } }
    };
  }

  private dropOldCrashes(now: number): void {
    while (this.crashes.length > 0 && (now - this.crashes[0].at > CRASH_KEPT_MS || this.crashes.length > CRASHES_KEPT)) {
      this.crashes.shift();
    }
  }
}

function processIdOf(contents: WebContents): number | undefined {
  try {
    return contents.isDestroyed() ? undefined : contents.getOSProcessId();
  } catch {
    return undefined;
  }
}

function megabytes<K extends keyof WindowCrashContext>(field: K, kilobytes: number | undefined): Partial<Record<K, number>> {
  return kilobytes === undefined ? {} : { [field]: Math.round(kilobytes / 1024) } as Partial<Record<K, number>>;
}

function secondsSince<K extends keyof WindowCrashContext>(field: K, since: number | undefined, at: number): Partial<Record<K, number>> {
  return since === undefined ? {} : { [field]: Math.max(0, Math.round((at - since) / 1000)) } as Partial<Record<K, number>>;
}

/** The app's one watch: windows.ts adds its window, crashReporting.ts runs it. */
export const windowCrashWatch = new WindowCrashWatch();
