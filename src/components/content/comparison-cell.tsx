import type { ReactNode } from "react";
import type { ComparedRow } from "../../shared/documentComparison";
import type { DocumentRow, ShownPart } from "../../shared/documentRows";
import { Block, type MarkdownParts } from "./markdown";
import { notesWithin, type MarkdownNotes } from "./markdown-notes";

export type Side = "before" | "after";

/** What is marked on the words of a paper besides what is compared. */
export type OwnMarks = Pick<MarkdownNotes, "marks" | "removed">;

export const NO_MARKS: OwnMarks = { marks: [], removed: [] };

/** The rows with which a table or code begins on their side: only there its heads, or its language, are drawn. */
export function headedRows(rows: readonly ComparedRow[]): ReadonlySet<DocumentRow> {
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

/** The frame of locked text around rows that stand one under another: each has a part of it. */
export interface CellFrame {
  id: string;
  isFirst: boolean;
  isLast: boolean;
  /** What stands in its corner, in the first row. */
  corner?: ReactNode;
}

interface ComparisonCellProps {
  side: Side;
  row?: DocumentRow;
  isSame: boolean;
  marks?: readonly { from: number; to: number }[];
  /** What else stands on its words; what stands under them is no part of the cell. */
  notes?: OwnMarks & Partial<MarkdownNotes>;
  parts: MarkdownParts;
  /** With the number of its line. */
  hasLines: boolean;
  hasHeads: boolean;
  frame?: CellFrame;
  /** Its words are those of the earlier text, and can be commented on as such (selectedText). */
  isApart?: boolean;
}

const nothing = (): null => null;
const NO_NOTES: MarkdownNotes = { ...NO_MARKS, boxes: [], under: [], drawUnder: nothing, drawIn: nothing };

/** How a cell within a locked piece says so to the styles. */
export const frameOf = (frame: CellFrame | undefined): object =>
  frame ? { "data-mark": frame.id, "data-lock": [frame.isFirst ? "first" : "", frame.isLast ? "last" : ""].join(" ").trim(), "data-corner": frame.corner ? "" : undefined } : {};

/** One row of one of two texts that are compared. */
export const ComparisonCell = ({ side, row, isSame, marks = [], notes: own = NO_MARKS, parts, hasLines, hasHeads, frame, isApart = false }: ComparisonCellProps): JSX.Element => {
  const isGone = side === "before";
  const apart = isApart ? "before" : undefined;
  if (!row) return <div className="comparison-cell" data-side={side} data-none="" data-apart={apart} {...frameOf(frame)} />;
  const { block, at, end } = row.placed;
  const within: Pick<ShownPart, "at" | "end" | "until"> = { at, end, until: end };
  const notes = notesWithin({ ...NO_NOTES, ...own, under: [], marks: [...own.marks, ...marks.map(({ from, to }) => ({ id: `${from}`, from, to, className: "comparison-words" }))] }, within);
  return (
    // What stayed is read once.
    <div className="comparison-cell" data-side={side} data-changed={!isSame || undefined} data-kind={row.kind} data-apart={apart} role={isSame ? undefined : isGone ? "deletion" : "insertion"} aria-hidden={(isSame && isGone) || undefined} {...frameOf(frame)}>
      {hasLines && <span className="comparison-line" aria-hidden>{row.line}</span>}
      <span className="comparison-sign" aria-hidden>{isSame ? null : isGone ? "−" : "+"}</span>
      <div className="comparison-text" data-no-heads={(row.kind === "table" && !hasHeads) || undefined}>
        {hasHeads && row.kind === "code" && block.type === "code" && block.language && <span className="comparison-language">{block.language}</span>}
        <Block block={block} parts={parts} placed={row.placed} notes={notes} />
      </div>
      {frame?.corner && <span className="comparison-corner">{frame.corner}</span>}
    </div>
  );
};

export const drawCode: MarkdownParts["code"] = (content, _language, words) => <code className="comparison-code">{words ?? content}</code>;
