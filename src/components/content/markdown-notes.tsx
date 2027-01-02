import { Fragment, type ReactNode } from "react";
import type { ShownPart } from "../../shared/documentRows";

/** A piece of a document's text drawn apart from the rest (documentText.ts counts its places). */
export interface MarkdownMark {
  id: string;
  from: number;
  to: number;
  className: string;
  /** A lock says it: whether `drawIn` draws something after its last word. */
  ends?: boolean;
}

/** Whole blocks in a frame of their own. */
export interface MarkdownBox extends MarkdownMark {
  /** What stands on the frame. */
  drawn: ReactNode;
  /** One frame, whatever stands between its blocks. They are hidden by CSS and
   *  stay in the page: a search finds their words, a selection over them has them. */
  isFolded?: boolean;
  /** Opens it from elsewhere: the line beside it. */
  onOpen?: () => void;
}

/** Words the document no longer has, struck through where they stood. Drawn by
 *  CSS alone: they are no part of its text, for a selection too. */
export interface MarkdownRemoved {
  id: string;
  text: string;
  /** After the word that ends at `at`, or (`opens`) before the one that starts there. */
  at: number;
  opens: boolean;
  /** A blank stood between them. */
  gap: boolean;
  className: string;
}

/** What stands on a document's text and under it. */
export interface MarkdownNotes {
  /** Where two overlap, a later one is inside an earlier one. */
  marks: readonly MarkdownMark[];
  boxes: readonly MarkdownBox[];
  removed: readonly MarkdownRemoved[];
  /** What `drawUnder` draws under the block or list item that holds the place `at`. */
  under: readonly { id: string; at: number }[];
  /** The document cut around what `drawUnder` draws in the place of some of its rows (cutBlocks); without it, its blocks as they are. */
  parts?: readonly ShownPart[];
  drawUnder: (id: string) => ReactNode;
  drawIn: (id: string) => ReactNode;
  /** Words within one text that are being changed: `draw` draws them in their place. */
  edited?: { from: number; to: number; draw: () => ReactNode };
}

/** The notes of one block: only its own marks and places, so it is drawn again only when they change. `until`: the last place that is its own. */
export function notesWithin(notes: MarkdownNotes, { at: from, end: to, until }: Pick<ShownPart, "at" | "end" | "until">): MarkdownNotes {
  return {
    ...notes,
    marks: notes.marks.filter((mark) => mark.from < to && mark.to > from),
    boxes: [],
    removed: notes.removed.filter(({ at }) => at >= from && at <= to),
    under: notes.under.filter(({ at }) => at >= from && at <= until),
    edited: notes.edited && notes.edited.from < to && notes.edited.to > from ? notes.edited : undefined
  };
}

const sameItems = <Item extends object>(before: readonly Item[], after: readonly Item[]): boolean =>
  before.length === after.length && before.every((item, index) => {
    const other = after[index]!;
    return Object.keys(item).length === Object.keys(other).length && (Object.keys(item) as (keyof Item)[]).every((key) => item[key] === other[key]);
  });

export function sameNotes(before: MarkdownNotes | undefined, after: MarkdownNotes | undefined): boolean {
  if (before === after) return true;
  return Boolean(before && after) && before!.drawUnder === after!.drawUnder && before!.drawIn === after!.drawIn
    && sameItems(before!.marks, after!.marks) && sameItems(before!.removed, after!.removed) && sameItems(before!.under, after!.under)
    && sameItems(before!.edited ? [before!.edited] : [], after!.edited ? [after!.edited] : []);
}

/** `from`..`to` inside its marks, each saying where it begins and ends. */
const inMarks = (drawn: ReactNode, from: number, to: number, { marks, drawIn }: MarkdownNotes): ReactNode =>
  marks.filter((mark) => mark.from < to && mark.to > from).reduceRight<ReactNode>((inside, mark) => (
    <mark className={mark.className} data-mark={mark.id} data-first={mark.from >= from || undefined} data-last={mark.to <= to || undefined}>
      {inside}{mark.ends && mark.to <= to ? drawIn(mark.id) : null}
    </mark>
  ), drawn);

/** The words being changed, in the locks they stand in. */
export const editedWords = ({ from, to, draw }: NonNullable<MarkdownNotes["edited"]>, notes: MarkdownNotes): ReactNode =>
  inMarks(draw(), from, to, { ...notes, marks: notes.marks.filter(({ ends }) => ends !== undefined) });

const Removed = ({ note }: { note: MarkdownRemoved }): JSX.Element => (
  <del className={note.className} data-mark={note.id} data-removed={note.text} data-gap={note.gap ? (note.opens ? "after" : "before") : undefined} />
);

/** What was taken out at a place between the words of `from`..`to`: first what stood after the word before it. */
const removedAt = (place: number, from: number, to: number, { removed }: MarkdownNotes): ReactNode[] =>
  removed.filter(({ at, opens }) => at === place && (opens ? place < to : place > from))
    .sort((one, other) => Number(one.opens) - Number(other.opens)).map((note) => <Removed key={note.id} note={note} />);

