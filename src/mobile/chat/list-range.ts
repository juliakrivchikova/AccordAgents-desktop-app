/** One page of the server. */
export const PAGE_ROWS = 80;

/** The first row of a list that is drawn, or everything there is. */
export type First = { key: string; index: number } | "all";

/**
 * Where the drawn part of a list begins. A long one opens with its last page,
 * also when more is on the phone; what comes later adds to it. The first row
 * keeps its place whatever comes above it, but never leaves less than a page:
 * a message of hers may stand there before anything is read. One that went
 * away leaves its place to the next, and the row she came for is drawn too.
 */
export const firstDrawn = (keys: readonly string[], first: First | undefined, sought?: string): number => {
  const lastPage = Math.max(0, keys.length - PAGE_ROWS);
  const known = typeof first === "object" ? keys.indexOf(first.key) : -1;
  const begins = first === "all" ? 0 : Math.min(lastPage, known >= 0 ? known : first?.index ?? lastPage);
  const wanted = sought === undefined ? -1 : keys.indexOf(sought);
  return wanted < 0 ? begins : Math.min(begins, wanted);
};
