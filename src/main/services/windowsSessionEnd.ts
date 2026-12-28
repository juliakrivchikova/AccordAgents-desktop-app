// Windows shutting down, restarting or signing the person out while the app
// is open: it ends the app's helper processes one by one, and lets none start
// again, while the app itself still runs. What fails then is not a crash
// (crashReporting.ts). Kept free of Electron.

/** How a process Windows ended with the session, or did not let start since
 *  the session is ending, exits: DBG_TERMINATE_PROCESS and
 *  STATUS_DLL_INIT_FAILED_LOGOFF. */
const SESSION_END_EXIT_CODES: ReadonlySet<number> = new Set([0x40010004, 0xc000026b]);
/** STATUS_DLL_INIT_FAILED: how a process that could not start exits. Seen as
 *  the session ends too, but a program that is broken gives it as well, so by
 *  itself it only makes a report wait. */
const NOT_STARTED_EXIT_CODE = 0xc0000142;

/** How long one sign holds. Each helper that goes renews it; a shutdown the
 *  person cancels gives no more signs, and crashes are reported again. */
export const WINDOWS_SESSION_END_HOLD_MS = 60_000;

/** How long a report waits for a sign once a process could not start: with no
 *  window open that is the first thing seen of a sign-out, and Windows ends
 *  the app within a second of it, the waiting report with it. */
export const WINDOWS_SESSION_END_DOUBT_MS = 10_000;

export class WindowsSessionEnd {
  private lastSignAt: number | undefined;
  private lastNotStartedAt: number | undefined;
  private readonly waiting = new Set<() => void>();

  /** The clock never goes back: a corrected date cannot stretch the hold. */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Windows asked a window whether the session may end, or said it ends. */
  announced(): void {
    this.lastSignAt = this.now();
  }

  /** A process of the app's went; helpers often go before a window is told.
   *  Electron gives the code as a signed number, Node as an unsigned one. */
  processExited(exitCode: number): void {
    if (SESSION_END_EXIT_CODES.has(exitCode >>> 0)) this.lastSignAt = this.now();
    if (exitCode >>> 0 === NOT_STARTED_EXIT_CODE) this.lastNotStartedAt = this.now();
  }

  underway(): boolean {
    return this.lastSignAt !== undefined && this.now() - this.lastSignAt < WINDOWS_SESSION_END_HOLD_MS;
  }

  /** Whether a report goes now. As the session ends it does not; while that
   *  is in doubt it waits, and `send` is called unless a sign came. */
  reportsNow(send: () => void): boolean {
    if (this.underway()) return false;
    if (this.lastNotStartedAt === undefined || this.now() - this.lastNotStartedAt >= WINDOWS_SESSION_END_DOUBT_MS) return true;
    const settle = (): void => {
      clearTimeout(timer);
      this.waiting.delete(settle);
      if (!this.underway()) send();
    };
    const timer = setTimeout(settle, WINDOWS_SESSION_END_DOUBT_MS);
    this.waiting.add(settle);
    return false;
  }

  /** The app quits by itself, not with the session: what waits goes now. */
  settle(): void {
    for (const settle of [...this.waiting]) settle();
  }
}
