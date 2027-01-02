import type { ReadingPlace } from "../../../shared/types";
import { foldedPieceOf } from "./folded-piece";
import { scrollerOf } from "./use-paper-search";

/** The words of a paper's own text, each with its place; not those of another text beside it. */
const WORDS = ".artifact-text [data-at]:not([data-apart] *)";

const wordsIn = (area: Element): HTMLElement[] => [...area.querySelectorAll<HTMLElement>(WORDS)];
const boxOf = (words: HTMLElement): DOMRect => (foldedPieceOf(words) ?? words).getBoundingClientRect();

/** Where the User is in the text open in `area`: the first words in sight, and how far under the edge they stand. None at its very start. */
export function readingPlaceIn(area: Element | null): ReadingPlace | undefined {
  const scroller = scrollerOf(area);
  if (!area || !scroller?.scrollTop) return undefined;
  const { top } = scroller.getBoundingClientRect();
  const first = wordsIn(area).find((words) => boxOf(words).bottom > top);
  return first && { at: Number(first.dataset.at), top: Math.round(boxOf(first).top - top) };
}

/** Brings that place where it was; the nearest words before it, where its own are gone. False while there is no text. */
export function goToPlace(area: Element | null, { at, top }: ReadingPlace): boolean {
  const words = area ? wordsIn(area).filter((one) => Number(one.dataset.at) <= at).at(-1) : undefined;
  const scroller = scrollerOf(area);
  if (!words) return false;
  if (scroller) scroller.scrollTop += boxOf(words).top - scroller.getBoundingClientRect().top - top;
  return true;
}
