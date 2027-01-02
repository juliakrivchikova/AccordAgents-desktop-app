import { useInsertionEffect } from "react";
import { ROOMY_WINDOW_WIDTH } from "../../shared/windowRoom";

// What is open now that needs room beside the chat: the sidebar, a panel of
// the chat, Settings. While one is, the window is at least as wide as they
// ask; after, it gets its width back (windowSize.ts in the main process).
let open = 0;
let told: boolean | undefined;
/** The page's width before the window grew for them, and once it has. */
let grown: { from: number; to?: number } | undefined;
let letGo: (() => void) | undefined;
/** In full screen the window cannot grow. The app's shell says so for every
 *  chat: one that opens with its panel would learn of it too late. */
let isFullScreen = false;
export const setWindowRoomFullScreen = (fullScreen: boolean): void => { isFullScreen = fullScreen; };

/** The window takes its new width a few frames after the page asked: until
 *  then the page is laid out for it, so nothing is drawn squeezed first. */
function layOutFor(width: number, then?: () => void): void {
  letGo?.();
  const { style } = document.documentElement;
  const done = (): void => {
    letGo = undefined;
    window.clearTimeout(timer);
    window.removeEventListener("resize", resized);
    style.width = "";
  };
  const resized = (): void => {
    done();
    then?.();
  };
  // A window that cannot take it stays as it is.
  const timer = window.setTimeout(done, 500);
  window.addEventListener("resize", resized);
  letGo = done;
  style.width = `${width}px`;
}

function growing(): void {
  const width = Math.min(ROOMY_WINDOW_WIDTH, window.screen.availWidth);
  if (isFullScreen || window.outerWidth >= width) return;
  const from = window.innerWidth;
  grown = { from };
  // The View menu's zoom: a page's pixel is then more than one of the screen's.
  layOutFor(width * from / window.outerWidth, () => { grown = { from, to: window.innerWidth }; });
}

/** Once for all a commit opens and closes: going from a chat with a panel to
 *  another with one never narrows the window between them. */
function tellRoom(): void {
  queueMicrotask(() => {
    const needed = open > 0;
    if (needed === told) return;
    told = needed;
    if (!needed) {
      const before = grown;
      letGo?.();
      grown = undefined;
      // Not in a window the User gave another width: that one stays.
      if (before?.to === window.innerWidth) layOutFor(before.from);
    }
    window.consensus?.setWindowNeedsRoom?.(needed);
  });
}

/** Keeps the window wide enough for this while it is open. */
export function useWindowRoom(isOpen: boolean): void {
  // Before the layout effects, which measure the room there is.
  useInsertionEffect(() => {
    if (!isOpen) {
      tellRoom();
      return undefined;
    }
    open += 1;
    growing();
    tellRoom();
    return () => {
      open -= 1;
      tellRoom();
    };
  }, [isOpen]);
}
