/** How long a view that is still being read or measured may take to come to the place it was left at. */
const RETURN_MS = 1500;
/** Frames the place must hold: a view that lands at a line of its own does so once drawn. */
const HELD_FRAMES = 4;
const USER_MOVES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** One try at the place: it stood there, it was moved there or is not there yet, or there is nothing to hold. */
type PlaceTry = "held" | "moved" | "over";

/** Puts a scrolled view at a place, now and in the frames that follow, until
 *  it holds; the User's own scroll ends it. `late`: the last try. `done` runs
 *  once it is over, unless it was stopped. */
export function holdPlace(put: (late: boolean) => PlaceTry, done?: () => void): () => void {
  const until = performance.now() + RETURN_MS;
  let frame = 0;
  let held = 0;
  const stop = (): void => {
    window.cancelAnimationFrame(frame);
    for (const move of USER_MOVES) window.removeEventListener(move, finish, true);
  };
  const finish = (): void => {
    stop();
    done?.();
  };
  const next = (): void => {
    const late = performance.now() > until;
    const tried = put(late);
    held = tried === "held" ? held + 1 : 0;
    if (late || tried === "over" || held >= HELD_FRAMES) return finish();
    frame = window.requestAnimationFrame(next);
  };
  for (const move of USER_MOVES) window.addEventListener(move, finish, { capture: true, passive: true });
  next();
  return stop;
}
