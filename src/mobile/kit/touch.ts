import { useEffect, useLayoutEffect, useRef, type RefObject, type TouchEvent } from "react";

/** How far a finger may stray and still mean the place it landed on. */
const PLAY_PX = 10;
/** Less than this down is a tap that trembled. iOS begins to scroll at 10. */
const TREMBLE_PX = 4;
const HOLD_MS = 500;
const REFRESH_PX = 56;
const FURTHEST_PULL_PX = 84;

/**
 * A press of half a second, or a right click, for what a tap does not do.
 * Lifting the finger presses nothing, neither here nor on what has opened.
 */
export const useLongPress = (onHold: () => void) => {
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout>; held: boolean }>();
  const end = (): boolean => {
    const held = press.current?.held ?? false;
    clearTimeout(press.current?.timer);
    press.current = undefined;
    return held;
  };
  useEffect(() => () => clearTimeout(press.current?.timer), []);
  return {
    onTouchStart: ({ touches }: TouchEvent): void => {
      end();
      const finger = touches[0]!;
      if (touches.length > 1) return;
      const timer = setTimeout(() => {
        press.current!.held = true;
        onHold();
      }, HOLD_MS);
      press.current = { x: finger.clientX, y: finger.clientY, timer, held: false };
    },
    onTouchMove: ({ touches }: TouchEvent): void => {
      const { current } = press;
      const finger = touches[0]!;
      if (current && !current.held && Math.hypot(finger.clientX - current.x, finger.clientY - current.y) > PLAY_PX) end();
    },
    onTouchEnd: (event: TouchEvent): void => { if (end()) event.preventDefault(); },
    onTouchCancel: (): void => { end(); },
    onContextMenu: (event: React.MouseEvent): void => {
      event.preventDefault();
      // Android sends it for the same press the timer counts.
      if (!press.current) onHold();
    }
  };
};

interface DownDrag {
  /** Whether a finger there may drag at all. */
  startsOn?: (target: Element) => boolean;
  onDrag: (distance: number) => void;
  /** With 0 when the finger turned out to do something else. */
  onRelease: (distance: number) => void;
}

/** A list that fits is a pixel taller than its box (page.css). */
export const isAtTop = (scroller: Element): boolean => scroller.scrollTop <= 1;

/** Nothing is left to scroll above the finger. In a field it moves the caret. */
const startsDrag = (target: Element, dragged: Element): boolean => {
  if (target.closest("textarea, input")) return false;
  for (let at = target; at !== dragged; at = at.parentElement!) if (!isAtTop(at)) return false;
  return isAtTop(dragged);
};

/**
 * A finger that pulls `dragged` down: a sheet to close it, a list to read it
 * anew. Once it does, the browser scrolls nothing for this finger, also when it
 * goes back up. Only a listener of our own can keep it from that: React's are
 * passive.
 */
export const useDownDrag = (dragged: RefObject<HTMLElement>, drag: DownDrag | undefined): void => {
  const latest = useRef(drag);
  // The last one stays: it puts back what is pulled when a refresh begins under the finger.
  useLayoutEffect(() => { if (drag) latest.current = drag; });
  const isOn = drag !== undefined;
  useEffect(() => {
    const element = dragged.current;
    if (!element || !isOn) return;
    let finger: { x: number; y: number; distance: number | undefined } | undefined;
    const release = (distance: number): void => {
      if (finger?.distance !== undefined) latest.current?.onRelease(distance);
      finger = undefined;
    };
    const stop = new AbortController();
    const { signal } = stop;
    element.addEventListener("touchstart", ({ target, touches }) => {
      release(0);
      const { clientX: x, clientY: y } = touches[0]!;
      if (touches.length === 1 && latest.current?.startsOn?.(target as Element) !== false) finger = { x, y, distance: undefined };
    }, { passive: true, signal });
    element.addEventListener("touchmove", (event) => {
      if (!finger) return;
      const touch = event.touches[0]!;
      const down = touch.clientY - finger.y;
      // Held long enough, the finger has opened something over it.
      if (element.closest("[inert]")) return release(0);
      if (finger.distance === undefined) {
        const aside = Math.abs(touch.clientX - finger.x);
        if (aside > Math.max(PLAY_PX, down) || !startsDrag(event.target as Element, element)) return release(0);
        if (down < TREMBLE_PX) return;
      }
      if (event.cancelable) event.preventDefault();
      finger.distance = Math.max(0, down);
      latest.current?.onDrag(finger.distance);
    }, { passive: false, signal });
    element.addEventListener("touchend", () => release(finger?.distance ?? 0), { signal });
    element.addEventListener("touchcancel", () => release(0), { signal });
    return () => {
      if (element.isConnected) release(0);
      stop.abort();
    };
  }, [dragged, isOn]);
};

/** Puts an element where the finger has pulled it; at 0 it goes back by its own `transition` of `translate`. */
export const pullTo = (element: HTMLElement, distance: number): void => {
  element.style.transition = distance > 0 ? "none" : "";
  element.style.translate = distance > 0 ? `0 ${distance}px` : "";
};

/** How far it stands from its place now, also on its way back. */
export const pulledBy = (element: HTMLElement): number => Number.parseFloat(getComputedStyle(element).translate.split(" ")[1] ?? "0");

/** Pulling a list down from its very top reads it anew. `content` moves with the finger, and is `data-armed` once letting go would do it. */
export const usePull = (scroller: RefObject<HTMLElement>, content: RefObject<HTMLElement>, onRefresh: (() => void) | undefined): void =>
  useDownDrag(scroller, onRefresh && {
    onDrag: (distance) => {
      pullTo(content.current!, Math.min(FURTHEST_PULL_PX, distance));
      content.current!.toggleAttribute("data-armed", distance >= REFRESH_PX);
    },
    onRelease: (distance) => {
      pullTo(content.current!, 0);
      if (distance >= REFRESH_PX) onRefresh();
    }
  });
