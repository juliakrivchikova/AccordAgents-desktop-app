import { ArrowsOutSimpleIcon } from "@phosphor-icons/react";
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { decisionCardOf } from "../../shared/decisionCards";
import type { ComparedPlace, ComparedRow, ComparisonPart, DocumentComparison, FoldedRows } from "../../shared/documentComparison";
import type { DocumentRow } from "../../shared/documentRows";
import type { DecisionCard } from "../../shared/types";
import { Block, type MarkdownParts } from "./markdown";
import { notesWithin, type MarkdownNotes } from "./markdown-notes";

/** What the app says around the two texts, in its language. */
export interface ComparisonWords {
  before: string;
  after: string;
  /** Under a long one that is cut. */
  open: string;
  unchanged: (lines: number) => string;
  removed: (lines: number) => string;
}

export type Side = "before" | "after";
type SideParts = Record<Side, MarkdownParts>;

const NO_MARKS: OwnMarks = { marks: [], removed: [] };

/** Higher than the first it is cut to the second; the lines under the cut fade out. */
const CUT_OVER = 440;
const CUT_TO = 400;

/** What the arrows through a comparison stop at: each place that changed. */
export const PLACE_ID = "place:";

/** What is marked on the words of a paper besides what is compared. */
export type OwnMarks = Pick<MarkdownNotes, "marks" | "removed">;

interface DocumentComparisonViewProps {
  comparison: DocumentComparison;
  parts: MarkdownParts;
  words: ComparisonWords;
  /** The marks of the first text, where it is the paper's own and stands here instead of it. */
  own?: OwnMarks;
  /** By itself in a window: with the numbers of the lines. */
  whole?: boolean;
  /** Opens it whole: then a long one is cut. */
  onOpen?: () => void;
  /** Draws a question to the User that one of the texts has; without it, its words alone. */
  question?: (card: DecisionCard, side: Side) => JSX.Element;
}

/**
 * Two texts of a document side by side as they read, one under the other
 * where there is no room: what a member asks to change in locked text, and
 * what a new version changed. Its words are no text of the paper it stands in:
 * they are not commented on or locked there (`data-apart`).
 */
export const DocumentComparisonView = ({ comparison, parts, words, own = NO_MARKS, whole = false, onOpen, question }: DocumentComparisonViewProps): JSX.Element => {
  const { places, folds } = comparison;
  const drawn = useMemo((): SideParts => {
    const partsOf = (side: Side): MarkdownParts => ({ ...parts, code: drawCode, card: question ? (card) => question(card, side) : drawQuestion, table: (table) => table });
    return { before: partsOf("before"), after: partsOf("after") };
  }, [parts, question]);
  const rows = useRef<HTMLDivElement>(null);
  const isCut = useCut(rows, Boolean(onOpen), comparison);
  // Of several places in a long one the largest goes first: it is what is seen over the cut.
  const main = places.reduce((best, { size }, index) => (size > places[best]!.size ? index : best), 0);
  // What she opened in it keeps its place.
  const [kept, setKept] = useState<{ comparison: DocumentComparison; isReordered: boolean }>();
  const isReordered = kept?.comparison === comparison ? kept.isReordered : isCut && main > 0;
  const order = isReordered ? [main, ...places.keys()].filter((index, at) => at === 0 || index !== main) : [...places.keys()];
  const drawRows = (rowsOf: readonly ComparedRow[], headed = headedRows(rowsOf)): JSX.Element => <Rows rows={rowsOf} headed={headed} parts={drawn} own={own} whole={whole} />;
  const drawFold = (fold: ComparisonPart | undefined): JSX.Element | null => (fold && "lines" in fold ? <Folded part={fold} words={words} draw={drawRows} onOpen={() => setKept({ comparison, isReordered })} /> : null);
  const drawPlace = ({ parts: all }: ComparedPlace): JSX.Element[] => {
    const headed = headedRows(all.flatMap((part) => ("lines" in part ? [] : part.rows)));
    return all.map((part, index) => <Fragment key={index}>{"lines" in part ? drawFold(part) : drawRows(part.rows, headed)}</Fragment>);
  };
  const names = <div className="comparison-names" aria-hidden><span>{words.before}</span><span>{words.after}</span></div>;
  return (
    <div className="comparison" data-apart="" data-whole={whole || undefined}>
      {!whole && names}
      <div className="comparison-window" data-cut={isCut || undefined} tabIndex={whole ? 0 : undefined}>
        {/* In what scrolls, so that they stand over their columns beside its scrollbar too. */}
        {whole && names}
        <div ref={rows}>
          {order.map((index, at) => (
            <Fragment key={index}>
              {!isReordered ? drawFold(folds[index]) : at > 0 && <div className="comparison-fold" aria-hidden>⋯</div>}
              <div data-mark={`${PLACE_ID}${index}`}>{drawPlace(places[index]!)}</div>
            </Fragment>
          ))}
          {!isReordered && drawFold(folds[places.length])}
        </div>
      </div>
      {isCut && <button type="button" className="comparison-open" onClick={onOpen}><ArrowsOutSimpleIcon size={14} aria-hidden />{words.open}</button>}
    </div>
  );
};

