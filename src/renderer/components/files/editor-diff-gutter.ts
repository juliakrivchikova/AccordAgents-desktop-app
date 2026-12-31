import { getChunks, getOriginalDoc, uncollapseUnchanged } from "@codemirror/merge";
import type { EditorState, Extension } from "@codemirror/state";
import { BlockType, EditorView, GutterMarker, ViewPlugin, gutter, type BlockInfo, type ViewUpdate } from "@codemirror/view";

/** Removed lines a chunk shows in full; past it, the merge view shows its
 *  ends around a fold, and so do the numbers beside them. */
export const DELETED_LINES_SHOWN = 2000;

type RowKind = "added" | "removed" | "same";

interface DiffRow {
  kind: RowKind;
  old?: number;
  new?: number;
}

const SIGN: Record<RowKind, string> = { added: "+", removed: "−", same: "" };

/** The line numbers before and after, and the sign, of one row. */
function rowCells(row: DiffRow | undefined, digits: number): HTMLElement {
  const cells = document.createElement("div");
  cells.className = "cm-diff-cells";
  cells.style.setProperty("--cm-diff-digits", String(digits));
  for (const [className, text] of [
    ["cm-diff-old", row?.old],
    ["cm-diff-new", row?.new],
    ["cm-diff-sign", row ? SIGN[row.kind] : ""]
  ] as const) {
    const cell = cells.appendChild(document.createElement("span"));
    cell.className = className;
    cell.textContent = text === undefined ? "" : String(text);
  }
  return cells;
}

/** A line of the file as it is now: both numbers when the line is the same
 *  as before, the new one and "+" when the reply added it. */
class LineCells extends GutterMarker {
  constructor(readonly row: DiffRow, readonly digits: number) {
    super();
    this.elementClass = row.kind === "added" ? "cm-diff-row-added" : "";
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof LineCells && other.digits === this.digits
      && other.row.kind === this.row.kind && other.row.old === this.row.old && other.row.new === this.row.new;
  }

  override toDOM(): Node {
    return rowCells(this.row, this.digits);
  }
}

/** The lines a reply removed (shown above the line after them): their old
 *  numbers and "−", one under another. */
class RemovedCells extends GutterMarker {
  override elementClass = "cm-diff-row-removed";

  constructor(readonly first: number, readonly last: number, readonly digits: number) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof RemovedCells && other.first === this.first && other.last === this.last && other.digits === this.digits;
  }

  override toDOM(): Node {
    const stack = document.createElement("div");
    stack.className = "cm-diff-removed-stack";
    // Found again by `removedRowHeights`, which sizes each row to its line.
    stack.dataset.firstLine = String(this.first);
    const add = (from: number, to: number) => {
      for (let line = from; line <= to; line += 1) stack.appendChild(rowCells({ kind: "removed", old: line }, this.digits));
    };
    if (this.last - this.first <= DELETED_LINES_SHOWN) {
      add(this.first, this.last);
    } else {
      const half = (DELETED_LINES_SHOWN >> 1) - 1;
      add(this.first, this.first + half);
      stack.appendChild(document.createElement("div")).className = "cm-diff-removed-gap";
      add(this.last - half, this.last);
    }
    return stack;
  }
}

/** A run of unchanged lines folded away: the fold's label, drawn from the
 *  gutter's edge as the mockup shows it (2026-12-06); a click opens it. */
class FoldLabel extends GutterMarker {
  override elementClass = "cm-diff-row-fold";

  constructor(readonly lines: number) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof FoldLabel && other.lines === this.lines;
  }

  override toDOM(view: EditorView): Node {
    const label = document.createElement("div");
    label.className = "cm-diff-fold";
    label.textContent = view.state.phrase("$ unchanged lines", this.lines);
    return label;
  }
}

function digitsOf(state: EditorState): number {
  return String(Math.max(state.doc.lines, getOriginalDoc(state).lines)).length;
}

/** Where a line of the file stands against the file before the reply. */
export function diffRowAt(state: EditorState, pos: number): DiffRow {
  const original = getOriginalDoc(state);
  let posBefore = pos;
  for (const chunk of getChunks(state)?.chunks ?? []) {
    if (chunk.fromB > pos) break;
    if (pos < chunk.toB) return { kind: "added", new: state.doc.lineAt(pos).number };
    posBefore = pos - chunk.toB + chunk.toA;
  }
  return { kind: "same", old: original.lineAt(Math.min(posBefore, original.length)).number, new: state.doc.lineAt(pos).number };
}

function removedAt(state: EditorState, pos: number): RemovedCells | null {
  const chunk = getChunks(state)?.chunks.find((candidate) => candidate.fromB === pos && candidate.fromA < candidate.toA);
  if (!chunk) return null;
  const original = getOriginalDoc(state);
  return new RemovedCells(original.lineAt(chunk.fromA).number, original.lineAt(chunk.endA).number, digitsOf(state));
}

