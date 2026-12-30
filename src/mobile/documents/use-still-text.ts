import { useLayoutEffect, type RefObject } from "react";

/**
 * What she reads stays where it is when something above it changes its
 * height: a decision that was sent folds to a line, and the strip under the
 * header goes with the last one. `blocks` holds the blocks of the text.
 */
export const useStillText = (scroller: RefObject<HTMLElement>, blocks: RefObject<HTMLElement>): void => {
  // As it stands on the screen now, before what is being drawn.
  const edge = scroller.current?.getBoundingClientRect().top ?? 0;
  const anchor = [...blocks.current?.querySelector(".markdown-text")?.children ?? []].find((block) => block.getBoundingClientRect().bottom > edge);
  const top = anchor?.getBoundingClientRect().top;
  useLayoutEffect(() => {
    if (!anchor?.isConnected || top === undefined || !scroller.current) return;
    const now = anchor.getBoundingClientRect();
    const newEdge = scroller.current.getBoundingClientRect().top;
    // Folded, it would lie above the edge with its answer unseen.
    const place = top + now.height > newEdge ? top : newEdge;
    if (now.top !== place) scroller.current.scrollTop += now.top - place;
  });
};
