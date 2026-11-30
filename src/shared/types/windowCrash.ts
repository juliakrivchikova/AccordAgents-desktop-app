// What a crashed window's error report carries (windowCrashDetails.ts).

/** Sent by the window's preload every few seconds while reports are on.
 *  Sizes are in kilobytes, as V8 gives them. */
export interface WindowStateReport {
  screen?: string;
  /** The window process's memory as Activity Monitor counts it (its
   *  footprint, compressed memory included). */
  memoryKb?: number;
  heapUsedKb?: number;
  heapLimitKb?: number;
}

/** The report's `window_crash` context. Every field but the screen may be
 *  missing: a window that never reported, a memory sample not yet taken. */
export interface WindowCrashContext {
  screen: string;
  /** The renderer's exit code: a signal number for a crash on macOS and Linux. */
  exit_code?: number;
  /** The window's memory at its last report, as Activity Monitor counts it. */
  memory_mb?: number;
  /** The window process's memory in RAM at the main process's last sample,
   *  taken every few seconds, also while the window hangs; macOS keeps much
   *  of a growing window compressed, outside this count. */
  resident_mb?: number;
  peak_resident_mb?: number;
  /** The most memory the window took while marked as not responding, as
   *  Activity Monitor counts it (macOS only), read every few seconds then. */
  hung_memory_mb?: number;
  /** The window's JavaScript heap at its last report, and the most V8 lets it use. */
  js_heap_mb?: number;
  js_heap_limit_mb?: number;
  /** Since the system marked the window as not responding. */
  unresponsive_seconds?: number;
  /** Since the window last reported; a hidden window reports less often. */
  silent_seconds?: number;
  window_visible?: boolean;
}
