// What a crashed window's error report carries (windowCrashDetails.ts).

/** Sent by the window's preload every few seconds while reports are on.
 *  Sizes are in kilobytes, as V8 gives them. */
export interface WindowStateReport {
  screen?: string;
  heapUsedKb?: number;
  heapLimitKb?: number;
}

/** The report's `window_crash` context. Every field but the screen may be
 *  missing: a window that never reported, a memory sample not yet taken. */
export interface WindowCrashContext {
  screen: string;
  /** The renderer's exit code: a signal number for a crash on macOS and Linux. */
  exit_code?: number;
  /** The window process's memory at the last sample, as the system counts it. */
  memory_mb?: number;
  peak_memory_mb?: number;
  /** The window's JavaScript heap at its last report, and the most V8 lets it use. */
  js_heap_mb?: number;
  js_heap_limit_mb?: number;
  /** Since the system marked the window as not responding. */
  unresponsive_seconds?: number;
  /** Since the window last reported; a hidden window reports less often. */
  silent_seconds?: number;
  window_visible?: boolean;
}
