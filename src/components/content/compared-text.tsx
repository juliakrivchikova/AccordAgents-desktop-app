import { Fragment, memo, useMemo, useRef, type PointerEvent, type ReactNode } from "react";
import type { ComparedRow } from "../../shared/documentComparison";
import type { DocumentRow } from "../../shared/documentRows";
import { ComparisonCell, drawCode, frameOf, headedRows, type CellFrame, type Side } from "./comparison-cell";
import type { MarkdownParts } from "./markdown";
import { sameNotes, notesWithin, type MarkdownBox, type MarkdownNotes } from "./markdown-notes";

/** What stands in a text beside another: a row, rows folded to one line, or what is drawn in the place of some rows. */
interface Segment {
  key: string;
  type: "row" | "folded" | "instead";
  rows: readonly ComparedRow[];
  /** The locked text it is in, and whether it begins and ends there. */
  box?: MarkdownBox;
  isFirst?: boolean;
  isLast?: boolean;
  /** What `drawUnder` draws in place of these rows of the second text. */
  ids?: readonly string[];
  /** What stands under it, on each side. */
  under: Record<Side, readonly string[]>;
}

const placeOf = ({ after }: ComparedRow): { at: number; end: number } | undefined => (after && !after.placed.card ? after.placed : undefined);

/** From `first` on, up to the last row of the second text that stands within `from`..`to`. */
function endOfRun(rows: readonly ComparedRow[], first: number, from: number, to: number): number {
  let last = first;
  for (let index = first; index < rows.length; index += 1) {
    const place = placeOf(rows[index]!);
    if (place && place.at > to) break;
    if (place && place.at >= from && place.end <= to) last = index;
  }
  return last + 1;
}

/** The last place of the text that is a row's own: what has its place up to there stands under it. */
function untilOf(rows: readonly ComparedRow[], side: Side): ReadonlyMap<DocumentRow, number> {
  const until = new Map<DocumentRow, number>();
  let next = Infinity;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]![side];
    if (!row || row.placed.card) continue;
    until.set(row, next - 1);
    next = row.placed.at;
  }
  return until;
}

const keyOf = ({ before, after }: ComparedRow): string => (after?.card ? `card ${after.card.id}` : after ? `a${after.line}` : `b${before!.line}`);

/** The rows of both texts as they are drawn, top to bottom. */
function segmentsOf(rows: readonly ComparedRow[], before: MarkdownNotes, after: MarkdownNotes): Segment[] {
  const until = { before: untilOf(rows, "before"), after: untilOf(rows, "after") };
  const underOf = (own: readonly ComparedRow[], side: Side): string[] => {
    const { under } = side === "before" ? before : after;
    return own.flatMap(({ [side]: row }) => {
      const last = row && until[side].get(row);
      return last === undefined ? [] : under.filter(({ at }) => at >= row!.placed.at && at <= last).map(({ id }) => id);
    });
  };
  const instead = (after.parts ?? []).filter((part) => part.ids);
  const segments: Segment[] = [];
  const add = (segment: Omit<Segment, "under">): void => {
    segments.push({ ...segment, under: { before: underOf(segment.rows, "before"), after: underOf(segment.rows, "after") } });
  };
  const boxAt = (at: number, end: number): MarkdownBox | undefined => after.boxes.find(({ from, to }) => from <= at && to >= end);
  let next = 0;
  for (let index = 0; index < rows.length;) {
    const row = rows[index]!;
    const place = placeOf(row);
    const part = instead[next];
    // Between two rows: after the one that ends where it stands.
    if (part && place && part.at <= place.at) {
      const isBetween = part.at === part.end;
      const end = isBetween ? index : endOfRun(rows, index, part.at, part.end);
      add({ key: `in place ${part.ids!.join(" ")}`, type: "instead", rows: rows.slice(index, end), ids: part.ids, box: boxAt(part.at, part.end) });
      next += 1;
      index = end;
      continue;
    }
    const box = place && boxAt(place.at, place.end);
    if (box?.isFolded) {
      const end = endOfRun(rows, index, box.from, box.to);
      add({ key: `folded ${box.id}`, type: "folded", rows: rows.slice(index, end), box });
      index = end;
      continue;
    }
    add({ key: keyOf(row), type: "row", rows: [row], box });
    index += 1;
  }
  for (const part of instead.slice(next)) add({ key: `in place ${part.ids!.join(" ")}`, type: "instead", rows: [], ids: part.ids, box: boxAt(part.at, part.end) });
  // A comment under a row breaks the frame: it goes on below.
  const isBroken = ({ under }: Segment): boolean => under.before.length + under.after.length > 0;
  // What went out between two rows of a piece is within its frame.
  const isGone = ({ type, rows: [row] }: Segment): boolean => type === "row" && !row!.after;
  for (let first = 0; first < segments.length; first += 1) {
    if (!isGone(segments[first]!)) continue;
    let end = first;
    while (segments[end] && isGone(segments[end]!)) end += 1;
    const [over, below] = [segments[first - 1]?.box, segments[end]?.box];
    if (over && !over.isFolded && over === below) for (const segment of segments.slice(first, end)) segment.box = over;
    first = end;
  }
  segments.forEach((segment, index) => {
    const [over, next] = [segments[index - 1], segments[index + 1]];
    segment.isFirst = !over || over.box !== segment.box || isBroken(over);
    segment.isLast = !next || next.box !== segment.box || isBroken(segment);
  });
  return segments;
}

interface RowProps {
  row: ComparedRow;
  before?: MarkdownNotes;
  after?: MarkdownNotes;
  parts: Record<Side, MarkdownParts>;
  hasHeads: Record<Side, boolean>;
  frame?: CellFrame;
}

