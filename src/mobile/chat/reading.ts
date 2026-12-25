import { typedField } from "../kit/typing";

/** So near the end she is at it. More would throw a reader who has scrolled up a little back down. */
const AT_END_PX = 8;
/** From here on the way back to the end is offered. */
const AWAY_PX = 80;
/** A message she came for stands so far below the header. */
const LANDING_PX = 8;
/** Around what she types in, as kit/typing.ts leaves. */
const TYPING_PX = 8;
/** A list that has not moved for so long is at rest. */
const REST_MS = 120;

/**
 * Where she reads: at the end, or at a row, which stays so far below the upper
 * edge. `for`: not where she scrolled to, but the message she came for, until
 * she touches the list, or the one she types in, for as long as she does.
 */
type Place = { at: "end" } | { at: "row"; row: HTMLElement; top: number; for?: "landing" | "typing" };

export interface Reading {
  /** After every change of what stands in the list or of its height: puts her back where she reads. */
  keep(): void;
  toEnd(glide?: boolean): void;
  land(row: HTMLElement): void;
  stop(): void;
}

/**
 * The one rule of a chat's scrolling. At the end she stays at the end, and only
 * her own scrolling leaves it: a tap does not. Elsewhere the first row she sees
 * stays where it is, whatever comes, goes or grows around it. The one she types
 * in stands whole above the keyboard, its buttons too; where the room is too low
 * for that, its field.
 *
 * Nothing is written while a finger or its momentum moves the list: iOS ends a
 * flick at the smallest write (lists/iphone.md). What came above her meanwhile
 * is held back by a margin and paid in one write at rest.
 */
export const followReading = (list: HTMLElement, rows: HTMLElement, on: { away(isAway: boolean): void; touch(): void }): Reading => {
  let place: Place = { at: "end" };
  /** The last position the list was seen at. */
  let known = 0;
  let owed = 0;
  let isTouched = false;
  let isGliding = false;
  let moving: ReturnType<typeof setTimeout> | undefined;

  const topOf = (row: Element): number => row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const left = (): number => list.scrollHeight - list.clientHeight - list.scrollTop;
  const write = (by: number): void => { list.scrollTop += by; };

  const firstSeen = (): HTMLElement | undefined => {
    const { children } = rows;
    let from = 0;
    let to = children.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (children[middle]!.getBoundingClientRect().bottom - list.getBoundingClientRect().top > 0) to = middle;
      else from = middle + 1;
    }
    return children[from] as HTMLElement | undefined;
  };
  const rowTypedIn = (): HTMLElement | undefined => {
    const field = typedField();
    return field && rows.contains(field) ? [...rows.children].find((row): row is HTMLElement => row.contains(field)) : undefined;
  };
  const placeNow = (): Place => {
    const typed = rowTypedIn();
    if (typed) return { at: "row", row: typed, top: topOf(typed), for: "typing" };
    const row = left() > AT_END_PX ? firstSeen() : undefined;
    return row ? { at: "row", row, top: topOf(row) } : { at: "end" };
  };
  const goalOf = ({ row, top, for: what }: Extract<Place, { at: "row" }>): number => {
    const field = what === "typing" ? typedField()?.getBoundingClientRect() : undefined;
    if (!field) return top;
    const room = list.clientHeight;
    const above = row.getBoundingClientRect().top;
    const lowest = field.height + 2 * TYPING_PX <= room ? TYPING_PX - (field.top - above) : room - (field.bottom - above);
    return Math.min(top, Math.max(room - row.offsetHeight - TYPING_PX, lowest));
  };
  const tellAway = (): void => on.away(place.at === "row" && place.for !== "typing" && left() > AWAY_PX);

  const keep = (): void => {
    const isMoving = isTouched || moving !== undefined;
    if (place.at === "row") {
      const isOver = !place.row.isConnected || (place.for === "typing" && place.row !== rowTypedIn());
      // What stood below her may have gone: then she is at the end.
      if (isOver || (!place.for && !isMoving && left() <= AT_END_PX)) place = placeNow();
    }
    const by = place.at === "end" ? left() : topOf(place.row) - goalOf(place);
    if (Math.abs(by) >= 1) {
      if (!isMoving) write(by);
      else if (place.at === "row") {
        owed += by;
        rows.style.marginTop = `${-owed}px`;
      }
    }
    if (!isMoving) known = list.scrollTop;
    tellAway();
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
    // The echo of a write of ours says nothing of her, nor one that the list's own height brought: the rows may have grown since.
    const isStill = Math.abs(list.scrollTop - known) < 1;
    if (isStill && moving === undefined) return;
    move(REST_MS);
    if (isStill || isGliding) return;
    known = list.scrollTop;
    place = placeNow();
    tellAway();
  });
  listen("touchstart wheel pointerdown", (event) => {
    if (event.type === "touchstart") isTouched = true;
    isGliding = false;
    if (place.at === "row" && place.for) place = placeNow();
    on.touch();
  });
  listen("touchend touchcancel", (event) => {
    isTouched = (event as TouchEvent).touches.length > 0;
    if (!isTouched && moving === undefined) rest();
  });
  listen("focusin focusout", () => { place = placeNow(); });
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
      place = { at: "row", row, top: LANDING_PX, for: "landing" };
      keep();
    },
    stop: () => {
      clearTimeout(moving);
      heard.abort();
      sizes.disconnect();
    }
  };
};
