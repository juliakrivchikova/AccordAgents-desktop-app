import { Fragment, type ReactNode } from "react";

/** A piece of a document's text drawn apart from the rest (documentText.ts counts its places). */
export interface MarkdownMark {
  id: string;
  from: number;
  to: number;
  className: string;
}

/** What stands on a document's text and under it. */
export interface MarkdownNotes {
  /** Where two overlap, a later one is inside an earlier one. */
  marks: readonly MarkdownMark[];
  /** What `drawUnder` draws under the block or list item that holds the place `at`. */
  under: readonly { id: string; at: number }[];
  drawUnder: (id: string) => ReactNode;
}

/** The notes of one block: only its own marks and places, so it is drawn again only when they change. */
export function notesWithin(notes: MarkdownNotes, from: number, to: number): MarkdownNotes {
  return {
    marks: notes.marks.filter((mark) => mark.from < to && mark.to > from),
    // The place between two blocks is the end of the first.
    under: notes.under.filter(({ at }) => at >= from && at <= to + 1),
    drawUnder: notes.drawUnder
  };
}

export function sameNotes(before: MarkdownNotes | undefined, after: MarkdownNotes | undefined): boolean {
  if (before === after) return true;
  if (!before || !after || before.drawUnder !== after.drawUnder || before.marks.length !== after.marks.length || before.under.length !== after.under.length) return false;
  return before.marks.every((mark, index) => {
    const other = after.marks[index]!;
    return mark.id === other.id && mark.from === other.from && mark.to === other.to && mark.className === other.className;
  }) && before.under.every(({ id, at }, index) => id === after.under[index]!.id && at === after.under[index]!.at);
}

/** `from`..`to` inside its marks, each saying where it begins and ends. */
const inMarks = (drawn: ReactNode, from: number, to: number, { marks }: MarkdownNotes): ReactNode =>
  marks.filter((mark) => mark.from < to && mark.to > from).reduceRight<ReactNode>((inside, mark) => (
    <mark className={mark.className} data-mark={mark.id} data-first={mark.from >= from || undefined} data-last={mark.to <= to || undefined}>{inside}</mark>
  ), drawn);

/** Words of the document, cut where a mark on them begins or ends. */
export const markedText = (text: string, at: number, notes: MarkdownNotes): JSX.Element => {
  const cuts = [...new Set(notes.marks.flatMap(({ from, to }) => [from - at, to - at]).filter((cut) => cut > 0 && cut < text.length))].sort((left, right) => left - right);
  const edges = [0, ...cuts, text.length];
  return (
    <span data-at={at}>
      {edges.slice(1).map((end, index) => <Fragment key={index}>{inMarks(text.slice(edges[index], end), at + edges[index]!, at + end, notes)}</Fragment>)}
    </span>
  );
};

/** Something drawn in place of `length` words of the document (a link, a member): marked and selected whole. */
export const markedPiece = (piece: ReactNode, at: number, length: number, notes: MarkdownNotes): JSX.Element => (
  <span data-at={at} data-length={length}>{inMarks(piece, at, at + length, notes)}</span>
);

/** The place in `leaf` where a selection's edge falls, counted in the document's characters. */
function edgeIn(leaf: HTMLElement, node: Node, offset: number, outside: number): number {
  if (!leaf.contains(node)) return outside;
  const before = leaf.ownerDocument.createRange();
  before.selectNodeContents(leaf);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** What is selected of a document drawn under `root`, as places in its text;
 *  nothing when the selection began elsewhere. */
export function selectedText(root: HTMLElement, selection: Selection | null): { from: number; to: number } | undefined {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !root.contains(selection.anchorNode)) return undefined;
  const range = selection.getRangeAt(0);
  let selected: { from: number; to: number } | undefined;
  for (const leaf of root.querySelectorAll<HTMLElement>("[data-at]")) {
    if (!range.intersectsNode(leaf)) continue;
    const at = Number(leaf.dataset.at);
    const whole = leaf.dataset.length === undefined ? undefined : Number(leaf.dataset.length);
    const length = leaf.textContent?.length ?? 0;
    const from = edgeIn(leaf, range.startContainer, range.startOffset, 0);
    const to = edgeIn(leaf, range.endContainer, range.endOffset, length);
    if (to <= from) continue;
    selected = { from: selected?.from ?? at + (whole === undefined ? from : 0), to: at + (whole ?? to) };
  }
  return selected;
}
