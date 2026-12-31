import { t } from "../../lib/i18n";

/** A row a comment can be made on, and where it is drawn in the window. */
export interface PlusRow<Row> {
  row: Row;
  top: number;
  left: number;
}

export interface CommentPlusRows<Row> {
  /** The row at a point of the window, or none where no comment goes. While
   *  dragging, the nearest one the comment can reach. */
  rowAt: (point: { x: number; y: number }, from?: Row) => PlusRow<Row> | undefined;
  /** The lines being picked while the button is held; none once it is let go. */
  onDrag: (range: { from: Row; to: Row } | undefined) => void;
  onPick: (range: { from: Row; to: Row }) => void;
}

/** From the end of the numbers it covers to its start: a change's columns are set wider. */
export const PLUS_IN_DIFF = 28;
export const PLUS_IN_FILE = 22;

const PLUS = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';

/**
 * The "+" on the row under the pointer: a press comments on that row, a drag
 * on all it passes. One button for the whole scrolling area, put on a row as
 * the pointer moves, so a file of any length has one and no row is drawn again.
 */
export function attachCommentPlus<Row>(area: HTMLElement, rows: CommentPlusRows<Row>): () => void {
  const button = area.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "comment-plus";
  button.tabIndex = -1;
  button.hidden = true;
  button.innerHTML = PLUS;
  area.append(button);

  let hovered: Row | undefined;
  let from: Row | undefined;
  let pointer: { x: number; y: number } | undefined;

  const place = (): void => {
    const at = pointer && rows.rowAt(pointer, from);
    if (from !== undefined && !at) return;
    button.hidden = !at;
    hovered = at?.row;
    if (!at) return;
    button.setAttribute("aria-label", t("Comment on this line"));
    const box = area.getBoundingClientRect();
    button.style.top = `${at.top - box.top + area.scrollTop}px`;
    button.style.left = `${at.left - box.left + area.scrollLeft}px`;
    if (from !== undefined) rows.onDrag({ from, to: at.row });
  };
  const onMove = (event: PointerEvent): void => {
    // A row stays as it is while something else is dragged over it (a text selection).
    if (event.pointerType === "touch" || (from === undefined && event.buttons !== 0)) return;
    pointer = { x: event.clientX, y: event.clientY };
    place();
  };
  const onLeave = (): void => {
    if (from !== undefined) return;
    pointer = undefined;
    place();
  };
  const onDown = (event: PointerEvent): void => {
    if (event.button !== 0 || hovered === undefined) return;
    // The text keeps its selection and the editor its focus until the comment's own field takes it.
    event.preventDefault();
    from = hovered;
    button.setPointerCapture?.(event.pointerId);
    rows.onDrag({ from, to: from });
  };
  const end = (picked: boolean): void => {
    if (from === undefined) return;
    const range = { from, to: hovered ?? from };
    from = undefined;
    rows.onDrag(undefined);
    if (picked) rows.onPick(range);
  };
  const onUp = (): void => end(true);
  const onCancel = (): void => end(false);

  area.addEventListener("pointermove", onMove);
  area.addEventListener("pointerleave", onLeave);
  area.addEventListener("scroll", place, { passive: true });
  button.addEventListener("pointerdown", onDown);
  button.addEventListener("pointerup", onUp);
  button.addEventListener("pointercancel", onCancel);
  return () => {
    area.removeEventListener("pointermove", onMove);
    area.removeEventListener("pointerleave", onLeave);
    area.removeEventListener("scroll", place);
    button.remove();
  };
}
