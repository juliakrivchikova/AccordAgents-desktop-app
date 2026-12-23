// A time limit that counts only the time this process could run. A plain timer
// goes on counting while the computer sleeps, and on wake it fires before the
// answer already waiting in the pipe is read: a database operation in flight
// when a laptop's lid closed was stopped as "timed out" although its database
// was fine (ACCORDAGENTS-DESKTOP-5).

/** The limit is counted in slices this long. */
const SLICE_MS = 1000;
/** A slice that ends this much late was not running all that while (the
 *  computer slept, the process was suspended): it does not count. */
const LATE_MS = 1000;

/** Calls `expired` once `limitMs` of running time have passed; returns what
 *  cancels it. `unref`: the limit alone does not keep the process alive. */
export function startRunningTimeLimit(limitMs: number, expired: () => void, options: { unref?: boolean } = {}): () => void {
  let left = limitMs;
  let timer: ReturnType<typeof setTimeout>;
  const nextSlice = (): void => {
    const slice = Math.min(SLICE_MS, left);
    // The clock timers run by, so a late slice shows as late.
    const startedAt = performance.now();
    timer = setTimeout(() => {
      // Not counted, even as the last one: what arrived meanwhile is read first.
      if (performance.now() - startedAt - slice < LATE_MS) left -= slice;
      if (left > 0) nextSlice();
      else expired();
    }, slice);
    if (options.unref) timer.unref();
  };
  nextSlice();
  return () => clearTimeout(timer);
}
