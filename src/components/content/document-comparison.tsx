import { ArrowsOutSimpleIcon } from "@phosphor-icons/react";
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ComparedPlace, ComparedRow, ComparisonPart, DocumentComparison, FoldedRows } from "../../shared/documentComparison";
import type { DocumentRow } from "../../shared/documentRows";
import type { DecisionCard } from "../../shared/types";
import { ComparisonCell, drawCode, headedRows, NO_MARKS, type OwnMarks, type Side } from "./comparison-cell";
import type { MarkdownParts } from "./markdown";

/** What the app says around the two texts, in its language. */
export interface ComparisonWords {
  before: string;
  after: string;
  /** Under a long one, which scrolls in its place. */
  open: string;
  unchanged: (lines: number) => string;
  removed: (lines: number) => string;
}

type SideParts = Record<Side, MarkdownParts>;

/** A higher one scrolls in its place, 400 high (document-comparison.css). */
const SCROLLS_OVER = 440;

export type ComparisonQuestion = (card: DecisionCard, side: Side) => JSX.Element;

/** What the arrows through a comparison stop at: each place that changed. */
export const PLACE_ID = "place:";

interface DocumentComparisonViewProps {
  comparison: DocumentComparison;
  parts: MarkdownParts;
  words: ComparisonWords;
  /** The marks of the first text, where it is the paper's own and stands here instead of it. */
  own?: OwnMarks;
  /** By itself in a window: with the numbers of the lines. */
  whole?: boolean;
  /** Opens it whole: then a long one scrolls in its place, with a button for that under it. */
  onOpen?: () => void;
  /** Draws a question to the User that one of the texts has; without it, its words alone. */
  question?: ComparisonQuestion;
}

/**
 * Two texts of a document side by side as they read, one under the other
 * where there is no room: what a member asks to change in locked text, and
 * what a new version changed. Its words are no text of the paper it stands in:
 * they are not commented on or locked there (`data-apart`). A long one
 * scrolls where it stands (the User, 2027-01-02), and at its end the paper
 * goes on.
 */
export const DocumentComparisonView = ({ comparison, parts, words, own = NO_MARKS, whole = false, onOpen, question }: DocumentComparisonViewProps): JSX.Element => {
  const { places, folds } = comparison;
  const drawn = useMemo((): SideParts => {
    const partsOf = (side: Side): MarkdownParts => ({ ...parts, code: drawCode, card: question ? (card) => question(card, side) : drawQuestion, table: (table) => table });
    return { before: partsOf("before"), after: partsOf("after") };
  }, [parts, question]);
  const area = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const isLong = useLong(rows, Boolean(onOpen), comparison);
  const showMore = useMore(area, rows, isLong);
  // Of several places in a long one the largest goes first: it is what is seen before it is scrolled.
  const main = places.reduce((best, { size }, index) => (size > places[best]!.size ? index : best), 0);
  // What she opened in it keeps its place.
  const [kept, setKept] = useState<{ comparison: DocumentComparison; isReordered: boolean }>();
  const isReordered = kept?.comparison === comparison ? kept.isReordered : isLong && main > 0;
  const order = isReordered ? [main, ...places.keys()].filter((index, at) => at === 0 || index !== main) : [...places.keys()];
  const drawRows = (rowsOf: readonly ComparedRow[], headed = headedRows(rowsOf)): JSX.Element => <Rows rows={rowsOf} headed={headed} parts={drawn} own={own} whole={whole} />;
  const drawFold = (fold: ComparisonPart | undefined): JSX.Element | null => (fold && "lines" in fold ? <Folded part={fold} words={words} draw={drawRows} onOpen={() => setKept({ comparison, isReordered })} /> : null);
  const drawPlace = ({ parts: all }: ComparedPlace): JSX.Element[] => {
    const headed = headedRows(all.flatMap((part) => ("lines" in part ? [] : part.rows)));
    return all.map((part, index) => <Fragment key={index}>{"lines" in part ? drawFold(part) : drawRows(part.rows, headed)}</Fragment>);
  };
  const names = <div className="comparison-names" aria-hidden><span>{words.before}</span><span>{words.after}</span></div>;
  const scrolls = whole || isLong;
  return (
    <div className="comparison" data-apart="" data-whole={whole || undefined} data-scrolls={scrolls || undefined}>
      {!scrolls && names}
      <div ref={area} className="comparison-window" data-long={isLong || undefined} tabIndex={scrolls ? 0 : undefined} onScroll={isLong ? showMore : undefined}>
        {/* In what scrolls, so that they stand over their columns beside its scrollbar too. */}
        {scrolls && names}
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
      {isLong && <button type="button" className="comparison-open" onClick={onOpen}><ArrowsOutSimpleIcon size={14} aria-hidden />{words.open}</button>}
    </div>
  );
};

/** Runs at once, and again whenever `rows` have another height. */
function useHeight(rows: RefObject<HTMLDivElement>, measure: () => void, when: readonly unknown[]): void {
  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const sizes = new ResizeObserver(measure);
    sizes.observe(rows.current!);
    return () => sizes.disconnect();
  }, when);
}

/** Whether it is too long to stand whole where it is. */
function useLong(rows: RefObject<HTMLDivElement>, canOpen: boolean, comparison: DocumentComparison): boolean {
  const [isLong, setLong] = useState(false);
  useHeight(rows, () => setLong(canOpen && rows.current!.offsetHeight > SCROLLS_OVER), [canOpen, comparison]);
  return isLong;
}

/** Marks what scrolls while there is more under it: its last lines fade out then. Call the answer as it scrolls. */
function useMore(area: RefObject<HTMLDivElement>, rows: RefObject<HTMLDivElement>, isLong: boolean): () => void {
  const show = (): void => {
    const { scrollHeight, scrollTop, clientHeight } = area.current!;
    area.current!.toggleAttribute("data-more", isLong && scrollHeight - scrollTop - clientHeight > 1);
  };
  useHeight(rows, show, [isLong]);
  return show;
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
          <ComparisonCell side="before" row={before} isSame={isSame} marks={marks?.before} notes={own} parts={parts.before} hasLines={whole} hasHeads={before !== undefined && headed.has(before)} />
          <ComparisonCell side="after" row={after} isSame={isSame} marks={marks?.after} parts={parts.after} hasLines={whole} hasHeads={after !== undefined && headed.has(after)} />
        </Fragment>
      ))}
    </div>
  );
};

const drawQuestion: MarkdownParts["card"] = ({ question }) => <span className="comparison-question">{question}</span>;
