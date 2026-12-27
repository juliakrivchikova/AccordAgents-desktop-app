import { pulledBy } from "../kit/touch";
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

/** Something in the list that stays so far below the upper edge. */
interface Mark {
  part: Element;
  top: number;
}

/**
 * Where she reads: at the end, or at a row. `marks`: that row last, and before
 * it what of it stands at the upper edge, the smallest first: a turn that ends
 * takes away some of its parts, and what is left of them holds her place.
 * `for`: not where she scrolled to, but the message she came for, until she
 * touches the list, or the one she types in, for as long as she does.
 */
type Place = { at: "end" } | { at: "row"; marks: readonly Mark[]; for?: "landing" | "typing" };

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
  /** How far down it went then. */
  let lowest = 0;
  let owed = 0;
  let isTouched = false;
  let isGliding = false;
  let moving: ReturnType<typeof setTimeout> | undefined;

  /** A pull moves all that stands in the list and scrolls nothing. */
  const edge = (): number => list.getBoundingClientRect().top + pulledBy(rows.parentElement!);
  const topOf = (part: Element): number => part.getBoundingClientRect().top - edge();
  const furthest = (): number => list.scrollHeight - list.clientHeight;
  const left = (): number => furthest() - list.scrollTop;
  const write = (by: number): void => { list.scrollTop += by; };

  const firstSeen = ({ children }: Element): Element | undefined => {
    const upper = edge();
    let from = 0;
    let to = children.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (children[middle]!.getBoundingClientRect().bottom > upper) to = middle;
      else from = middle + 1;
    }
    return children[from];
  };
  const marksIn = (part: Element): Mark[] => {
    const top = topOf(part);
    const inner = top < 0 ? firstSeen(part) : undefined;
    return [...inner ? marksIn(inner) : [], { part, top }];
  };
  const rowTypedIn = (): Element | undefined => {
    const field = typedField();
    return field && rows.contains(field) ? [...rows.children].find((row) => row.contains(field)) : undefined;
  };
  const placeNow = (): Place => {
    const typed = rowTypedIn();
    if (typed) return { at: "row", marks: [{ part: typed, top: topOf(typed) }], for: "typing" };
    const row = left() > AT_END_PX ? firstSeen(rows) : undefined;
    return row ? { at: "row", marks: marksIn(row) } : { at: "end" };
  };
  /** Of what holds her place the smallest that still stands there. */
  const markOf = ({ marks }: Extract<Place, { at: "row" }>): Mark | undefined => marks.find(({ part }) => part.isConnected);
  const goalOf = ({ part, top }: Mark, isTypedIn: boolean): number => {
    const field = isTypedIn ? typedField()?.getBoundingClientRect() : undefined;
    if (!field) return top;
    const room = list.clientHeight;
    const { top: above, height } = part.getBoundingClientRect();
    const lowest = field.height + 2 * TYPING_PX <= room ? TYPING_PX - (field.top - above) : room - (field.bottom - above);
    return Math.min(top, Math.max(room - height - TYPING_PX, lowest));
  };
  const tellAway = (): void => on.away(place.at === "row" && place.for !== "typing" && left() > AWAY_PX);

  /** How far the list has to go to stand where she reads. */
  const strayed = (): number => {
    const mark = place.at === "row" ? markOf(place) : undefined;
    return mark ? topOf(mark.part) - goalOf(mark, place.at === "row" && place.for === "typing") : left();
  };

  const keep = (): void => {
    const isMoving = isTouched || moving !== undefined;
    if (place.at === "row") {
      const isOver = !markOf(place) || (place.for === "typing" && place.marks[0]!.part !== rowTypedIn());
      if (isOver) place = placeNow();
      // What stood below her has gone. A list that lost something above her is cut to its end as well, but not where she reads.
      else if (!place.for && !isMoving && left() - strayed() <= AT_END_PX) place = { at: "end" };
    }
    const by = strayed();
    if (Math.abs(by) >= 1) {
      if (!isMoving) write(by);
      else if (place.at === "row") {
        owed += by;
        rows.style.marginTop = `${-owed}px`;
      }
    }
    if (!isMoving) known = list.scrollTop;
    lowest = furthest();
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
    // The keyboard or an attachment has changed the room, and the browser cut the position to it before `sizes` could tell.
    if (!isTouched && moving === undefined && furthest() !== lowest) return keep();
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
      place = { at: "row", marks: [{ part: row, top: LANDING_PX }], for: "landing" };
      keep();
    },
    stop: () => {
      clearTimeout(moving);
      heard.abort();
      sizes.disconnect();
    }
  };
};
