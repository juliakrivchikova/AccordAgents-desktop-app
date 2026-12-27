// Work the app retries in the background on its own (sending to the User's
// server, reading its feed) fails quietly: it logs and tries again. A failure
// that keeps coming back is reported once per series, so a fault on one
// computer shows up without one report every few seconds. Kept free of
// Electron: the machine runtime runs the same loops without reports.

import { isDatabaseVanished } from "./databaseFileGuard";

/** The background loops that report a repeated failure. */
export type BackgroundFailureArea = "server-ops-prepare" | "server-ops-send" | "server-feed";

export interface BackgroundFailures {
  /** One attempt failed; network trouble is not counted. */
  failed(area: BackgroundFailureArea, error: unknown): void;
  /** One attempt went through: the series is over. */
  succeeded(area: BackgroundFailureArea): void;
}

/** Failures in a row before the series is reported. */
export const BACKGROUND_FAILURE_THRESHOLD = 3;
/** One report per area within this time, however many series. */
export const BACKGROUND_FAILURE_QUIET_MS = 60 * 60 * 1000;

// What a computer without a connection, or a server that is down, gives:
// nothing about the app or the server is learnt from it. A server that does
// not prove it is the User's (HubIdentityError) did answer, and is counted.
const NETWORK_ERROR_NAMES = new Set(["HubTransientError", "AbortError", "TimeoutError"]);
const NETWORK_ERROR_CODE = /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN|EPIPE|UND_ERR_\w+)$/;
const NETWORK_ERROR_MESSAGE = /\b(?:fetch failed|socket hang up|getaddrinfo|other side closed|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b|^terminated$/i;

/** Whether a failure is the network's (no connection, no answer, a cut
 *  answer), looking through the causes it carries. */
export function isNetworkFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current !== "object") return typeof current === "string" && NETWORK_ERROR_MESSAGE.test(current);
    const value = current as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (typeof value.name === "string" && NETWORK_ERROR_NAMES.has(value.name)) return true;
    if (typeof value.code === "string" && NETWORK_ERROR_CODE.test(value.code)) return true;
    if (typeof value.message === "string" && NETWORK_ERROR_MESSAGE.test(value.message)) return true;
    current = value.cause;
  }
  return false;
}

interface Series {
  failures: number;
  reported: boolean;
}

/** Counts failures in a row per area and reports a series once, when it
 *  reaches the threshold, at most once an hour per area. */
export class BackgroundFailureSeries implements BackgroundFailures {
  private readonly series = new Map<BackgroundFailureArea, Series>();
  private readonly lastReported = new Map<BackgroundFailureArea, number>();

  constructor(private readonly options: {
    report(area: BackgroundFailureArea, error: unknown, failures: number): void;
    /** True while failures say nothing (Windows ends the session): they are
     *  not counted, so a fault that outlasts it is still reported. */
    ignoring?: () => boolean;
    now?: () => number;
  }) {}

  failed(area: BackgroundFailureArea, error: unknown): void {
    // The database deleted under the app (its profile folder went) is not a
    // fault of the app's: nothing is learnt from reporting it.
    if (isNetworkFailure(error) || isDatabaseVanished(error) || this.options.ignoring?.()) return;
    const series = this.series.get(area) ?? { failures: 0, reported: false };
    series.failures += 1;
    this.series.set(area, series);
    if (series.reported || series.failures < BACKGROUND_FAILURE_THRESHOLD) return;
    const now = this.options.now?.() ?? Date.now();
    const last = this.lastReported.get(area);
    if (last !== undefined && now - last < BACKGROUND_FAILURE_QUIET_MS) return;
    series.reported = true;
    this.lastReported.set(area, now);
    try {
      this.options.report(area, error, series.failures);
    } catch {
      // Reporting never breaks the loop it watches.
    }
  }

  succeeded(area: BackgroundFailureArea): void {
    this.series.delete(area);
  }
}
