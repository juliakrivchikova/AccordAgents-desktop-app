/** Longer than a quit takes to be counted as cancelled (main/desktopApp/quit.ts). */
const SEAL_MS = 10_000;
const REFUSED_INPUT = ["beforeinput", "paste", "drop"] as const;

let sealedFor: string | undefined;
let sealTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The window is about to close, quit or restart for an update (the main
 * process's request `requestId`): typing, pasting and dropping into it stop
 * from now on, so the save that follows holds everything the User typed.
 * What the app itself still changes (a sent draft cleared, a failed send's
 * text given back, a picture still being read) goes to the drafts as ever
 * and leaves with the closing window, whose last write the main process
 * waits for. Input opens again when the main process says that close or
 * quit did not happen, or a while after a request that never closed the
 * window; never for an older request than the latest.
 */
export function sealComposerDrafts(requestId: string): void {
  sealedFor = requestId;
  if (sealTimer !== undefined) clearTimeout(sealTimer);
  sealTimer = setTimeout(() => unsealComposerDrafts(requestId), SEAL_MS);
}

export function unsealComposerDrafts(requestId: string): void {
  if (requestId !== sealedFor) return;
  sealedFor = undefined;
  if (sealTimer !== undefined) clearTimeout(sealTimer);
  sealTimer = undefined;
}

export function composerDraftsSealed(): boolean {
  return sealedFor !== undefined;
}

function refuseWhileSealed(event: Event): void {
  if (sealedFor === undefined) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

if (typeof window !== "undefined") for (const type of REFUSED_INPUT) window.addEventListener(type, refuseWhileSealed, true);
