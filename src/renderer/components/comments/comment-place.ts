import type { CommentedLine, FileCommentPlace } from "../../../shared/types";

/** One line of a file or a change as it is drawn. */
export type DrawnLine = Pick<CommentedLine, "kind" | "old" | "new" | "text">;

/** Where a run of lines stands now: its first index, the nearest to `near`
 *  of `count` lines; undefined where none reads the same. */
export function nearestRun(count: number, textAt: (index: number) => string, texts: readonly string[], near: number): number | undefined {
  const reads = (at: number): boolean => at >= 0 && at + texts.length <= count && texts.every((text, offset) => textAt(at + offset) === text);
  for (let distance = 0; distance <= Math.max(near, count - near); distance += 1) {
    if (reads(near - distance)) return near - distance;
    if (reads(near + distance)) return near + distance;
  }
  return undefined;
}

/**
 * Which of a recorded change's lines a comment stands under. A comment made
 * on this change is found by its text, however the numbers have moved since;
 * one made elsewhere on the file only where the change shows those very lines.
 */
export function rowOfComment(rows: readonly DrawnLine[], place: Pick<FileCommentPlace, "lines" | "linesLeftOut">, ownChange: boolean): number | undefined {
  const { lines } = place;
  const first = lines[0];
  if (!first) return undefined;
  const removed = first.kind === "removed";
  const numbered = (row: DrawnLine): boolean => (removed ? row.kind === "removed" && row.old === first.old : row.kind !== "removed" && row.new === first.new);
  const at = rows.findIndex(numbered);
  const run = nearestRun(rows.length, (index) => rows[index]!.text, lines.map(({ text }) => text), Math.max(0, at));
  if (run === undefined || (!ownChange && run !== at)) return undefined;
  // A long selection keeps its first lines only (COMMENT_LINES_MAX): the comment stands under the last it was made on.
  return Math.min(run + lines.length + (place.linesLeftOut ?? 0), rows.length) - 1;
}
