// A time limit that leaves out the time this process could not run. A plain
// timer goes on counting while the computer sleeps, and on wake it fires
// before the answer already waiting in the pipe is read: a database operation
// in flight when a laptop's lid closed was stopped as "timed out" although its
// database was fine (ACCORDAGENTS-DESKTOP-5).

/** The limit is counted in slices this long. */
const SLICE_MS = 1000;
/** A slice this much late: the computer slept, the process was suspended or
 *  very busy. Only this much of the delay counts, so a sleep costs a moment
 *  and an app that is busy all the time still reaches the limit. */
const LATE_MS = 1000;

/** Calls `expired` once `limitMs` of running time have passed; returns what
 *  cancels it. `unref`: the limit alone does not keep the process alive. */
export function startRunningTimeLimit(limitMs: number, expired: () => void, options: { unref?: boolean } = {}): () => void {
  let left = limitMs;
  let extended = false;
  let timer: ReturnType<typeof setTimeout>;
  const wait = (slice: number): void => {
    // The clock timers run by, so a late slice shows as late.
    const startedAt = performance.now();
    timer = setTimeout(() => {
      const passed = performance.now() - startedAt;
      left -= Math.min(passed, slice + LATE_MS);
      if (left > 0) {
        wait(Math.min(SLICE_MS, left));
      } else if (passed >= slice + LATE_MS && !extended) {
        // Never over right after a sleep: what arrived meanwhile is read first.
        extended = true;
        wait(Math.min(SLICE_MS, limitMs));
      } else {
        expired();
      }
    }, slice);
    if (options.unref) timer.unref();
  };
  wait(Math.min(SLICE_MS, limitMs));
  return () => clearTimeout(timer);
}
