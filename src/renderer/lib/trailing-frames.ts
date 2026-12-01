/**
 * Work for the next few animation frames, asked for one frame at a time.
 *
 * A window behind other windows (or minimized) draws no frames, and the
 * browser keeps every requestAnimationFrame callback until it draws again. A
 * scroll asked for a frame on every chat update piled those up for hours, each
 * holding the chat as that update drew it, until the window ran out of memory
 * (Sentry J, 2026-11-30). Here a newer request replaces the work and restarts
 * the count instead of adding a frame. The waiting frame holds this state and
 * through it only the newest work (and whatever that closure reaches, such as
 * the render that made it), never the earlier ones.
 */
export interface TrailingFrames {
  frame?: number;
  left: number;
  run?: () => void;
}

export function createTrailingFrames(): TrailingFrames {
  return { left: 0 };
}

/** Runs `run` in each of the next `frames` frames; a newer call replaces it. */
export function runInNextFrames(state: TrailingFrames, run: () => void, frames: number): void {
  state.run = run;
  state.left = frames;
  if (state.frame === undefined) state.frame = window.requestAnimationFrame(() => nextFrame(state));
}

function nextFrame(state: TrailingFrames): void {
  state.frame = undefined;
  state.left -= 1;
  const run = state.run;
  if (state.left > 0) {
    state.frame = window.requestAnimationFrame(() => nextFrame(state));
  } else {
    state.run = undefined;
  }
  run?.();
}

export function cancelTrailingFrames(state: TrailingFrames): void {
  if (state.frame !== undefined) window.cancelAnimationFrame(state.frame);
  state.frame = undefined;
  state.run = undefined;
  state.left = 0;
}