/** Words of the document, cut where a mark on them begins or ends or something was taken out. */
export const markedText = (text: string, at: number, notes: MarkdownNotes): JSX.Element => {
  const end = at + text.length;
  const places = [...notes.marks.flatMap(({ from, to }) => [from, to]), ...notes.removed.map((note) => note.at)];
  const edges = [...new Set([at, ...places.filter((place) => place > at && place < end), end])].sort((left, right) => left - right);
  return (
    <span data-at={at}>
      {edges.map((from, index) => {
        const to = edges[index + 1];
        return (
          <Fragment key={index}>
            {removedAt(from, at, end, notes)}
            {to === undefined ? null : inMarks(text.slice(from - at, to - at), from, to, notes)}
          </Fragment>
        );
      })}
    </span>
  );
};

/** Something drawn in place of `length` words of the document (a link, a member): marked and selected whole. `picture`: the file a picture names. */
export const markedPiece = (piece: ReactNode, at: number, length: number, notes: MarkdownNotes, picture?: string): JSX.Element => (
  <span data-at={at} data-length={length} data-picture={picture}>
    {removedAt(at, at, at + length, notes)}{inMarks(piece, at, at + length, notes)}{removedAt(at + length, at, at + length, notes)}
  </span>
);

/** The place in `leaf` where a selection's edge falls, counted in the document's characters. */
function edgeIn(leaf: HTMLElement, node: Node, offset: number, outside: number): number {
  if (!leaf.contains(node)) return outside;
  const before = leaf.ownerDocument.createRange();
  before.selectNodeContents(leaf);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** A selection as it goes over folded pieces. One that has words of a piece's
 *  line has all that the line hides, from whichever side it came; one that only
 *  reaches the line has none of it: Chrome ends a triple click at the first
 *  letter of what comes next. */
export function overFolded(range: Range): Range {
  const over = range.cloneRange();
  const lineAt = (node: Node): Element | null | undefined => (node instanceof Element ? node : node.parentElement)?.closest("[data-folded]")?.querySelector(".folded-piece");
  const [first, last] = [lineAt(range.startContainer), lineAt(range.endContainer)];
  if (last) {
    const words = range.cloneRange();
    words.setStartBefore(last);
    if (words.comparePoint(range.endContainer, range.endOffset) === 0 && words.toString() === "") over.setEndBefore(last.parentElement!);
  }
  if (first) {
    const words = range.cloneRange();
    words.setEndAfter(first);
    if (words.toString() !== "") over.setStartBefore(first.parentElement!);
  }
  return over;
}

export interface SelectedText {
  from: number;
  to: number;
  /** A picture alone is selected: the file it names. */
  picture?: string;
  /** The letters themselves, when only some of a link's are selected: a link is taken whole. */
  letters?: { from: number; to: number };
}

/** What is selected of a document drawn under `root`, as places in its text;
 *  nothing when the selection began elsewhere. `apart`: of the earlier text beside it (ComparedText). */
export function selectedText(root: HTMLElement, selection: Selection | null, apart?: "before"): SelectedText | undefined {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !root.contains(selection.anchorNode)) return undefined;
  const range = overFolded(selection.getRangeAt(0));
  let selected: SelectedText | undefined;
  let letters: { from: number; to: number } | undefined;
  for (const leaf of root.querySelectorAll<HTMLElement>("[data-at]")) {
    // Words of a comparison stand in two other texts (document-comparison.tsx).
    if (!range.intersectsNode(leaf) || leaf.closest<HTMLElement>("[data-apart]")?.dataset.apart !== apart) continue;
    const at = Number(leaf.dataset.at);
    const whole = leaf.dataset.length === undefined ? undefined : Number(leaf.dataset.length);
    const { picture } = leaf.dataset;
    const image = picture === undefined ? null : leaf.querySelector("img");
    const from = edgeIn(leaf, range.startContainer, range.startOffset, 0);
    const to = edgeIn(leaf, range.endContainer, range.endOffset, leaf.textContent?.length ?? 0);
    // A picture has no letters to count, and those of the button on it are none of the text.
    if (image ? !range.intersectsNode(image) : to <= from) continue;
    selected = selected ? { from: selected.from, to: at + (whole ?? to) } : { from: at + (whole === undefined ? from : 0), to: at + (whole ?? to), picture };
    // A link that shows a name of its own has no letters of the text.
    const isOwn = whole === undefined || (picture === undefined && leaf.textContent?.length === whole);
    letters = { from: letters?.from ?? at + (isOwn ? from : 0), to: at + (isOwn ? to : whole) };
  }
  return selected && letters && (letters.from !== selected.from || letters.to !== selected.to) ? { ...selected, letters } : selected;
}