const sameFrame = (one: CellFrame | undefined, other: CellFrame | undefined): boolean =>
  one === other || Boolean(one && other && one.id === other.id && one.isFirst === other.isFirst && one.isLast === other.isLast && !one.corner && !other.corner);

/** Drawn again only when something on it changed: a long paper has a thousand of them, and every letter of a comment is a new drawing of the text. */
const Row = memo(({ row: { before: left, after: right, isSame, marks }, before, after, parts, hasHeads, frame }: RowProps): JSX.Element => (
  <>
    <ComparisonCell side="before" row={left} isSame={Boolean(isSame)} marks={marks?.before} notes={before} parts={parts.before} hasHeads={hasHeads.before} hasLines isApart />
    <ComparisonCell side="after" row={right} isSame={Boolean(isSame)} marks={marks?.after} notes={after} parts={parts.after} hasHeads={hasHeads.after} hasLines frame={frame} />
  </>
), (one, other) => one.row === other.row && one.parts === other.parts && one.hasHeads.before === other.hasHeads.before && one.hasHeads.after === other.hasHeads.after
  && sameNotes(one.before, other.before) && sameNotes(one.after, other.after) && sameFrame(one.frame, other.frame));
Row.displayName = "ComparedRow";

interface ComparedTextProps {
  rows: readonly ComparedRow[];
  /** What stands on the two texts: on the first only marks, and what is said under its words. */
  before: MarkdownNotes;
  after: MarkdownNotes;
  parts: Record<Side, MarkdownParts>;
  /** The line that folded text of the first one is, beside that of the second. */
  foldedBefore: (rows: readonly DocumentRow[], box: MarkdownBox) => ReactNode;
}

/**
 * Two texts of a paper side by side with all that stands on them. The second
 * is the paper's own, as NotedMarkdown draws it: its words are commented on,
 * changed and locked here. A question, or a request in the place of some
 * rows, stands across from what the first text has there.
 */
export const ComparedText = ({ rows, before, after, parts, foldedBefore }: ComparedTextProps): JSX.Element => {
  const headed = useMemo(() => headedRows(rows), [rows]);
  const sides = useMemo((): Record<Side, MarkdownParts> => {
    const partsOf = (own: MarkdownParts): MarkdownParts => ({ ...own, code: drawCode, table: (table) => table });
    return { before: partsOf(parts.before), after: partsOf(parts.after) };
  }, [parts.before, parts.after]);
  const all = useRef<HTMLDivElement>(null);
  // A selection goes down its own text, not across both (the styles of `data-selecting`).
  const keepToSide = ({ target }: PointerEvent): void => {
    const side = (target as Element).closest<HTMLElement>(".compared-text > * > [data-side]")?.dataset.side;
    if (side && all.current) all.current.dataset.selecting = side;
  };
  const notesOf = (row: DocumentRow | undefined, notes: MarkdownNotes): MarkdownNotes | undefined => row && { ...notesWithin(notes, { ...row.placed, until: row.placed.end }), under: [], parts: undefined };
  const hasHeadsOf = ({ before: left, after: right }: ComparedRow): Record<Side, boolean> => ({ before: left !== undefined && headed.has(left), after: right !== undefined && headed.has(right) });
  const cellOf = (side: Side, row: ComparedRow): JSX.Element | null => (row[side]
    ? <ComparisonCell key={keyOf(row)} side={side} row={row[side]} isSame={row.isSame ?? false} marks={row.marks?.[side]} notes={notesOf(row[side], side === "before" ? before : after)} parts={sides[side]} hasHeads={hasHeadsOf(row)[side]} hasLines isApart={side === "before"} />
    : null);
  const draw = ({ type, rows: own, box, isFirst = false, isLast = false, ids }: Segment): JSX.Element => {
    const frame = box && { id: box.id, isFirst, isLast, corner: isFirst ? box.drawn : undefined };
    if (type === "row") return <Row row={own[0]!} before={notesOf(own[0]!.before, before)} after={notesOf(own[0]!.after, after)} parts={sides} hasHeads={hasHeadsOf(own[0]!)} frame={frame} />;
    if (type === "instead") {
      return (
        <>
          <div data-side="before">{own.map((row) => cellOf("before", row))}</div>
          <div className="comparison-cell compared-instead" data-side="after" {...frameOf(frame)}>
            <div>{ids!.map((id) => <Fragment key={id}>{after.drawUnder(id)}</Fragment>)}</div>
            {frame?.corner && <span className="comparison-corner">{frame.corner}</span>}
          </div>
        </>
      );
    }
    const folded = (side: Side, line: ReactNode): JSX.Element => (
      <div className="compared-folded" data-side={side} data-apart={side === "before" ? "before" : undefined}>
        {line && <div className="locked-box" data-mark={box!.id} data-folded="true">{own.map((row) => cellOf(side, row))}{line}</div>}
      </div>
    );
    const left = own.flatMap((row) => row.before ?? []);
    return <>{folded("before", left.length > 0 && foldedBefore(left, box!))}{folded("after", box!.drawn)}</>;
  };
  const underOf = (ids: readonly string[], side: Side): JSX.Element => <div className="compared-under" data-side={side}>{ids.map((id) => <Fragment key={id}>{(side === "before" ? before : after).drawUnder(id)}</Fragment>)}</div>;
  return (
    <div ref={all} className="compared-text" onPointerDownCapture={keepToSide}>
      {segmentsOf(rows, before, after).map((segment) => {
        const { key, type, under } = segment;
        // What is said within folded text goes with it: what waits for her keeps it open.
        const isUnder = type !== "folded" && under.before.length + under.after.length > 0;
        return <div key={key} className="compared-row">{draw(segment)}{isUnder && <>{underOf(under.before, "before")}{underOf(under.after, "after")}</>}</div>;
      })}
    </div>
  );
};
