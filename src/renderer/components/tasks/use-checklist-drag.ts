import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { checklistDropMove } from "../../../shared/taskChecklist";

/** The item being dragged and the gap it would drop in (checklistDropMove's gap). */
export interface ChecklistDrag {
  id: string;
  gap: number;
}

/**
 * Dragging a checklist item by its handle (the User, 2026-12-13). Pointer
 * events with the list capturing the pointer, so a drag works with a mouse,
 * a pen and a finger alike; the rows do not move while it goes (an insertion
 * line shows where it would land), so the list never jumps under the pointer.
 * Escape cancels. The handle also moves its item with the arrow keys.
 * `onMove` gets the item and the gap it goes to.
 */
export function useChecklistDrag(ids: readonly string[], onMove: (id: string, gap: number) => void) {
  const [drag, setDrag] = useState<ChecklistDrag>();
  const list = useRef<HTMLUListElement>(null);
  const pointer = useRef<number>();
  const gapAt = (y: number): number => {
    const rows = Array.from(list.current?.children ?? []);
    return rows.filter((row) => {
      const box = row.getBoundingClientRect();
      return y > box.top + box.height / 2;
    }).length;
  };
  useEffect(() => {
    if (!drag) return undefined;
    // First in line (capture) and not passed on: the Escape that cancels a drag does not also close the panel the list is in.
    const cancel = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      if (pointer.current !== undefined && list.current?.hasPointerCapture(pointer.current)) list.current.releasePointerCapture(pointer.current);
      setDrag(undefined);
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [drag?.id]);
  const handle = (id: string) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      // The list holds the pointer, not the handle: a handle may be seated again while it is dragged (its tooltip), the list is not.
      list.current?.setPointerCapture(event.pointerId);
      pointer.current = event.pointerId;
      setDrag({ id, gap: gapAt(event.clientY) });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const index = ids.indexOf(id);
      if (event.key === "ArrowUp" && index > 0) onMove(id, index - 1);
      else if (event.key === "ArrowDown" && index < ids.length - 1) onMove(id, index + 2);
      else return;
      event.preventDefault();
    }
  });
  /** Handlers of the list, which holds the pointer while an item is dragged. */
  const listProps = {
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (drag) setDrag({ id: drag.id, gap: gapAt(event.clientY) });
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (!drag) return;
      list.current?.releasePointerCapture(event.pointerId);
      setDrag(undefined);
      onMove(drag.id, gapAt(event.clientY));
    },
    onPointerCancel: () => setDrag(undefined)
  };
  /** Where the insertion line shows: the gap of a drag that would move the item. */
  const line = drag && checklistDropMove(ids, drag.id, drag.gap) ? drag.gap : undefined;
  return { drag, line, list, listProps, handle };
}
