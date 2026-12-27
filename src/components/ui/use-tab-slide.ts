import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * The raised ground of a segmented control slides to the tab that was chosen
 * (ui-controls.css): measured once per choice, moved by transform only. The
 * control as it first appears does not slide.
 */
export function useTabSlide<T extends HTMLElement>(selected: string): RefObject<T> {
  const ref = useRef<T>(null);
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const track = ref.current;
    if (!track) return;
    const next = track.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"]');
    const from = last.current;
    last.current = next;
    if (!next || !from || from === next || !next.offsetWidth) return;
    track.style.setProperty("--ui-tab-from-x", `${from.offsetLeft - next.offsetLeft}px`);
    track.style.setProperty("--ui-tab-from-scale", String(from.offsetWidth / next.offsetWidth));
    track.dataset.slides = "true";
  }, [selected]);
  return ref;
}
