import { useCallback, useEffect, useRef, type RefObject } from "react";

export interface SpaceAroundRows {
  paddingTop: number;
  /** The scroller's own padding plus whatever it holds besides the rows. */
  around: number;
}

/**
 * The timeline scroller's padding and what it holds besides the rows (the
 * pending approval slot), kept by a ResizeObserver and read once before it
 * reports: reading them while rendering forced a style and layout pass.
 */
export function useSpaceAroundRows(timelineRef: RefObject<HTMLDivElement>): (timeline: HTMLElement) => SpaceAroundRows {
  const spaceRef = useRef<SpaceAroundRows | undefined>();
  useEffect(() => {
    const element = timelineRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    // Content-box changes of the scroller include a change of its padding.
    const observer = new ResizeObserver(() => {
      spaceRef.current = readSpaceAroundRows(element);
    });
    observer.observe(element);
    for (const child of Array.from(element.children).slice(1)) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [timelineRef]);
  return useCallback((timeline: HTMLElement) => (spaceRef.current ??= readSpaceAroundRows(timeline)), []);
}

// The rows container is the scroller's first child (chat-conversation-timeline.tsx).
function readSpaceAroundRows(timeline: HTMLElement): SpaceAroundRows {
  const style = window.getComputedStyle(timeline);
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  let around = paddingTop + (Number.parseFloat(style.paddingBottom) || 0);
  for (const child of Array.from(timeline.children).slice(1)) {
    around += (child as HTMLElement).offsetHeight;
  }
  return { paddingTop, around };
}
