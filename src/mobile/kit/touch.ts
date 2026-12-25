import { useEffect, useRef, type RefObject, type TouchEvent } from "react";

/** How far a finger may stray and still mean the place it landed on. */
const PLAY_PX = 10;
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
  /** Whether a finger here can drag: nothing is left to scroll above it. */
  canStart: (event: TouchEvent<HTMLElement>) => boolean;
  onDrag: (distance: number) => void;
  /** With 0 when the finger turned out to do something else. */
  onRelease: (distance: number) => void;
}

/** A finger that pulls down: a sheet to close it, a list to read it anew. */
export const useDownDrag = ({ canStart, onDrag, onRelease }: DownDrag) => {
  const finger = useRef<{ x: number; y: number; distance: number }>();
  const release = (distance: number): void => {
    if (!finger.current) return;
    finger.current = undefined;
    onRelease(distance);
  };
  return {
    onTouchStart: (event: TouchEvent<HTMLElement>): void => {
      const touch = event.touches[0]!;
      finger.current = event.touches.length === 1 && canStart(event) ? { x: touch.clientX, y: touch.clientY, distance: 0 } : undefined;
    },
    onTouchMove: (event: TouchEvent<HTMLElement>): void => {
      const drag = finger.current;
      if (!drag) return;
      const touch = event.touches[0]!;
      const down = touch.clientY - drag.y;
      const aside = Math.abs(touch.clientX - drag.x);
      if (event.touches.length > 1 || (drag.distance === 0 && (!canStart(event) || aside > Math.max(PLAY_PX, down)))) return release(0);
      drag.distance = Math.max(0, down);
      onDrag(drag.distance);
    },
    onTouchEnd: (): void => release(finger.current?.distance ?? 0),
    onTouchCancel: (): void => release(0)
  };
};

/** Pulling a list down from its very top reads it anew. `content` moves with the finger. */
export const usePull = (content: RefObject<HTMLElement>, onRefresh: (() => void) | undefined) => {
  const place = (distance: number): void => { content.current!.style.translate = distance > 0 ? `0 ${distance}px` : ""; };
  const drag = useDownDrag({
    canStart: ({ currentTarget }) => currentTarget.scrollTop <= 0,
    onDrag: (distance) => place(Math.min(FURTHEST_PULL_PX, distance)),
    onRelease: (distance) => {
      place(0);
      if (distance >= REFRESH_PX) onRefresh?.();
    }
  });
  return onRefresh ? drag : {};
};
