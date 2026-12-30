import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";

import { fileChangeHunks } from "../../../shared/fileChanges";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { PatchToken } from "./patch-highlight";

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

/**
 * A change as the reply recorded it, read-only: its hunks with both line
 * numbers, colored by the file's language. Shown where the file itself
 * cannot be (it is on a member's cloud machine, deleted, or changed since
 * in the places the change touched), and for every file in Review, where a
 * long change shows its first `rowLimit` rows until "N more lines" is clicked.
 */
export const RecordedPatchView = (props: { patch?: string; filename?: string; rowLimit?: number }): JSX.Element => {
  useLocale();
  const all = useMemo(() => patchRows(props.patch), [props.patch]);
  const colors = usePatchColors(props.filename, all);
  const [showAll, setShowAll] = useState(false);
  const shown = useMemo(() => limitPatchRows(all, showAll ? undefined : props.rowLimit), [all, showAll, props.rowLimit]);
  // The number columns fit the longest number of the whole change, so they keep their width when the rest opens.
  const digits = useMemo(() => String(Math.max(0, ...all.flat().map((row) => Math.max(row.oldNumber ?? 0, row.newNumber ?? 0)))).length, [all]);
  return (
    <>
    <div className="file-patch" data-testid="file-patch" style={{ "--patch-digits": digits } as CSSProperties}>
      {shown.hunks.map((rows, index) => (
        <div key={index} className="file-patch-hunk">
          {rows.map((row, rowIndex) => (
            <div key={rowIndex} className="file-patch-line" data-kind={row.kind}>
              <span className="file-patch-number">{row.oldNumber ?? ""}</span>
              <span className="file-patch-number">{row.newNumber ?? ""}</span>
              <span className="file-patch-sign" aria-hidden>{SIGN[row.kind]}</span>
              <span className="file-patch-text">
                {colors?.[index]?.[rowIndex]?.map((token, tokenIndex) => (
                  token.className ? <span key={tokenIndex} className={token.className}>{token.text}</span> : token.text
                )) ?? row.text}
              </span>
            </div>
          ))}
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