/** A line the change removed: its number before the change, and the line of
 *  the file it stands above; drawn, its element. */
interface RemovedLine {
  number: number;
  text: string;
  above: number;
  element?: HTMLElement;
}

/** The lines of a block of removed ones, each with its number: those past
 *  the fold in the middle of a long run count from its end. */
function numberedLines(block: HTMLElement, first: number, last: number): Array<{ element: HTMLElement; number?: number }> {
  const elements = [...block.querySelectorAll<HTMLElement>(".cm-deletedLine, .cm-collapsedLines")];
  const fold = elements.findIndex((element) => element.classList.contains("cm-collapsedLines"));
  return elements.map((element, index) => ({
    element,
    ...(index === fold ? {} : { number: fold < 0 || index < fold ? first + index : last - (elements.length - 1 - index) })
  }));
}

/** The lines the change removed, in order; with the view, the elements of those on screen. */
export function removedLinesOf(state: EditorState, view?: EditorView): RemovedLine[] {
  const chunks = getChunks(state)?.chunks;
  // A file shown without a change has no text before it.
  if (!chunks) return [];
  const blocks = new Map(view && [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-deletedChunk")].map((block) => [view.posAtDOM(block), block]));
  const original = getOriginalDoc(state);
  return chunks.flatMap((chunk) => {
    if (chunk.fromA >= chunk.toA) return [];
    const first = original.lineAt(chunk.fromA).number;
    const last = original.lineAt(chunk.endA).number;
    const above = state.doc.lineAt(Math.min(chunk.fromB, state.doc.length)).number;
    const block = blocks.get(chunk.fromB);
    const elements = new Map(block && numberedLines(block, first, last).map((line) => [line.number, line.element]));
    return Array.from({ length: last - first + 1 }, (_, index) => ({
      number: first + index, text: original.line(first + index).text, above, element: elements.get(first + index)
    }));
  });
}

/** One row of the numbers beside a block of removed lines: a line's, the fold
 *  in the middle of a long run, or the room a comment takes (editor-comments.ts). */
type RemovedRow = { kind: "line"; number: number; height: number; marked: boolean } | { kind: "gap" } | { kind: "comment"; height: number };

function readRemovedRows(view: EditorView): Array<{ firstLine: number; rows: RemovedRow[] }> {
  const chunks = getChunks(view.state)?.chunks ?? [];
  const original = getOriginalDoc(view.state);
  return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-deletedChunk")].flatMap((block) => {
    const pos = view.posAtDOM(block);
    const chunk = chunks.find((candidate) => candidate.fromB === pos && candidate.fromA < candidate.toA);
    if (!chunk) return [];
    const firstLine = original.lineAt(chunk.fromA).number;
    const height = (element: Element): number => element.getBoundingClientRect().height / view.scaleY;
    const rows = numberedLines(block, firstLine, original.lineAt(chunk.endA).number).flatMap(({ element, number }): RemovedRow[] => {
      const comments: RemovedRow[] = [];
      for (let next = element.nextElementSibling; next?.classList.contains(COMMENT_HOST_CLASS); next = next.nextElementSibling) {
        comments.push({ kind: "comment", height: height(next) });
      }
      return [number === undefined ? { kind: "gap" } : { kind: "line", number, height: height(element), marked: element.classList.contains(COMMENTED_CLASS) }, ...comments];
    });
    return [{ firstLine, rows }];
  });
}

/** The element a comment is drawn in, and the mark of a line being commented on (editor-comments.ts). */
export const COMMENT_HOST_CLASS = "comment-slot";
export const COMMENTED_CLASS = "is-commented";

const REMOVED_ROW_CLASS = { gap: "cm-diff-removed-gap", comment: "cm-diff-removed-comment" };

function removedRowElement(row: RemovedRow, digits: number): HTMLElement {
  if (row.kind === "line") return rowCells({ kind: "removed", old: row.number }, digits);
  const element = document.createElement("div");
  element.className = REMOVED_ROW_CLASS[row.kind];
  return element;
}

function isRowElement(element: Element | undefined, row: RemovedRow): boolean {
  return row.kind === "line" ? element?.firstElementChild?.textContent === String(row.number) : element?.className === REMOVED_ROW_CLASS[row.kind];
}

function writeRemovedRows(found: ReturnType<typeof readRemovedRows>, view: EditorView): void {
  for (const { firstLine, rows } of found) {
    const stack = view.dom.querySelector<HTMLElement>(`.cm-diff-removed-stack[data-first-line="${firstLine}"]`);
    if (!stack) continue;
    // A comment came or went, or the User opened the fold in a long run.
    if (stack.children.length !== rows.length || rows.some((row, index) => !isRowElement(stack.children[index], row))) {
      const digits = Number((stack.firstElementChild as HTMLElement | null)?.style.getPropertyValue("--cm-diff-digits")) || 1;
      stack.replaceChildren(...rows.map((row) => removedRowElement(row, digits)));
    }
    rows.forEach((row, index) => {
      const element = stack.children[index] as HTMLElement;
      if (row.kind !== "gap" && element.style.height !== `${row.height}px`) element.style.height = `${row.height}px`;
      if (row.kind === "line") element.classList.toggle(COMMENTED_CLASS, row.marked);
    });
  }
}

