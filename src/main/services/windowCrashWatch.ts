import { app, type BrowserWindow, type ProcessMetric, type RenderProcessGoneDetails, type WebContents } from "electron";
import { WINDOW_SCREEN_UNKNOWN, parseWindowStateReport, type WindowCrashContext } from "../../shared/windowCrashDetails";

/** How often the window process's memory is read while reports are on. The
 *  main process reads it, so the samples go on while the window hangs. */
const MEMORY_SAMPLE_MS = 5_000;

/** What is known about one page of a window; a new page starts empty. */
interface PageState {
  memoryKb?: number;
  peakMemoryKb?: number;
  heapUsedKb?: number;
  heapLimitKb?: number;
  screen?: string;
  reportedAt?: number;
  unresponsiveSince?: number;
}

interface WatchedWindow {
  contents: WebContents;
  isVisible: () => boolean;
  page: PageState;
}

export interface WindowCrashWatchOptions {
  now?: () => number;
  appMetrics?: () => ProcessMetric[];
}

/**
 * What an error report says about a window that crashed (windowCrashDetails.ts).
 * While reports are on, the window tells which screen it shows and how big
 * its JavaScript heap is; the main process reads its memory and notes when it
 * stops responding. Nothing is kept while reports are off.
 */
export class WindowCrashWatch {
  private readonly windows = new Map<number, WatchedWindow>();
  private running = false;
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
      isVisible: () => !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
      page: {}
    };
    this.windows.set(id, watched);
    window.on("unresponsive", () => {
      if (!this.running) return;
      watched.page.unresponsiveSince ??= this.now();
      this.sample();
    });
    window.on("responsive", () => {
      watched.page.unresponsiveSince = undefined;
    });
    // A reload or another page: what the old page said is not this one's.
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) watched.page = {};
    });
    contents.once("destroyed", () => {
      if (this.windows.get(id) === watched) this.windows.delete(id);
    });
  }

  /** The window's own report (its preload sends it every few seconds). */
  report(contentsId: number, value: unknown): void {
    const watched = this.windows.get(contentsId);
    if (!watched || !this.running) return;
    const report = parseWindowStateReport(value);
    const page = watched.page;
    page.reportedAt = this.now();
    if (report.screen !== undefined) page.screen = report.screen;
    page.heapUsedKb = report.heapUsedKb;
    page.heapLimitKb = report.heapLimitKb;
  }

  start(): void {
    this.running = true;
    if (this.sampler) return;
    this.sampler = setInterval(() => this.sample(), MEMORY_SAMPLE_MS);
    this.sampler.unref?.();
  }

  /** Reports turned off: nothing more is read or kept. */
  stop(): void {
    this.running = false;
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = undefined;
    for (const watched of this.windows.values()) watched.page = {};
  }

  sample(): void {
    if (!this.running || this.windows.size === 0) return;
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
      watched.page.memoryKb = memory.workingSetSize;
      watched.page.peakMemoryKb = memory.peakWorkingSetSize;
    }
  }

  /** What is known about a window whose renderer just went; the window then
   *  starts afresh, since a reload is a new page in a new process. */
  recordCrash(contents: WebContents, details: Pick<RenderProcessGoneDetails, "exitCode">): WindowCrashContext {
    const at = this.now();
    const watched = this.windows.get(contents.id);
    const page = watched?.page ?? {};
    const context: WindowCrashContext = {
      screen: page.screen ?? WINDOW_SCREEN_UNKNOWN,
      ...(Number.isFinite(details.exitCode) ? { exit_code: details.exitCode } : {}),
      ...megabytes("memory_mb", page.memoryKb),
      ...megabytes("peak_memory_mb", page.peakMemoryKb),
      ...megabytes("js_heap_mb", page.heapUsedKb),
      ...megabytes("js_heap_limit_mb", page.heapLimitKb),
      ...secondsSince("unresponsive_seconds", page.unresponsiveSince, at),
      ...secondsSince("silent_seconds", page.reportedAt, at),
      ...(watched ? { window_visible: watched.isVisible() } : {})
    };
    if (watched) watched.page = {};
    return context;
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
