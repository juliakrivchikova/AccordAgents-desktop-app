import { useEffect, useRef, useState, type RefObject } from "react";

import type { BrowserStill } from "../../../shared/browser";

/** Layers of the app drawn inside its root; the rest (menus, dialogs,
 *  tooltips) are the body's other children. */
const ROOT_LAYERS = ".app-notice-stack > *, .composer-menu, .dictation-hold-layer, [data-sonner-toast]";
/** How long after a change the page's place is followed frame by frame (a panel sliding in). */
const FOLLOW_MS = 500;
/** The page is back on screen by then, over the still that stood in for it. */
const STILL_LINGERS_MS = 200;

function layers(): Element[] {
  const portals = [...document.body.children].filter((element) => element.id !== "root").flatMap((element) => [element, ...element.children]);
  return [...portals, ...document.querySelectorAll(ROOT_LAYERS)];
}

function isCovered(slot: DOMRect): boolean {
  return layers().some((layer) => {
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
export function usePageSlot(conversationId: string, shown: boolean): { slotRef: RefObject<HTMLDivElement>; still?: BrowserStill } {
  const slotRef = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<BrowserStill>();

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || !shown) return undefined;
    let frame = 0;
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
      clearTimeout(lingering);
      const picture = await window.consensus.browserStill(conversationId).catch(() => undefined);
      if (picture) {
        // Decoded first, so the page never gives way to an empty place.
        const image = new Image();
        image.src = picture.image;
        await image.decode().catch(() => undefined);
      }
      if (stopped || !overlaid) return;
      setStill(picture);
      requestAnimationFrame(() => {
        if (stopped || !overlaid) return;
        covered = true;
        report(slot.getBoundingClientRect());
      });
    };
    const uncover = (): void => {
      covered = false;
      lingering = setTimeout(() => setStill(undefined), STILL_LINGERS_MS);
    };
    const look = (): void => {
      frame = 0;
      const box = slot.getBoundingClientRect();
      const now = isCovered(box);
      if (now !== overlaid) {
        overlaid = now;
        if (now) void cover();
        else uncover();
      }
      report(box);
      // A layer moves and closes without telling: watched while it is there.
      if (overlaid || performance.now() < followUntil) schedule();
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(look);
    };
    const follow = (): void => {
      followUntil = performance.now() + FOLLOW_MS;
      schedule();
    };

    const resized = new ResizeObserver(follow);
    resized.observe(slot);
    const changed = new MutationObserver(schedule);
    changed.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", follow);
    document.addEventListener("transitionrun", follow, true);
    document.addEventListener("animationstart", follow, true);
    follow();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(lingering);
      resized.disconnect();
      changed.disconnect();
      window.removeEventListener("resize", follow);
      document.removeEventListener("transitionrun", follow, true);
      document.removeEventListener("animationstart", follow, true);
      setStill(undefined);
      void window.consensus.setBrowserSlot(undefined);
    };
  }, [conversationId, shown]);

  return { slotRef, still };
}
