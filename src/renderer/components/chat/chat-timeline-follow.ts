// Scrolling down to closer than this to the end follows the chat again.
const NEAR_BOTTOM_PX = 96;
// The end itself, give or take rounding.
const AT_BOTTOM_PX = 1;
// Smaller moves than this are rounding (fractional positions on HiDPI screens).
export const SUBPIXEL_PX = 0.5;
// How long after a press in a comment box a change of the chat's height counts as its result.
const COMMENT_PRESS_MS = 1000;

/** The keys that scroll a focused scroller: pressing one is the User scrolling. */
export function isScrollKey(key: string): boolean {
  return key === "ArrowDown" || key === "ArrowUp" || key === "End" || key === "Home" ||
    key === "PageDown" || key === "PageUp" || key === " ";
}

/** The User is writing a comment in the chat itself, or picks whom it is for:
 *  the chat stays where it is, whatever is written at its end meanwhile. */
export const isWrittenIn = (scroller: Element | null): boolean =>
  Boolean(scroller?.querySelector('.comment-box:is(:focus-within, :has([data-state="open"]))'));

/**
 * What a press or a key in a comment box of the chat, or leaving the box, does to
 * following its end. The chat held still while she wrote: when more came below
 * meanwhile than the box itself takes, she is no longer at the end, and the chat
 * must not run off to it from under her comment (`leaveEnd`). `isRecent`: the box
 * was pressed just now, and may be closing.
 */
export function watchCommentPress(scroller: HTMLElement, leaveEnd: () => void): { isRecent: () => boolean; stop: () => void } {
  let pressedAt = -Infinity;
  const note = (event: Event): void => {
    const box = (event.target as Element).closest<HTMLElement>(".comment-box");
    if (!box) return;
    const leave = (): void => {
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight - box.offsetHeight > NEAR_BOTTOM_PX) leaveEnd();
    };
    if (event.type === "focusout") {
      // A box that closes loses the focus too: what it sent is followed.
      queueMicrotask(() => { if (box.isConnected) leave(); });
      return;
    }
    pressedAt = performance.now();
    leave();
  };
  const kinds = ["click", "keydown", "focusout"] as const;
  kinds.forEach((kind) => scroller.addEventListener(kind, note));
  return {
    isRecent: () => performance.now() - pressedAt < COMMENT_PRESS_MS,
    stop: () => kinds.forEach((kind) => scroller.removeEventListener(kind, note))
  };
}

/**
 * Whether a chat follows its newest message after a scroll.
 *
 * Any scroll up by the User leaves the end at once, even inside the last
 * NEAR_BOTTOM_PX. Counting that strip as the end re-pinned the chat on every
 * small trackpad step, and the next streamed chunk pulled the view back down:
 * the timeline jumped between her position and the end until she escaped the
 * strip in one flick. Only the User scrolling down into the strip, or the view
 * reaching the very end (a row collapsed under it), follows again.
 *
 * `moved` is the User's own move since the previous scroll event: the caller
 * leaves out the positions the app writes itself (pinning to the end, keeping a
 * row in place while rows above are measured), or a row growing above her would
 * read as a scroll down and re-pin the chat.
 */
export function followsLatestAfterScroll(scroll: {
  distanceFromBottom: number;
  moved: number;
  /** The content got shorter since the previous scroll event: a move up may be
   *  the browser clamping the view to the new end, not the User. */
  contentShrank: boolean;
  userScrolling: boolean;
  following: boolean;
}): boolean {
  // Even a pixel up from the very end: on a slow trackpad every step is that small.
  if (scroll.userScrolling && scroll.moved < 0 && !scroll.contentShrank) {
    return false;
  }
  if (scroll.distanceFromBottom <= AT_BOTTOM_PX) {
    return true;
  }
  if (!scroll.userScrolling) {
    return scroll.following;
  }
  if (scroll.moved < 0) {
    return false;
  }
  // Only a real move down: a sub-pixel jitter (HiDPI rounding) is no move.
  return scroll.moved > SUBPIXEL_PX ? scroll.distanceFromBottom < NEAR_BOTTOM_PX : scroll.following;
}