/**
 * Removed lines wrap like the others, so each of their numbers takes the
 * height of the line it stands for, measured once the lines are laid out
 * (the gutter cannot know how a line in the merge view's block wraps).
 */
export const removedRowHeights = ViewPlugin.fromClass(class {
  constructor(readonly view: EditorView) {
    this.measure();
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || update.geometryChanged || update.heightChanged) this.measure();
  }

  measure(): void {
    this.view.requestMeasure({ key: this, read: readRemovedRows, write: writeRemovedRows });
  }
});

/** How many lines a fold of unchanged lines (the merge view's only
 *  replacing block here) hides, counted from the lines it covers. */
function foldedLines(state: EditorState, block: BlockInfo): number {
  return state.doc.lineAt(block.to).number - state.doc.lineAt(block.from).number + 1;
}

/**
 * The gutter of a reply's change shown inline: each row's line number
 * before and after the change and its sign, the whole row tinted, as the
 * approved mockup draws it (2026-12-06).
 */
export function diffGutter(): Extension {
  return [removedRowHeights, gutter({
    class: "cm-diff-gutter",
    lineMarker: (view, line) => new LineCells(diffRowAt(view.state, line.from), digitsOf(view.state)),
    widgetMarker: (view, _widget, block) => {
      if (block.type === BlockType.WidgetBefore) return removedAt(view.state, block.from);
      return block.type === BlockType.WidgetRange ? new FoldLabel(foldedLines(view.state, block)) : null;
    },
    lineMarkerChange: (update) => update.docChanged || getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks,
    initialSpacer: (view) => new LineCells({ kind: "same", old: 0, new: 0 }, digitsOf(view.state)),
    domEventHandlers: {
      mousedown: (view, block: BlockInfo) => {
        if (block.type !== BlockType.WidgetRange) return false;
        view.dispatch({ effects: uncollapseUnchanged.of(block.from) });
        return true;
      }
    }
  })];
}

/** The diff gutter in the app's colors, light and dark. */
export const diffGutterTheme = EditorView.theme({
  ".cm-diff-gutter.cm-gutter": { overflow: "visible", fontSize: "11.5px" },
  ".cm-diff-gutter .cm-gutterElement": { padding: "0" },
  ".cm-diff-cells": { display: "flex", color: "var(--ui-text-3)" },
  // The mockup's columns (40 and 34 px), wider only for numbers past three digits.
  ".cm-diff-old": { width: "max(40px, calc(var(--cm-diff-digits) * 1ch + 16px))" },
  ".cm-diff-new": { width: "max(34px, calc(var(--cm-diff-digits) * 1ch + 10px))" },
  ".cm-diff-old, .cm-diff-new": {
    paddingRight: "8px",
    boxSizing: "border-box",
    textAlign: "right",
    fontVariantNumeric: "tabular-nums"
  },
  ".cm-diff-sign": { width: "16px", textAlign: "center", fontSize: "12.5px" },
  ".cm-diff-row-added": { backgroundColor: "var(--ui-diff-added-gutter-bg)" },
  ".cm-diff-row-added .cm-diff-cells": { color: "var(--ui-success)" },
  ".cm-diff-row-removed": { backgroundColor: "var(--ui-diff-removed-gutter-bg)" },
  ".cm-diff-row-removed .cm-diff-cells": { color: "var(--ui-danger)" },
  ".cm-diff-removed-stack": { display: "flex", flexDirection: "column", height: "100%" },
  ".cm-diff-removed-stack > .cm-diff-cells, .cm-diff-removed-comment": { flex: "none" },
  // Nothing of a comment is a removed line.
  ".cm-diff-removed-comment": { backgroundColor: "var(--app-surface)" },
  ".cm-diff-removed-gap": { flex: "1 1 auto" },
  ".cm-diff-row-fold": { backgroundColor: "var(--ui-bg-subtle)", cursor: "pointer" },
  ".cm-diff-fold": {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    // No width of its own: the label runs on over the row, and the gutter
    // keeps the width of its numbers.
    width: "0",
    height: "100%",
    paddingLeft: "14px",
    overflow: "visible",
    whiteSpace: "nowrap",
    color: "var(--ui-text-3)",
    fontFamily: "var(--font-sans)",
    fontSize: "12px"
  },
  ".cm-diff-fold::before": {
    content: '""',
    flex: "none",
    width: "5px",
    height: "5px",
    borderRight: "1.4px solid currentColor",
    borderBottom: "1.4px solid currentColor",
    transform: "rotate(-45deg)"
  }
});