/** Whether it is cut. What stands under the cut takes no focus. */
function useCut(rows: RefObject<HTMLDivElement>, canCut: boolean, comparison: DocumentComparison): boolean {
  const [isCut, setCut] = useState(false);
  useLayoutEffect(() => {
    const all = rows.current!;
    const measure = (): void => {
      const cut = canCut && all.offsetHeight > CUT_OVER;
      setCut(cut);
      const edge = all.getBoundingClientRect().top + CUT_TO;
      for (const row of all.querySelectorAll(".comparison-cell, .comparison-fold")) row.toggleAttribute("inert", cut && row.getBoundingClientRect().top >= edge);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const sizes = new ResizeObserver(measure);
    sizes.observe(all);
    return () => sizes.disconnect();
  }, [rows, canCut, isCut, comparison]);
  return isCut;
}

/** Lines folded to one, until they are asked for. */
interface FoldedProps {
  part: FoldedRows;
  words: ComparisonWords;
  draw: (rows: readonly ComparedRow[]) => ReactNode;
  onOpen: () => void;
}

const Folded = ({ part: { type, rows, lines }, words, draw, onOpen }: FoldedProps): JSX.Element => {
  const [isOpen, setOpen] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const open = (): void => {
    setOpen(true);
    onOpen();
    // The line that was pressed is gone: the keys go on from its place.
    block.current?.focus({ preventScroll: true });
  };
  const isRemoved = type === "removed";
  return (
    <div ref={block} tabIndex={-1} className="comparison-folded">
      {isOpen ? draw(rows) : (
        <div className={isRemoved ? "comparison-rows" : undefined}>
          <button type="button" className="comparison-fold" data-removed={isRemoved || undefined} aria-expanded={false} onClick={open}>
            {isRemoved && <span className="comparison-sign" aria-hidden>−</span>}
            <span aria-hidden>⋯</span>
            {isRemoved ? words.removed(lines) : words.unchanged(lines)}
          </button>
          {isRemoved && <div className="comparison-cell" data-none="" />}
        </div>
      )}
    </div>
  );
};

/** The rows with which a table or code begins on their side: only there its heads, or its language, are drawn. */
function headedRows(rows: readonly ComparedRow[]): ReadonlySet<DocumentRow> {
  const headed = new Set<DocumentRow>();
  for (const side of ["before", "after"] as const) {
    let last: number | undefined;
    for (const { [side]: row } of rows) {
      if (!row) continue;
      if (row.block !== last) headed.add(row);
      last = row.block;
    }
  }
  return headed;
}

interface RowsProps {
  rows: readonly ComparedRow[];
  headed: ReadonlySet<DocumentRow>;
  parts: SideParts;
  own: OwnMarks;
  whole: boolean;
}

const Rows = ({ rows, headed, parts, own, whole }: RowsProps): JSX.Element => {
  const isPictures = rows.every(({ before, after }) => before?.kind === "picture" && after?.kind === "picture");
  return (
    <div className="comparison-rows" data-pictures={isPictures || undefined}>
      {rows.map(({ before, after, isSame = false, marks }, index) => (
        <Fragment key={index}>
          <Cell side="before" row={before} isSame={isSame} marks={marks?.before} own={own} parts={parts.before} whole={whole} hasHeads={before !== undefined && headed.has(before)} />
          <Cell side="after" row={after} isSame={isSame} marks={marks?.after} own={NO_MARKS} parts={parts.after} whole={whole} hasHeads={after !== undefined && headed.has(after)} />
        </Fragment>
      ))}
    </div>
  );
};

interface CellProps {
  side: Side;
  row?: DocumentRow;
  isSame: boolean;
  marks?: readonly { from: number; to: number }[];
  own: OwnMarks;
  parts: MarkdownParts;
  whole: boolean;
  hasHeads: boolean;
}

const nothing = (): null => null;
const NO_NOTES: MarkdownNotes = { ...NO_MARKS, boxes: [], under: [], drawUnder: nothing, drawIn: nothing };

const Cell = ({ side, row, isSame, marks = [], own, parts, whole, hasHeads }: CellProps): JSX.Element => {
  if (!row) return <div className="comparison-cell" data-side={side} data-none="" />;
  const isGone = side === "before";
  const { block, at, end } = row.placed;
  const notes = notesWithin({ ...NO_NOTES, removed: own.removed, marks: [...own.marks, ...marks.map(({ from, to }) => ({ id: `${from}`, from, to, className: "comparison-words" }))] }, { at, end, until: end });
  return (
    // What stayed is read once.
    <div className="comparison-cell" data-side={side} data-changed={!isSame || undefined} data-kind={row.kind} role={isSame ? undefined : isGone ? "deletion" : "insertion"} aria-hidden={(isSame && isGone) || undefined}>
      {whole && <span className="comparison-line" aria-hidden>{row.line}</span>}
      <span className="comparison-sign" aria-hidden>{isSame ? null : isGone ? "−" : "+"}</span>
      <div className="comparison-text" data-no-heads={(row.kind === "table" && !hasHeads) || undefined}>
        {hasHeads && block.type === "code" && block.language && !(parts.card && decisionCardOf(block)) && <span className="comparison-language">{block.language}</span>}
        <Block block={block} parts={parts} placed={row.placed} notes={notes} />
      </div>
    </div>
  );
};

const drawCode: MarkdownParts["code"] = (content, _language, words) => <code className="comparison-code">{words ?? content}</code>;
const drawQuestion: MarkdownParts["card"] = ({ question }) => <span className="comparison-question">{question}</span>;
