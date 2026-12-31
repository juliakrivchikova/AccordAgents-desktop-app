import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";

import { fileChangeHunks } from "../../../shared/fileChanges";
import { t, useLocale } from "@/renderer/lib/i18n";
import { attachCommentPlus, PLUS_IN_DIFF } from "../comments/comment-plus";
import { rowOfComment, type DrawnLine } from "../comments/comment-place";
import { CommentItem } from "../comments/comment-item";
import type { FileComment, FileComments } from "../comments/use-file-comments";
import type { PatchToken } from "./patch-highlight";
import { cn } from "@/lib/utils";

export interface PatchRow {
  kind: "add" | "del" | "ctx";
  oldNumber?: number;
  newNumber?: number;
  text: string;
}

/** The rows of a recorded patch with the line numbers before and after. */
export function patchRows(patch: string | undefined): PatchRow[][] {
  return fileChangeHunks(patch).map((hunk) => {
    let oldNumber = hunk.oldStart;
    let newNumber = hunk.newStart;
    const rows: PatchRow[] = [];
    for (const line of hunk.lines) {
      const sign = line[0];
      const text = line.slice(1);
      if (sign === "+") rows.push({ kind: "add", newNumber: newNumber++, text });
      else if (sign === "-") rows.push({ kind: "del", oldNumber: oldNumber++, text });
      else if (sign === " ") rows.push({ kind: "ctx", oldNumber: oldNumber++, newNumber: newNumber++, text });
      // "\ No newline at end of file" is about the line above it: not a row.
    }
    return rows;
  });
}

/** The hunks cut to their first `limit` rows, and how many rows are left out. */
export function limitPatchRows(hunks: readonly PatchRow[][], limit: number | undefined): { hunks: PatchRow[][]; hidden: number } {
  if (limit === undefined) return { hunks: [...hunks], hidden: 0 };
  const kept: PatchRow[][] = [];
  let left = limit;
  let hidden = 0;
  for (const rows of hunks) {
    if (left > 0) kept.push(rows.slice(0, left));
    hidden += Math.max(0, rows.length - Math.max(left, 0));
    left -= rows.length;
  }
  return { hunks: kept, hidden };
}

const SIGN: Record<PatchRow["kind"], string> = { add: "+", del: "−", ctx: "" };

