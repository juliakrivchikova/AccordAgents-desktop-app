import { useMemo } from "react";

import { fileChangeHunks } from "../../../shared/fileChanges";

interface PatchRow {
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

const SIGN: Record<PatchRow["kind"], string> = { add: "+", del: "−", ctx: "" };

/**
 * A change as the reply recorded it, read-only: its hunks with both line
 * numbers. Shown where the file itself cannot be (it is on a member's cloud
 * machine, deleted, or changed since in the places the change touched), and
 * for every file in Review.
 */
export const RecordedPatchView = (props: { patch?: string }): JSX.Element => {
  const hunks = useMemo(() => patchRows(props.patch), [props.patch]);
  return (
    <div className="file-patch" data-testid="file-patch">
      {hunks.map((rows, index) => (
        <div key={index} className="file-patch-hunk">
          {rows.map((row, rowIndex) => (
            <div key={rowIndex} className="file-patch-line" data-kind={row.kind}>
              <span className="file-patch-number">{row.oldNumber ?? ""}</span>
              <span className="file-patch-number">{row.newNumber ?? ""}</span>
              <span className="file-patch-sign" aria-hidden>{SIGN[row.kind]}</span>
              <span className="file-patch-text">{row.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
};
