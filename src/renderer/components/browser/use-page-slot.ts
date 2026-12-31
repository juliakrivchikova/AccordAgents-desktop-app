import { useEffect, useRef, useState, type RefObject } from "react";

import type { BrowserStill } from "../../../shared/browser";

/** Layers of the app drawn inside its root; the rest (menus, dialogs,
 *  tooltips) are the body's other children. */
const ROOT_LAYERS = ".app-notice-stack > *, .composer-menu, .dictation-hold-layer, .chat-visualization:popover-open, [data-sonner-toast]";
/** How long after a change the page's place is followed frame by frame (a panel sliding in). */
const FOLLOW_MS = 500;
/** The page is back on screen by then, over the still that stood in for it. */
const STILL_LINGERS_MS = 200;
/** How often a layer that stays over the page is looked at again. */
const COVERED_LOOK_MS = 150;
/** How far the notices keep from the window's right edge (shell.css): the
 *  page is there, and one left open would keep it a picture. */
const NOTICE_CLEARANCE = "--browser-page-clearance";

function layers(): Element[] {
  const portals = [...document.body.children].filter((element) => element.id !== "root").flatMap((element) => [element, ...element.children]);
  return [...portals, ...document.querySelectorAll(ROOT_LAYERS)];
}

function isCovered(slot: DOMRect): boolean {
  return layers().some((layer) => {
    if (!layer.checkVisibility({ visibilityProperty: true })) return false;
    const box = layer.getBoundingClientRect();
    // Radix's focus guards and hidden announcers are a pixel at most.
    return box.width > 2 && box.height > 2
      && box.left < slot.right && box.right > slot.left && box.top < slot.bottom && box.bottom > slot.top;
  });
}

/**
 * The page is a native view the main process draws over the window, above
 * anything HTML: this tells it where, and swaps it for a picture of itself
 * while a menu, a dialog or a notice is over it.
 */
export function usePageSlot(conversationId: string, shownTabId: string | undefined): { slotRef: RefObject<HTMLDivElement>; still?: BrowserStill } {
  const slotRef = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<BrowserStill & { tabId?: string }>();
  const tabId = useRef(shownTabId);
  tabId.current = shownTabId;
  const shown = shownTabId !== undefined;

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || !shown) return undefined;
    let frame = 0;
    let nextLook: ReturnType<typeof setTimeout> | undefined;
    let clearance = "";
    /** Counts covers and uncovers: a picture that came late is not the last one's. */
    let turn = 0;
    let followUntil = 0;
    let overlaid = false;
    let covered = false;
    let reported = "";
    let lingering: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const report = (box: DOMRect): void => {
      const place = { conversationId, x: box.x, y: box.y, width: box.width, height: box.height, covered };
      const next = JSON.stringify(place);
      if (next === reported) return;
      reported = next;
      void window.consensus.setBrowserSlot(place);
    };
    const cover = async (): Promise<void> => {
      const mine = ++turn;
      clearTimeout(lingering);
      const of = tabId.current;
      const picture = await window.consensus.browserStill(conversationId).catch(() => undefined);
      if (picture) {
        // Decoded first, so the page never gives way to an empty place.
        const image = new Image();
        image.src = picture.image;
        await image.decode().catch(() => undefined);
      }
      if (stopped || mine !== turn) return;
      // None while one is still in its place: that one stays.
      if (picture) setStill({ ...picture, tabId: of });
      requestAnimationFrame(() => {
        if (stopped || mine !== turn) return;
        covered = true;
        report(slot.getBoundingClientRect());
      });
    };
    const uncover = (): void => {
      turn += 1;
      covered = false;
      clearTimeout(lingering);
      lingering = setTimeout(() => setStill(undefined), STILL_LINGERS_MS);
    };
    const look = (): void => {
      frame = 0;
      const box = slot.getBoundingClientRect();
      const changed = isCovered(box) !== overlaid;
      if (changed) overlaid = !overlaid;
      if (changed && !overlaid) uncover();
      // The page is put in its place first: only there can its picture be taken.
      report(box);
      if (changed && overlaid) void cover();
      const moves = performance.now() < followUntil;
      // Set once the page rests, as it restyles the whole window; at once
      // where something is over the page: it may be a notice.
      const taken = `${Math.ceil(window.innerWidth - box.left)}px`;
      if (taken !== clearance && (overlaid || !moves)) {
        clearance = taken;
        document.documentElement.style.setProperty(NOTICE_CLEARANCE, clearance);
      }
      if (moves) {
        schedule();
        return;
      }
      // A layer may move or hide without telling.
      if (overlaid) nextLook = setTimeout(schedule, COVERED_LOOK_MS);
    };
    const schedule = (): void => {
      clearTimeout(nextLook);
      if (!frame) frame = requestAnimationFrame(look);
    };
    const follow = (): void => {
      followUntil = performance.now() + FOLLOW_MS;
      schedule();
    };

    const resized = new ResizeObserver(follow);
    resized.observe(slot);
    const redrawn = new MutationObserver(schedule);
    redrawn.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", follow);
    document.addEventListener("transitionrun", follow, true);
    document.addEventListener("animationstart", follow, true);
    follow();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(lingering);
      clearTimeout(nextLook);
      document.documentElement.style.removeProperty(NOTICE_CLEARANCE);
      resized.disconnect();
      redrawn.disconnect();
      window.removeEventListener("resize", follow);
      document.removeEventListener("transitionrun", follow, true);
      document.removeEventListener("animationstart", follow, true);
      setStill(undefined);
      void window.consensus.setBrowserSlot(undefined);
    };
  }, [conversationId, shown]);

  // Another tab came to the front under a menu: its page looks otherwise.
  return { slotRef, still: still?.tabId === shownTabId ? still : undefined };
}
