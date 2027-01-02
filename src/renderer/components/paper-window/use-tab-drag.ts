import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import type { PaperTabsChange, PaperWindowState, ReadingPlace } from "../../../shared/types";

/** A press that moved this far is a drag. */
const SLOP = 4;
/** So far over or under the row the tab is taken out of it. */
const OUT = 18;

interface Drag {
  artifactId: string;
  start: { x: number; y: number };
  /** Of each tab as the drag began, from left to right. */
  boxes: readonly { artifactId: string; left: number; width: number }[];
  /** Where in a window the pointer holds it once it is one. */
  grip: { x: number; y: number };
  isOut: boolean;
}

/** How a drag within the row is drawn: the tab goes with the pointer, the others make room for it. */
export interface HeldTab {
  artifactId: string;
  by: number;
  index: number;
}

const tabOf = ({ target }: Event): string | undefined => (target as Element).closest<HTMLElement>("[data-paper-tab]")?.dataset.paperTab;

const leftOf = (boxes: Drag["boxes"]): number => boxes[0]?.left ?? 0;

/** Where among these tabs the pointer stands. */
const indexAt = (boxes: readonly { left: number; width: number }[], x: number): number => boxes.filter(({ left, width }) => left + width / 2 < x).length;

interface TabDragArgs {
  state: PaperWindowState | undefined;
  row: RefObject<HTMLElement>;
  change: (change: PaperTabsChange) => void;
  /** Where a paper is read now: its text stands there in the other window too. */
  placeOf: (artifactId: string) => ReadingPlace | undefined;
}

/**
 * The tabs by the mouse: along the row they change places; taken out of it, a
 * tab is a window at once, which goes with the pointer, and over the row of
 * another window it shows where it would stand there. Escape puts it back.
 * The row that the press began in hears of the pointer all the while. It
 * listens by itself: what is in a tab is drawn by its paper (a portal), and
 * React tells the paper of what is pressed there.
 */
export function useTabDrag({ state, row, change, placeOf }: TabDragArgs) {
  const drag = useRef<Drag>();
  const [held, setHeld] = useState<HeldTab>();

  const boxesIn = (): Drag["boxes"] => [...row.current?.querySelectorAll<HTMLElement>("[data-paper-tab]") ?? []].map((tab) => {
    const { left, width } = tab.getBoundingClientRect();
    return { artifactId: tab.dataset.paperTab!, left, width };
  });
  const end = (how: "drop" | "cancel"): void => {
    const { current } = drag;
    drag.current = undefined;
    if (!current) return;
    if (current.isOut) change({ type: how });
    else if (how === "drop" && held && held.index !== current.boxes.findIndex(({ artifactId }) => artifactId === held.artifactId)) return change({ type: "order", artifactId: held.artifactId, index: held.index });
    setHeld(undefined);
  };
  const ending = useRef(end);
  ending.current = end;

  // Drawn in its new place, it is held no more.
  const order = state?.tabs.map(({ artifactId }) => artifactId).join();
  useLayoutEffect(() => { if (!drag.current) setHeld(undefined); }, [order]);
  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      ending.current("cancel");
    };
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, []);

  // The one held over this row from another window: where it would stand.
  const over = state?.over?.x;
  const overIndex = over === undefined ? undefined : indexAt(boxesIn(), over);
  useEffect(() => { if (overIndex !== undefined) change({ type: "over", index: overIndex }); }, [overIndex, change]);

  const onPointerDown = (event: PointerEvent): void => {
    const artifactId = tabOf(event);
    if (!artifactId || event.button !== 0 || (event.target as Element).closest("[data-tab-close]")) return;
    change({ type: "select", artifactId });
    const boxes = boxesIn();
    const own = boxes.find((box) => box.artifactId === artifactId);
    if (!own) return;
    drag.current = {
      artifactId, boxes, start: { x: event.clientX, y: event.clientY }, isOut: false,
      // Alone in a window a tab stands where the first one does.
      grip: { x: boxes.length > 1 ? leftOf(boxes) + event.clientX - own.left : event.clientX, y: event.clientY }
    };
  };
  const onPointerMove = (event: PointerEvent): void => {
    const { current } = drag;
    if (!current) return;
    const by = event.clientX - current.start.x;
    const isMoved = Math.hypot(by, event.clientY - current.start.y) > SLOP;
    if (!current.isOut && !held && !isMoved) return;
    if (!row.current!.hasPointerCapture(event.pointerId)) row.current!.setPointerCapture(event.pointerId);
    const { top, bottom } = row.current!.getBoundingClientRect();
    const isLeaving = !current.isOut && (current.boxes.length === 1 || event.clientY < top - OUT || event.clientY > bottom + OUT);
    if (isLeaving || current.isOut) {
      const { artifactId, grip } = current;
      current.isOut = true;
      setHeld(undefined);
      // The browser says it once a frame.
      return change({ type: "drag", artifactId, x: event.screenX, y: event.screenY, grip, ...(isLeaving ? { place: placeOf(artifactId) } : {}) });
    }
    const own = current.boxes.find(({ artifactId }) => artifactId === current.artifactId)!;
    const [first, end] = [current.boxes[0]!, current.boxes.at(-1)!];
    const kept = Math.min(Math.max(by, first.left - own.left), end.left + end.width - own.left - own.width);
    setHeld({ artifactId: current.artifactId, by: kept, index: indexAt(current.boxes.filter((box) => box !== own), own.left + kept + own.width / 2) });
  };
  /** How far a tab stands from its place while one is held. */
  const shiftOf = (artifactId: string): number => {
    const { current } = drag;
    if (!held || !current) return 0;
    if (artifactId === held.artifactId) return held.by;
    const from = current.boxes.findIndex((box) => box.artifactId === held.artifactId);
    const at = current.boxes.findIndex((box) => box.artifactId === artifactId);
    const [one, next] = [current.boxes[0], current.boxes[1]];
    const width = (current.boxes[from]?.width ?? 0) + (one && next ? next.left - one.left - one.width : 0);
    return at > from && at <= held.index ? -width : at < from && at >= held.index ? width : 0;
  };
  const onAuxClick = (event: MouseEvent): void => {
    const artifactId = event.button === 1 ? tabOf(event) : undefined;
    if (artifactId) change({ type: "close", artifactId });
  };
  const handlers = useRef({ onPointerDown, onPointerMove, onAuxClick });
  handlers.current = { onPointerDown, onPointerMove, onAuxClick };
  useEffect(() => {
    const { current } = row;
    if (!current) return undefined;
    const listening = new AbortController();
    const { signal } = listening;
    current.addEventListener("pointerdown", (event) => handlers.current.onPointerDown(event), { signal });
    current.addEventListener("auxclick", (event) => handlers.current.onAuxClick(event), { signal });
    // A quick one is out of the row before it is known for a drag, which then has the pointer wherever it goes.
    window.addEventListener("pointermove", (event) => handlers.current.onPointerMove(event), { signal });
    window.addEventListener("pointerup", () => ending.current("drop"), { signal });
    window.addEventListener("pointercancel", () => ending.current("cancel"), { signal });
    return () => listening.abort();
  }, [row]);
  return { held, overIndex, shiftOf };
}
