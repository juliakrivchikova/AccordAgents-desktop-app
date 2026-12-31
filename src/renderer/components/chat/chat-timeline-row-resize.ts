import { useEffect, type MutableRefObject, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Virtualizer } from "@tanstack/react-virtual";

/** What a row's content sends, bubbling, right after it changed its own height:
 *  a CustomEvent whose detail is when the User last pressed inside it. */
export const ROW_RESIZED = "chat-row-resized";

/**
 * Lays the rows out again in the frame that shows a row's new height. The
 * virtualizer hears of a resize from its observer, and that render comes after
 * the frame is painted: the rows around a visualization that got its height on
 * screen stood in the old places for a frame, and the chat twitched.
 */
export function useLayOutResizedRows(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  timelineRef: RefObject<HTMLDivElement>,
  lastRowInteractionAtRef: MutableRefObject<number>
): void {
  useEffect(() => {
    const timeline = timelineRef.current;
    const layOut = (event: Event): void => {
      const row = (event.target as Element).closest("[data-index]");
      if (row) {
        lastRowInteractionAtRef.current = Math.max(lastRowInteractionAtRef.current, (event as CustomEvent<number>).detail);
        flushSync(() => virtualizer.resizeItem(virtualizer.indexFromElement(row), virtualizer.options.measureElement(row, undefined, virtualizer)));
      }
    };
    timeline?.addEventListener(ROW_RESIZED, layOut);
    return () => timeline?.removeEventListener(ROW_RESIZED, layOut);
  }, [virtualizer, timelineRef, lastRowInteractionAtRef]);
}