/** The file's language colors for the rows, once its parser has loaded (with the editor's code, on demand). */
function usePatchColors(filename: string | undefined, hunks: readonly PatchRow[][]): PatchToken[][][] | undefined {
  const [colors, setColors] = useState<{ hunks: readonly PatchRow[][]; tokens: PatchToken[][][] }>();
  useEffect(() => {
    if (!filename || hunks.length === 0) return undefined;
    let cancelled = false;
    void import("./patch-highlight")
      .then(({ highlightPatchRows }) => highlightPatchRows(filename, hunks))
      .then((tokens) => { if (!cancelled && tokens) setColors({ hunks, tokens }); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [filename, hunks]);
  return colors?.hunks === hunks ? colors.tokens : undefined;
}

const NUMBERED = { add: "added", del: "removed", ctx: undefined } as const;

function drawnLine({ kind, oldNumber, newNumber, text }: PatchRow): DrawnLine {
  return { ...(NUMBERED[kind] ? { kind: NUMBERED[kind] } : {}), ...(oldNumber === undefined ? {} : { old: oldNumber }), ...(newNumber === undefined ? {} : { new: newNumber }), text };
}

/** The comments of a recorded change: under which row each stands, the rows
 *  being commented on, and the "+" of the row under the pointer. Rows count
 *  through all the hunks; a comment's lines are of one hunk. */
function usePatchComments(all: readonly PatchRow[][], changeOf: string | undefined, comments: FileComments | undefined) {
  const rows = useMemo(() => all.flat().map(drawnLine), [all]);
  const hunkOf = useMemo(() => all.flatMap((hunk, index) => hunk.map(() => index)), [all]);
  const [drag, setDrag] = useState<{ from: number; to: number }>();
  const under = useMemo(() => {
    const placed = new Map<number, FileComment[]>();
    for (const item of comments?.items ?? []) {
      const row = rowOfComment(rows, item.place, item.place.changeOf === changeOf);
      if (row !== undefined) placed.set(row, [...placed.get(row) ?? [], item]);
    }
    return placed;
  }, [comments?.items, rows, changeOf]);
  const picked = useMemo(() => {
    const marked = new Set<number>();
    const mark = (from: number, to: number): void => { for (let row = Math.min(from, to); row <= Math.max(from, to); row += 1) marked.add(row); };
    if (drag) mark(drag.from, drag.to);
    for (const [row, items] of under) for (const { draft, place } of items) if (draft) mark(row - place.lines.length - (place.linesLeftOut ?? 0) + 1, row);
    return marked;
  }, [drag, under]);

  const area = useRef<HTMLDivElement>(null);
  const start = comments?.start;
  useEffect(() => {
    const host = area.current;
    if (!host || !start) return undefined;
    return attachCommentPlus<number>(host, {
      rowAt: ({ y }, from) => {
        const lines = [...host.querySelectorAll<HTMLElement>(".file-patch-line")]
          .filter((line) => from === undefined || hunkOf[Number(line.dataset.row)] === hunkOf[from]);
        const line = lines.find((candidate) => y < candidate.getBoundingClientRect().bottom) ?? (from === undefined ? undefined : lines[lines.length - 1]);
        const box = line?.getBoundingClientRect();
        if (!line || !box || (from === undefined && y < box.top)) return undefined;
        return { row: Number(line.dataset.row), top: box.top, left: line.firstElementChild!.getBoundingClientRect().right - PLUS_IN_DIFF };
      },
      onDrag: setDrag,
      onPick: ({ from, to }) => start(rows.slice(Math.min(from, to), Math.max(from, to) + 1))
    });
  }, [start, rows, hunkOf]);
  return { area, under, picked };
}

/**
 * A change as the reply recorded it, read-only: its hunks with both line
 * numbers, colored by the file's language. Shown where the file itself
 * cannot be (it is on a member's cloud machine, deleted, or changed since
 * in the places the change touched), and for every file in Review, where a
 * long change shows its first `rowLimit` rows until "N more lines" is clicked
 * (one with a comment past them shows whole).
 */
export const RecordedPatchView = (props: { patch?: string; filename?: string; rowLimit?: number; changeOf?: string; comments?: FileComments }): JSX.Element => {
  useLocale();
  const all = useMemo(() => patchRows(props.patch), [props.patch]);
  const colors = usePatchColors(props.filename, all);
  const [showAll, setShowAll] = useState(false);
  const { comments } = props;
  const { area, under, picked } = usePatchComments(all, props.changeOf, comments);
  const whole = showAll || [...under.keys()].some((row) => row >= (props.rowLimit ?? Infinity));
  const shown = useMemo(() => limitPatchRows(all, whole ? undefined : props.rowLimit), [all, whole, props.rowLimit]);
  const firstRows = useMemo(() => all.map((_, index) => all.slice(0, index).reduce((sum, hunk) => sum + hunk.length, 0)), [all]);
  // The number columns fit the longest number of the whole change, so they keep their width when the rest opens.
  const digits = useMemo(() => String(Math.max(0, ...all.flat().map((row) => Math.max(row.oldNumber ?? 0, row.newNumber ?? 0)))).length, [all]);
  return (
    <>
    <div ref={area} className="file-patch" data-testid="file-patch" style={{ "--patch-digits": digits } as CSSProperties}>
      {shown.hunks.map((rows, index) => (
        <div key={index} className="file-patch-hunk">
          {rows.map((row, rowIndex) => {
            const at = firstRows[index]! + rowIndex;
            return (
              <Fragment key={rowIndex}>
                <div className={cn("file-patch-line", picked.has(at) && "is-commented")} data-kind={row.kind} data-row={at}>
                  <span className="file-patch-number">{row.oldNumber ?? ""}</span>
                  <span className="file-patch-number">{row.newNumber ?? ""}</span>
                  <span className="file-patch-sign" aria-hidden>{SIGN[row.kind]}</span>
                  <span className="file-patch-text">
                    {colors?.[index]?.[rowIndex]?.map((token, tokenIndex) => (
                      token.className ? <span key={tokenIndex} className={token.className}>{token.text}</span> : token.text
                    )) ?? row.text}
                  </span>
                </div>
                {comments && under.get(at)?.map((item) => <div key={item.id} className="comment-slot"><CommentItem item={item} comments={comments} /></div>)}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
    {shown.hidden > 0 && (
      <button type="button" className="file-patch-more" onClick={() => setShowAll(true)}>
        <CaretRightIcon size={12} aria-hidden />
        {shown.hidden === 1 ? t("1 more line") : t("{count} more lines", { count: shown.hidden })}
      </button>
    )}
    </>
  );
};
