import { useLayoutEffect, type RefObject } from "react";

import { scrollerOf } from "./use-paper-search";

/** A line that comes over the text or goes moves nothing of what is read; only at its very start the text goes down. */
export function useTextStays(over: RefObject<HTMLElement>, area: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    let height = 0;
    const follow = (now: number): void => {
      const scroller = now === height ? undefined : scrollerOf(area.current);
      if (scroller?.scrollTop) scroller.scrollTop += now - height;
      height = now;
    };
    const line = over.current!;
    follow(line.offsetHeight);
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => follow(line.offsetHeight));
    sizes?.observe(line);
    return () => {
      sizes?.disconnect();
      follow(0);
    };
  }, [over, area]);
}
