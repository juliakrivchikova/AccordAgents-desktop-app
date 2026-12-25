import { typedField } from "../app/usable-height";

/** So near the end she is at it. More would throw a reader who has scrolled up a little back down. */
const AT_END_PX = 8;
/** From here on the way back to the end is offered. */
const AWAY_PX = 80;
/** A message she came for stands so far below the header. */
const LANDING_PX = 8;
/** A list that has not moved for so long is at rest. */
const REST_MS = 120;

/** Where she reads: at the end, or at a row, which stays so far below the upper edge. */
type Place = { at: "end" } | { at: "row"; row: Element; top: number };

export interface Reading {
  /** After every change of what stands in the list or of its height: puts her back where she reads. */
  keep(): void;
  toEnd(glide?: boolean): void;
  land(row: Element): void;
  stop(): void;
}

/**
 * The one rule of a chat's scrolling. At the end she stays at the end, and only
 * her own scrolling leaves it: a tap does not. Elsewhere the first row she sees
 * stays where it is, whatever comes, goes or grows around it.
 *
 * Nothing is written while a finger or its momentum moves the list: iOS ends a
 * flick at the smallest write (lists/iphone.md). What came above her meanwhile
 * is held back by a margin and paid in one write at rest.
 */
export const followReading = (list: HTMLElement, rows: HTMLElement, on: { away(isAway: boolean): void; touch(): void }): Reading => {
  let place: Place = { at: "end" };
  let known = 0;
  let owed = 0;
  let isTouched = false;
  let isGliding = false;
  let moving: ReturnType<typeof setTimeout> | undefined;

  const topOf = (row: Element): number => row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const left = (): number => list.scrollHeight - list.clientHeight - list.scrollTop;
  const write = (by: number): void => { list.scrollTop += by; };

  const firstSeen = (): Element | undefined => {
    const { children } = rows;
    let from = 0;
    let to = children.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (children[middle]!.getBoundingClientRect().bottom - list.getBoundingClientRect().top > 0) to = middle;
      else from = middle + 1;
    }
    return children[from];
  };
  const placeNow = (): Place => {
    // What she types in stays under her finger, also at the end.
    const typed = typedField();
    const row = typed && rows.contains(typed) ? [...rows.children].find((child) => child.contains(typed)) : left() > AT_END_PX ? firstSeen() : undefined;
    return row ? { at: "row", row, top: topOf(row) } : { at: "end" };
  };

  const keep = (): void => {
    if (place.at === "row" && !place.row.isConnected) place = placeNow();
    const by = place.at === "end" ? left() : topOf(place.row) - place.top;
    const isMoving = isTouched || moving !== undefined;
    if (Math.abs(by) >= 1) {
      if (!isMoving) write(by);
      else if (place.at === "row") {
        owed += by;
        rows.style.marginTop = `${-owed}px`;
      }
    }
    if (!isMoving) known = list.scrollTop;
    on.away(place.at === "row" && left() > AWAY_PX);
  };
  const rest = (): void => {
    moving = undefined;
    if (isTouched) return;
    isGliding = false;
    if (owed) {
      const by = owed;
      owed = 0;
      rows.style.marginTop = "";
      write(by);
    }
    keep();
  };
  const move = (forMs: number): void => {
    clearTimeout(moving);
    moving = setTimeout(rest, forMs);
  };

  const heard = new AbortController();
  const listen = (names: string, hear: (event: Event) => void): void => {
    for (const name of names.split(" ")) list.addEventListener(name, hear, { passive: true, signal: heard.signal });
  };
  listen("scroll", () => {
    // The echo of a write of ours says nothing of her.
    if (moving === undefined && Math.abs(list.scrollTop - known) < 1) return;
    move(REST_MS);
    if (isGliding) return;
    place = placeNow();
    on.away(place.at === "row" && left() > AWAY_PX);
  });
  listen("touchstart wheel pointerdown", (event) => {
    if (event.type === "touchstart") isTouched = true;
    isGliding = false;
    on.touch();
  });
  listen("touchend touchcancel", (event) => {
    isTouched = (event as TouchEvent).touches.length > 0;
    if (!isTouched && moving === undefined) rest();
  });
  listen("focusin", () => { place = placeNow(); });
  listen("focusout", () => {
    if (left() <= AWAY_PX) place = { at: "end" };
  });
  // Rows also grow without the list being drawn, and the keyboard takes its height.
  const sizes = new ResizeObserver(keep);
  sizes.observe(list);
  sizes.observe(rows);

  return {
    keep,
    toEnd: (glide = false) => {
      place = { at: "end" };
      if (glide && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        isGliding = true;
        move(2 * REST_MS);
        list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
      } else {
        clearTimeout(moving);
        rest();
      }
    },
    land: (row) => {
      place = { at: "row", row, top: LANDING_PX };
      keep();
    },
    stop: () => {
      clearTimeout(moving);
      heard.abort();
      sizes.disconnect();
    }
  };
};
