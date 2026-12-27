import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Keeps an element mounted while it leaves: `mounted` stays true after
 * `present` turns false until the element's `data-state="closed"` animation
 * (motion.css) has ended. The state the User acts on changes at once; only
 * the picture lingers. Without such an animation it goes at once.
 * Radix components bring their own; this is for what is not one.
 * `moved`: `present` has changed since the element's owner appeared, so what
 * was there from the start does not play an entrance.
 */
export function usePresence<T extends HTMLElement>(present: boolean): { mounted: boolean; moved: boolean; ref: RefObject<T> } {
  const ref = useRef<T>(null);
  const [state, setState] = useState({ present, leaving: false, moved: false });
  if (state.present !== present) setState({ present, leaving: !present, moved: true });
  const { leaving } = state;
  useLayoutEffect(() => {
    if (!leaving) return undefined;
    const node = ref.current;
    const gone = (): void => setState({ present: false, leaving: false, moved: true });
    const animation = node ? animationNameOf(node) : undefined;
    if (!node || !animation) {
      gone();
      return undefined;
    }
    // Closed while still entering, the entrance's own cancel comes here too.
    const onEnd = (event: AnimationEvent): void => {
      if (event.target === node && animation.includes(event.animationName)) gone();
    };
    node.addEventListener("animationend", onEnd);
    // A parent was hidden while it was leaving.
    node.addEventListener("animationcancel", onEnd);
    return () => {
      node.removeEventListener("animationend", onEnd);
      node.removeEventListener("animationcancel", onEnd);
    };
  }, [leaving]);
  return { mounted: present || leaving, moved: state.moved, ref };
}

function animationNameOf(node: HTMLElement): string | undefined {
  // A test renderer's nodes are no elements.
  if (typeof HTMLElement !== "function" || !(node instanceof HTMLElement)) return undefined;
  const name = getComputedStyle(node).animationName;
  return name && name !== "none" ? name : undefined;
}
