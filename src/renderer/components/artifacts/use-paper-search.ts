import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { OPEN_DIALOG_SELECTOR } from "../../app/chat-search-shortcut";
import { pressesCommandLetter } from "../../lib/pressed-letter";
import { cancelTrailingFrames, createTrailingFrames, runInNextFrames } from "../../lib/trailing-frames";
import { drawnText, hitsIn, rangesOf, readPaper } from "./paper-hits";

/** Their colours are in search.css. */
const [ALL, CURRENT] = ["paper-hit", "paper-hit-current"];
const EDITOR = "#artifact-revise-content";
/** Nearer than this to an edge of the text a hit is hard to see. */
const EDGE = 24;

function mark(hits: readonly Range[], current: Range | undefined): void {
  const all = new Highlight();
  for (const hit of hits) all.add(hit);
  const one = new Highlight(...(current ? [current] : []));
  one.priority = 1;
  CSS.highlights.set(ALL, all);
  CSS.highlights.set(CURRENT, one);
}

function unmark(): void {
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(CURRENT);
}

const scrolls = (overflow: string): boolean => /auto|scroll/.test(overflow);

/** What scrolls an open paper's text. */
export function scrollerOf(panel: Element | null): Element | undefined {
  let box: Element | null | undefined = readPaper(panel);
  while (box && box !== panel && !(scrolls(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
  return box && box !== panel ? box : undefined;
}

/** Moves what scrolls around a hit (the paper, a wide table in it) only when the hit is not in sight. */
function bringIntoView(hit: Range, panel: Element): void {
  for (let box = hit.startContainer.parentElement; box && box !== panel; box = box.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(box);
    const [at, view] = [hit.getBoundingClientRect(), box.getBoundingClientRect()];
    if (scrolls(overflowY) && (at.top < view.top + EDGE || at.bottom > view.bottom - EDGE)) box.scrollTop += at.top - view.top - box.clientHeight / 2;
    if (scrolls(overflowX) && (at.left < view.left || at.right > view.right)) box.scrollLeft += at.left - view.left - box.clientWidth / 2;
  }
}

export interface PaperSearch {
  isOpen: boolean;
  query: string;
  setQuery: (query: string) => void;
  /** `at`: the current one of `count`, from 0. */
  found: { count: number; at: number };
  step: (by: 1 | -1) => void;
  close: () => void;
  bar: RefObject<HTMLDivElement>;
  field: RefObject<HTMLInputElement>;
}

/** ⌘F (Ctrl+F) finds words in the paper open in `panel`. The hits are marked
 *  over what is drawn (CSS highlights): the text itself is not drawn again,
 *  and a new version or an opened card is searched as it comes. */
export function usePaperSearch(panel: RefObject<HTMLElement>): PaperSearch {
  const [isOpen, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState({ count: 0, at: 0 });
  const bar = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const hits = useRef<readonly Range[]>([]);
  const current = useRef<Range>();
  /** The text went to come back: another version, its changes. */
  const isAwaited = useRef(false);
  const cameFrom = useRef<Element | null>(null);

  const go = (at: number): void => {
    current.current = hits.current[at];
    mark(hits.current, current.current);
    setFound({ count: hits.current.length, at });
  };
  const show = (): void => { if (current.current && panel.current) bringIntoView(current.current, panel.current); };
  const look = (): void => {
    const root = readPaper(panel.current);
    if (!root) {
      // In its editor the text is not read; otherwise another version of it is on its way.
      if (panel.current?.querySelector(EDITOR)) return setOpen(false);
      [hits.current, current.current, isAwaited.current] = [[], undefined, true];
      return go(0);
    }
    const drawn = drawnText(root);
    hits.current = rangesOf(drawn, hitsIn(drawn.text, query));
    // On from where the last one was, or from the top of what is on screen.
    const before = current.current;
    const top = (scrollerOf(panel.current) ?? root).getBoundingClientRect().top;
    const next = hits.current.findIndex((hit) => (before ? hit.compareBoundaryPoints(Range.START_TO_START, before) >= 0 : hit.getBoundingClientRect().bottom > top));
    go(Math.max(0, next));
    if (isAwaited.current) show();
    isAwaited.current = false;
  };
  const latestLook = useRef(look);
  latestLook.current = look;

  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || !pressesCommandLetter(event, "f")) return;
      const { current: shown } = panel;
      if (!shown?.checkVisibility() || !readPaper(shown) || document.querySelector(OPEN_DIALOG_SELECTOR)) return;
      event.preventDefault();
      if (!bar.current) cameFrom.current = document.activeElement;
      setOpen(true);
      field.current?.focus();
      field.current?.select();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [panel]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    field.current?.focus();
    field.current?.select();
    // The bar takes its room from the top of the text: what is read under it stays in its place.
    // Only at the very start the text goes down, or its title would be under the bar.
    const scroller = scrollerOf(panel.current);
    if (scroller?.scrollTop) scroller.scrollTop += bar.current?.offsetHeight ?? 0;
  }, [isOpen, panel]);

  useEffect(() => {
    if (!isOpen) return;
    latestLook.current();
    show();
  }, [isOpen, query]);

  useEffect(() => {
    const { current: shown } = panel;
    if (!isOpen || !shown) return;
    const frames = createTrailingFrames();
    const changes = new MutationObserver((records) => {
      if (records.some(({ target }) => !bar.current?.contains(target))) runInNextFrames(frames, () => latestLook.current(), 1);
    });
    changes.observe(shown, { childList: true, subtree: true, characterData: true });
    return () => {
      changes.disconnect();
      cancelTrailingFrames(frames);
      hits.current = [];
      current.current = undefined;
      unmark();
    };
  }, [isOpen, panel]);

  return {
    isOpen, query, setQuery, found, bar, field,
    step: (by) => {
      const { length: count } = hits.current;
      if (!count) return;
      go((found.at + by + count) % count);
      show();
    },
    close: () => {
      // Before the bar goes: at the very end of the text there is nowhere to scroll without it.
      const scroller = scrollerOf(panel.current);
      if (scroller) scroller.scrollTop -= bar.current?.offsetHeight ?? 0;
      setOpen(false);
      if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus({ preventScroll: true });
    }
  };
}
