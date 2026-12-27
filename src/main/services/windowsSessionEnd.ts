// Windows shutting down, restarting or signing the person out while the app
// is open: it ends the app's helper processes one by one, and lets none start
// again, while the app itself still runs. What fails then is not a crash
// (crashReporting.ts). Kept free of Electron.

/** How a process Windows ended with the session, or did not let start since
 *  the session is ending, exits: DBG_TERMINATE_PROCESS and
 *  STATUS_DLL_INIT_FAILED_LOGOFF. STATUS_DLL_INIT_FAILED (0xC0000142) is seen
 *  then too, but a program that is broken gives it as well, so it says
 *  nothing by itself. */
const SESSION_END_EXIT_CODES: ReadonlySet<number> = new Set([0x40010004, 0xc000026b]);

/** How long one sign holds. Each helper that goes renews it; a shutdown the
 *  person cancels gives no more signs, and crashes are reported again. */
export const WINDOWS_SESSION_END_HOLD_MS = 60_000;

export class WindowsSessionEnd {
  private lastSignAt: number | undefined;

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
  }

  underway(): boolean {
    return this.lastSignAt !== undefined && this.now() - this.lastSignAt < WINDOWS_SESSION_END_HOLD_MS;
  }
}
