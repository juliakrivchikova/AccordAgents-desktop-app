import { useLayoutEffect, useRef, type RefObject } from "react";

interface StillTextOptions {
  /** Whether this drawing changes its height so; where nobody can tell, every one may. */
  isMoving?: boolean;
  /** How far under the edge a folded line stands that would lie above it. */
  clear?: number;
}

/** One under another, or the rows of two texts side by side (ComparedText). */
const blocksIn = (text: Element | null): Element[] => [...text?.querySelector(".compared-text, .markdown-text")?.children ?? []];

/** Of the paper's own text: words beside it stand in another one. */
const OWN_WORDS = "[data-at]:not([data-apart] *)";

const wordsOf = (block: Element): HTMLElement | undefined => block.querySelector<HTMLElement>(OWN_WORDS) ?? undefined;

/** Room under a text that became too short to be scrolled as far as it is: it goes as the User scrolls back. */
function makeRoom(box: HTMLElement): { reach: (top: number) => void; drop: () => void } {
  const { paddingTop, paddingBottom } = getComputedStyle(box);
  const [over, own] = [paddingTop, paddingBottom].map((padding) => Number.parseFloat(padding) || 0) as [number, number];
  let room = 0;
  const set = (height: number): void => {
    room = Math.max(0, height);
    box.style.paddingBottom = room ? `${own + room}px` : "";
  };
  const end = (): number => (box.lastElementChild ?? box).getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop + own;
  // `scrollHeight` has what lies over the text too: the menu of what was selected, which goes a moment later.
  const spare = (): number => Math.min(box.scrollHeight, end() + room) - box.clientHeight - box.scrollTop;
  // A pixel stays: heights are told in whole ones, and with less room than the place needs the text would move, and this be called again.
  const shrink = (): void => {
    if (room && (box.scrollTop <= 0 || spare() > 1)) set(box.scrollTop <= 0 ? 0 : room - spare() + 1);
  };
  box.addEventListener("scroll", shrink, { passive: true });
  return {
    reach: (top) => {
      const { clientHeight } = box;
      // With so much of it nothing is stretched to fill the box; with more the box itself would grow.
      set(clientHeight - over - own);
      set(top + clientHeight - end() + 1);
    },
    drop: () => {
      box.removeEventListener("scroll", shrink);
      set(0);
    }
  };
}

/**
 * What the User reads stays where it is when something above it changes its
 * height: a decision that was sent folds to a line, the strip over the text
 * goes with the last one, approved text folds. `text` holds the blocks.
 */
export const useStillText = (scroller: () => HTMLElement | null | undefined, text: RefObject<HTMLElement>, { isMoving, clear = 12 }: StillTextOptions = {}): void => {
  // As it stands on the screen now, before what is being drawn.
  const mayMove = isMoving !== false;
  const edge = (mayMove && scroller()?.getBoundingClientRect().top) || 0;
  const blocks = mayMove ? blocksIn(text.current) : [];
  const first = blocks.findIndex((block) => block.getBoundingClientRect().bottom > edge);
  const anchor = blocks[first];
  const was = anchor?.getBoundingClientRect();
  // There the text goes down under a strip that comes, or its title would be behind it.
  const isAtStart = scroller()?.scrollTop === 0;
  const wasFolded = anchor?.hasAttribute("data-folded");
  // Should it be drawn anew, or go: the block with the first words from it on, which are found again.
  const worded = blocks.slice(Math.max(0, first)).find(wordsOf);
  const [at, read, wordedWas] = [worded && wordsOf(worded)?.dataset.at, worded && wordsOf(worded)?.textContent, worded?.getBoundingClientRect()];
  const room = useRef<ReturnType<typeof makeRoom>>();
  useLayoutEffect(() => {
    const box = scroller();
    if (!anchor || !box || isAtStart) return;
    const isHere = anchor.isConnected;
    const held = isHere ? anchor : at !== undefined && blocksIn(text.current).find((block) => block.querySelector(`[data-at="${at}"]${OWN_WORDS}`)?.textContent === read);
    const before = isHere ? was : wordedWas;
    if (!held || !before) return;
    const from = before.top;
    const now = held.getBoundingClientRect();
    const newEdge = box.getBoundingClientRect().top;
    // Folded just now, it would lie above the edge with its line or its answer unseen. One that a line over the text only covers stays where it is.
    const isFolding = held.hasAttribute("data-folded") && !(isHere && wasFolded);
    const beganAbove = from < newEdge || wordsOf(held)?.dataset.at !== at;
    const place = isFolding ? (beganAbove ? newEdge + clear : from) : now.height < before.height && from + now.height <= newEdge ? newEdge : from;
    const by = now.top - place;
    if (by === 0 && !isMoving) return;
    const to = box.scrollTop + by;
    if (isMoving || to > box.scrollHeight - box.clientHeight) (room.current ??= makeRoom(box)).reach(to);
    box.scrollTop = to;
  });
  useLayoutEffect(() => () => {
    room.current?.drop();
    room.current = undefined;
  }, []);
};
