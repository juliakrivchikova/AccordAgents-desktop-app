import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

/** The card held and the column under the pointer. */
export interface CardDrag {
  taskId: string;
  over?: string;
  /** Its width where it was picked up: what is held keeps it. */
  width: number;
}

interface Press {
  pointerId: number;
  taskId: string;
  x: number;
  y: number;
  /** The card as it was picked up. */
  box: DOMRect;
}

/** How far a press goes before it is a drag, so that a click stays a click. */
const DRAG_FROM_PX = 5;
/** The strips at the board's sides that scroll it while a card is held over them. */
const SCROLL_EDGE_PX = 32;

/** The column under the pointer; in the board's gaps and at its edges, the nearest one. */
function columnAt(board: HTMLElement | null, { x, y }: { x: number; y: number }): string | undefined {
  const at = document.elementFromPoint(x, y);
  const over = at?.closest<HTMLElement>("[data-column-id]");
  if (over || at !== board || !board) return over?.dataset.columnId;
  const away = (column: Element): number => {
    const { left, right } = column.getBoundingClientRect();
    return Math.max(left - x, x - right);
  };
  return ([...board.children] as HTMLElement[]).reduce((near, column) => away(column) < away(near) ? column : near).dataset.columnId;
}

/**
 * Picking a card up and dropping it on a column, or on the column's button
 * in the strip below. The area holds the pointer while a card is held, as a
 * checklist does (use-checklist-drag); a finger scrolls the board instead.
 * What is held follows the pointer by its transform alone. Escape puts it
 * back. `onDrop` gets the column (none: dropped elsewhere) and where the
 * card was let go.
 */
export function useCardDrag(scroller: RefObject<HTMLElement>, onDrop: (taskId: string, columnId: string | undefined, from: DOMRect) => void) {
  const [drag, setDrag] = useState<CardDrag>();
  const area = useRef<HTMLDivElement>(null);
  const held = useRef<HTMLDivElement>(null);
  const press = useRef<Press>();
  const pointer = useRef({ x: 0, y: 0 });
  const taskId = drag?.taskId;

  const place = (): void => {
    const start = press.current;
    if (start && held.current) {
      held.current.style.transform = `translate(${start.box.left + pointer.current.x - start.x}px, ${start.box.top + pointer.current.y - start.y}px)`;
    }
  };
  const point = (): void => {
    const over = columnAt(scroller.current, pointer.current);
    setDrag((current) => current && current.over !== over ? { ...current, over } : current);
  };
  // The area keeps the pointer until the button is up: let go over its own card, it is no click on it.
  const letGo = (): void => {
    press.current = undefined;
    setDrag(undefined);
  };

  useLayoutEffect(place, [taskId]);
  useEffect(() => {
    if (taskId === undefined) return undefined;
    // First in line (capture) and not passed on: the Escape that puts the card back does not also close the task's panel.
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      letGo();
    };
    window.addEventListener("keydown", cancel, true);
    let left = scroller.current?.scrollLeft;
    let last: number | undefined;
    let frame = requestAnimationFrame(function scroll(now) {
      const board = scroller.current;
      // As fast on a screen that draws twice as often.
      const frames = last === undefined ? 1 : Math.min(50, now - last) / 16;
      last = now;
      if (board) {
        const box = board.getBoundingClientRect();
        const { x, y } = pointer.current;
        const speed = y < box.top || y > box.bottom ? 0 : Math.max(0, x - box.right + SCROLL_EDGE_PX) - Math.max(0, box.left + SCROLL_EDGE_PX - x);
        board.scrollLeft += Math.max(-SCROLL_EDGE_PX, Math.min(SCROLL_EDGE_PX, speed)) / 2 * frames;
        // Scrolled, here or by a wheel: another column is under the pointer.
        if (board.scrollLeft !== left) {
          left = board.scrollLeft;
          point();
        }
      }
      frame = requestAnimationFrame(scroll);
    });
    return () => {
      window.removeEventListener("keydown", cancel, true);
      cancelAnimationFrame(frame);
    };
  }, [taskId, scroller]);

  const areaProps = {
    ref: area,
    onPointerDown: (event: PointerEvent<HTMLElement>): void => {
      const card = (event.target as Element).closest<HTMLElement>("[data-task-id]");
      if (!card?.dataset.taskId || event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
      press.current = { pointerId: event.pointerId, taskId: card.dataset.taskId, x: event.clientX, y: event.clientY, box: card.getBoundingClientRect() };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>): void => {
      const start = press.current;
      if (!start || event.pointerId !== start.pointerId) return;
      // Released outside the board before it became a drag.
      if (!(event.buttons & 1)) {
        letGo();
        return;
      }
      pointer.current = { x: event.clientX, y: event.clientY };
      if (drag) {
        place();
        point();
      } else if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_FROM_PX) {
        area.current?.setPointerCapture(start.pointerId);
        setDrag({ taskId: start.taskId, width: start.box.width, over: columnAt(scroller.current, pointer.current) });
      }
    },
    onPointerUp: (event: PointerEvent<HTMLElement>): void => {
      const from = held.current?.getBoundingClientRect();
      const dropped = drag;
      letGo();
      if (dropped && from) onDrop(dropped.taskId, columnAt(scroller.current, { x: event.clientX, y: event.clientY }), from);
    },
    onPointerCancel: letGo,
    onLostPointerCapture: letGo
  };
  return { drag, held, areaProps };
}
