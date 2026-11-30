// What an error report says about a window that crashed: how much memory it
// used, its exit code, which screen was open and how long it had stopped
// answering. Nothing from a chat: the User chose this over crash dumps,
// 2026-11-30, because a dump carries raw memory, chat text included.

/** Settings sections a screen name may carry. The renderer's SettingsSection
 *  must fit in this list (window-screen.ts does not compile otherwise). */
export const WINDOW_SCREEN_SETTINGS_SECTIONS = [
  "general",
  "aws",
  "environment",
  "scripts",
  "alerts",
  "saved-prompts",
  "plugins",
  "memory"
] as const;
export type WindowScreenSettingsSection = typeof WINDOW_SCREEN_SETTINGS_SECTIONS[number];

export type WindowScreenView = "loading" | "new-chat" | "chat" | "other" | `settings/${WindowScreenSettingsSection}`;

const WINDOW_SCREEN_VIEWS: ReadonlySet<string> = new Set<string>([
  "loading",
  "new-chat",
  "chat",
  "other",
  ...WINDOW_SCREEN_SETTINGS_SECTIONS.map((section) => `settings/${section}`)
]);

/** Panels open next to the view: the terminal and the side panel. */
export const WINDOW_SCREEN_PANELS = ["terminal", "documents", "file", "attachment"] as const;
export type WindowScreenPanel = typeof WINDOW_SCREEN_PANELS[number];

const WINDOW_SCREEN_PANEL_SET: ReadonlySet<string> = new Set<string>(WINDOW_SCREEN_PANELS);

/** A window that never said which screen it shows. */
export const WINDOW_SCREEN_UNKNOWN = "unknown";

/** "chat", "chat+terminal+file", "settings/aws". */
export function windowScreenName(view: WindowScreenView, panels: readonly WindowScreenPanel[]): string {
  return [view, ...panels].join("+");
}

/** Only names windowScreenName can make pass: anything else is not sent. */
export function isWindowScreenName(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 120) return false;
  const [view, ...panels] = value.split("+");
  if (!WINDOW_SCREEN_VIEWS.has(view)) return false;
  return panels.every((panel, index) => WINDOW_SCREEN_PANEL_SET.has(panel) && panels.indexOf(panel) === index);
}

/** What the window's preload sends every few seconds while reports are on.
 *  Sizes are in kilobytes, as V8 gives them. */
export interface WindowStateReport {
  screen?: string;
  heapUsedKb?: number;
  heapLimitKb?: number;
}

/** The window's report as the main process keeps it: unknown fields and
 *  values that are not what they claim to be are dropped. */
export function parseWindowStateReport(value: unknown): WindowStateReport {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  return {
    ...(isWindowScreenName(raw.screen) ? { screen: raw.screen } : {}),
    ...(isSize(raw.heapUsedKb) ? { heapUsedKb: raw.heapUsedKb } : {}),
    ...(isSize(raw.heapLimitKb) ? { heapLimitKb: raw.heapLimitKb } : {})
  };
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

const WINDOW_CRASH_NUMBER_FIELDS = [
  "exit_code",
  "memory_mb",
  "peak_memory_mb",
  "js_heap_mb",
  "js_heap_limit_mb",
  "unresponsive_seconds",
  "silent_seconds"
] as const;

/** Largest size or duration kept: a terabyte in megabytes, 12 days in seconds. */
const WINDOW_CRASH_MAX_NUMBER = 1_048_576;
/** An exit code is any 32-bit status; on Windows it can read as negative. */
const WINDOW_CRASH_MAX_EXIT_CODE = 2 ** 32;

/** The last gate before the context is sent: the fields above with whole
 *  numbers, a known screen name and a flag, nothing else. */
export function sanitizeWindowCrashContext(value: unknown): WindowCrashContext | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const context: WindowCrashContext = { screen: isWindowScreenName(raw.screen) ? raw.screen : WINDOW_SCREEN_UNKNOWN };
  for (const field of WINDOW_CRASH_NUMBER_FIELDS) {
    const number = raw[field];
    if (typeof number !== "number" || !Number.isFinite(number)) continue;
    const [min, max] = field === "exit_code" ? [-WINDOW_CRASH_MAX_EXIT_CODE, WINDOW_CRASH_MAX_EXIT_CODE] : [0, WINDOW_CRASH_MAX_NUMBER];
    context[field] = Math.round(Math.min(max, Math.max(min, number)));
  }
  if (typeof raw.window_visible === "boolean") context.window_visible = raw.window_visible;
  return context;
}

/** How the SDK words a window's exit ("'renderer' process exited with
 *  'crashed'"); the app names no window, so the SDK calls each "renderer". */
const RENDERER_GONE_MESSAGE = /^'renderer' process exited with '([a-z-]+)'$/;

/** The exit reason of an SDK report about a window that went away. */
export function rendererGoneReason(message: unknown): string | undefined {
  return typeof message === "string" ? RENDERER_GONE_MESSAGE.exec(message)?.[1] : undefined;
}

function isSize(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
