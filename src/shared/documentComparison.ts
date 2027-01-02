import { commonRuns } from "./commonRuns";
import { documentRows, type DocumentRow } from "./documentRows";
import { sameWords, tellingRuns, type DocumentWord } from "./documentWords";

/**
 * Two texts of a document side by side, as they read: what a member asks to
 * change in locked text, and what a version changed. Rows that stayed fold
 * away but for those right beside a change; a row and the one that took its
 * place stand beside each other, with the words that differ marked.
 */

/** Words that differ, as places in the text of their side. */
interface Differing { from: number; to: number }

/** A row of each text that stand beside each other; a side is absent where the other has nothing like it. */
export interface ComparedRow {
  before?: DocumentRow;
  after?: DocumentRow;
  isSame?: true;
  /** Absent where one was written anew: all of it differs. */
  marks?: { before: readonly Differing[]; after: readonly Differing[] };
}

/** Lines that stayed, or the text of a section that went, folded to one. */
export interface FoldedRows {
  type: "unchanged" | "removed";
  rows: readonly ComparedRow[];
  lines: number;
}

/** Rows that are drawn together: where there is one column, what was goes first, then what is. */
export type ComparisonPart = { type: "same" | "changed"; rows: readonly ComparedRow[] } | FoldedRows;

/** What stands between two folds of unchanged lines. */
export interface ComparedPlace {
  parts: readonly ComparisonPart[];
  /** How much of it changed, to tell the main place by. */
  size: number;
}

export interface DocumentComparison {
  places: readonly ComparedPlace[];
  /** The unchanged lines before each place, and after the last one. Those at the ends only in a comparison of the whole. */
  folds: readonly (FoldedRows | undefined)[];
  /** In lines, as the texts are written. */
  additions: number;
  deletions: number;
  /** Text only goes, or only pictures change. */
  kind: "text" | "removal" | "picture";
  /** What of the first text it shows, from the first change to the last; where nothing of it changes, `between` which two rows something comes. */
  place: { from: number; to: number } | { between: readonly [before?: DocumentRow, after?: DocumentRow] };
}

/** Less alike than this, two rows are no wordings of one. */
const ALIKE = 0.3;
/** More of a row than this changed: it was written anew. */
const ANEW = 0.6;
/** Past so many pairs of rows none are compared. */
const MAX_PAIRS = 40_000;
/** So many unchanged rows between two changes stay on screen. */
const KEPT_ROWS = 2;
/** So many rows of a section that went are shown under its heading. */
const SHOWN_REMOVED = 3;
/** A picture among changed words, in signs of text. */
const PICTURE_SIZE = 80;

const wordsOf = ({ words, placed }: DocumentRow): string[] => words.filter(({ blank }) => !blank).map(({ key }) => key.slice(key.lastIndexOf("\n") + 1).toLowerCase()).concat(placed.card ? [placed.card.question] : []);

/** How many of their words two rows share, from 0 to 1. */
function likeness(one: readonly string[], other: readonly string[]): number {
  const left = new Map<string, number>();
  for (const word of one) left.set(word, (left.get(word) ?? 0) + 1);
  let same = 0;
  for (const word of other) {
    const count = left.get(word) ?? 0;
    if (count > 0) same += 1;
    left.set(word, count - 1);
  }
  return one.length + other.length === 0 ? 0 : (2 * same) / (one.length + other.length);
}

/** Prose may become another kind of prose; a table, code, a picture or a question is compared only with its own kind. */
const isProse = ({ kind }: DocumentRow): boolean => kind === "paragraph" || kind === "heading" || kind === "item";
const canPair = (one: DocumentRow, other: DocumentRow): boolean => one.kind === other.kind || (isProse(one) && isProse(other));

/** Rows that went and rows that came between two that stayed, each beside the one it became. */
function paired(gone: readonly DocumentRow[], came: readonly DocumentRow[]): [before?: DocumentRow, after?: DocumentRow][] {
  const beside = (one: readonly DocumentRow[], other: readonly DocumentRow[]): [before?: DocumentRow, after?: DocumentRow][] =>
    Array.from({ length: Math.max(one.length, other.length) }, (_none, index) => [one[index], other[index]]);
  if (gone.length * came.length === 0 || gone.length * came.length > MAX_PAIRS) return beside(gone, came);
  const [left, right] = [gone.map(wordsOf), came.map(wordsOf)];
  const fits = gone.map((one, i) => came.map((other, j) => {
    const like = canPair(one, other) ? likeness(left[i]!, right[j]!) : 0;
    return like >= ALIKE ? like : 0;
  }));
  const best = Array.from({ length: gone.length + 1 }, () => new Array<number>(came.length + 1).fill(0));
  for (let i = gone.length - 1; i >= 0; i -= 1) for (let j = came.length - 1; j >= 0; j -= 1) {
    const fit = fits[i]![j]!;
    best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, fit ? fit + best[i + 1]![j + 1]! : 0);
  }
  const pairs: [before?: DocumentRow, after?: DocumentRow][] = [];
  let [i, j, fromI, fromJ] = [0, 0, 0, 0];
  while (i < gone.length && j < came.length) {
    const fit = fits[i]![j]!;
    if (fit && best[i]![j] === fit + best[i + 1]![j + 1]!) {
      pairs.push(...beside(gone.slice(fromI, i), came.slice(fromJ, j)), [gone[i], came[j]]);
      [fromI, fromJ] = [i += 1, j += 1];
    } else if (best[i]![j] === best[i + 1]![j]) i += 1;
    else j += 1;
  }
  return [...pairs, ...beside(gone.slice(fromI), came.slice(fromJ))];
}

/** The words of one side that no run of common ones holds, without the blanks around them; in code a blank is a sign as any other. */
function differing({ words, kind }: DocumentRow, runs: readonly { at: number; length: number }[]): Differing[] {
  const places: Differing[] = [];
  let next = 0;
  for (const { at, length } of [...runs, { at: words.length, length: 0 }]) {
    const all = words.slice(next, at);
    const read = all.filter(({ blank }) => !blank);
    const own = read.length || kind !== "code" ? read : all;
    const [first, last] = [own[0], own.at(-1)];
    if (first && last) places.push({ from: first.from, to: last.to });
    next = at + length;
  }
  return places;
}

const shareOf = (words: readonly DocumentWord[], places: readonly Differing[]): number => {
  const read = words.filter(({ blank }) => !blank);
  return read.filter((word) => places.some(({ from, to }) => word.from >= from && word.to <= to)).length / Math.max(1, read.length);
};

/** The words that differ between a row and the one in its place; none when it was written anew, or is a picture. */
function marksOf(before: DocumentRow, after: DocumentRow): ComparedRow["marks"] {
  if (!canPair(before, after) || before.kind === "picture" || before.kind === "card") return undefined;
  const runs = tellingRuns(sameWords(before.words, after.words), before.words, after.words);
  const marks = {
    before: differing(before, runs.map(({ before: at, length }) => ({ at, length }))),
    after: differing(after, runs.map(({ after: at, length }) => ({ at, length })))
  };
  // Drawn another way (code of another language) though its words are the same.
  if (marks.before.length + marks.after.length === 0) return undefined;
  const isAnew = (marks.before.length > 0) === (marks.after.length > 0) && Math.max(shareOf(before.words, marks.before), shareOf(after.words, marks.after)) > ANEW;
  return isAnew ? undefined : marks;
}

function comparedRows(before: readonly DocumentRow[], after: readonly DocumentRow[]): ComparedRow[] {
  const rows: ComparedRow[] = [];
  let [i, j] = [0, 0];
  for (const run of [...commonRuns(before.map(({ key }) => key), after.map(({ key }) => key)), { before: before.length, after: after.length, length: 0 }]) {
    for (const [one, other] of paired(before.slice(i, run.before), after.slice(j, run.after))) {
      const marks = one && other && marksOf(one, other);
      rows.push({ ...(one ? { before: one } : {}), ...(other ? { after: other } : {}), ...(marks ? { marks } : {}) });
    }
    for (let row = 0; row < run.length; row += 1) rows.push({ before: before[run.before + row], after: after[run.after + row], isSame: true });
    [i, j] = [run.before + run.length, run.after + run.length];
  }
  return rows;
}

const isPicturePair = ({ before, after }: ComparedRow): boolean => before?.kind === "picture" && after?.kind === "picture";

/** Rows that changed, in the groups they are drawn in. */
function changedParts(rows: readonly ComparedRow[]): ComparisonPart[] {
  const parts: ComparisonPart[] = [];
  let group: ComparedRow[] = [];
  const close = (): void => {
    if (group.length) parts.push({ type: "changed", rows: group });
    group = [];
  };
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!row.after && row.before?.kind === "heading") {
      close();
      parts.push({ type: "changed", rows: [row] });
      const next = rows.findIndex(({ before, after }, place) => place > index && (after || before?.kind === "heading"));
      const gone = rows.slice(index + 1, next === -1 ? undefined : next);
      if (gone.length <= SHOWN_REMOVED) continue;
      parts.push({ type: "removed", rows: gone, lines: linesOf(gone) });
      index += gone.length;
    } else if (row.marks || isPicturePair(row)) {
      close();
      parts.push({ type: "changed", rows: [row] });
    } else group.push(row);
  }
  close();
  return parts;
}

/** From the first line of these rows to the last. */
const linesOf = (rows: readonly ComparedRow[]): number => {
  const held = rows.flatMap(({ before }) => before ?? []);
  return held.length ? held.at(-1)!.line + held.at(-1)!.lines - held[0]!.line : 0;
};

const folded = (rows: readonly ComparedRow[]): FoldedRows | undefined => (rows.length ? { type: "unchanged", rows, lines: linesOf(rows) } : undefined);

const lengthOf = (places: readonly Differing[]): number => places.reduce((sum, { from, to }) => sum + to - from, 0);
const sizeOf = ({ before, after, marks }: ComparedRow): number => {
  const all = (row: DocumentRow | undefined): number => (!row ? 0 : row.kind === "picture" ? PICTURE_SIZE : row.placed.end - row.placed.at);
  return marks ? lengthOf(marks.before) + lengthOf(marks.after) : all(before) + all(after);
};

const writtenLines = ({ placed: { block }, lines }: DocumentRow): readonly string[] => (block.type === "paragraph" && lines > 1 ? block.lines : []);

/** The lines a changed row takes out and puts in: of a paragraph written on several, only those that differ. */
function countedLines({ before, after }: ComparedRow): { deletions: number; additions: number } {
  const kept = before && after ? commonRuns(writtenLines(before), writtenLines(after)).reduce((sum, { length }) => sum + length, 0) : 0;
  return { deletions: (before?.lines ?? 0) - (before ? kept : 0), additions: (after?.lines ?? 0) - (after ? kept : 0) };
}

/** The lines that all these rows take out and put in. */
const linesChanged = (rows: readonly ComparedRow[]): Pick<DocumentComparison, "additions" | "deletions"> =>
  rows.filter(({ isSame }) => !isSame).map(countedLines).reduce((sum, { additions, deletions }) => ({ additions: sum.additions + additions, deletions: sum.deletions + deletions }), { additions: 0, deletions: 0 });

/** `whole`: with the heading over the first change and the lines folded at both ends, where nothing else of the document is on screen. */
function comparisonOf(rows: readonly ComparedRow[], whole: boolean): DocumentComparison {
  const changed = rows.filter(({ isSame }) => !isSame);
  const first = rows.findIndex(({ isSame }) => !isSame);
  const last = rows.length - 1 - [...rows].reverse().findIndex(({ isSame }) => !isSame);
  const places: ComparedPlace[] = [];
  const folds: (FoldedRows | undefined)[] = [];
  let parts: ComparisonPart[] = [];
  const close = (fold: FoldedRows | undefined): void => {
    if (parts.length) places.push({ parts, size: parts.flatMap(({ type, rows: own }) => (type === "changed" || type === "removed" ? own : [])).reduce((sum, row) => sum + sizeOf(row), 0) });
    folds.push(fold);
    parts = [];
  };
  const isHeading = ({ before }: ComparedRow): boolean => before?.kind === "heading";
  const over = rows.slice(0, Math.max(0, first));
  // A heading with at most one row between it and the change says what it is about.
  const heading = whole && first > 0 ? over.slice(-KEPT_ROWS).findIndex(isHeading) : -1;
  const lead = heading === -1 ? [] : over.slice(-KEPT_ROWS).slice(heading);
  close(whole ? folded(over.slice(0, over.length - lead.length)) : undefined);
  if (lead.length) parts.push({ type: "same", rows: lead });
  for (let index = first; first !== -1 && index <= last;) {
    const isSame = Boolean(rows[index]!.isSame);
    let end = index;
    while (end <= last && Boolean(rows[end]!.isSame) === isSame) end += 1;
    const run = rows.slice(index, end);
    index = end;
    if (!isSame) {
      parts.push(...changedParts(run));
      continue;
    }
    const stays = run.length <= KEPT_ROWS && run.every(({ before }) => before?.kind !== "card") ? run : run.slice(-1).filter(isHeading);
    if (stays.length < run.length) close(folded(run.slice(0, run.length - stays.length)));
    if (stays.length) parts.push({ type: "same", rows: stays });
  }
  close(whole ? folded(rows.slice(last + 1)) : undefined);
  const lines = linesChanged(rows);
  const isRemoval = changed.length > 0 && changed.every(({ after, marks }) => !after || marks?.after.length === 0);
  const held = first === -1 ? [] : rows.slice(first, last + 1).flatMap(({ before }) => before ?? []);
  return {
    places, folds,
    additions: isRemoval ? 0 : lines.additions,
    deletions: lines.deletions,
    kind: changed.length > 0 && changed.every(({ before, after }) => (before ?? after)!.kind === "picture" && (after ?? before)!.kind === "picture") ? "picture" : isRemoval ? "removal" : "text",
    place: held.length ? { from: held[0]!.placed.at, to: held.at(-1)!.placed.end } : { between: [rows[first - 1]?.before, rows[last + 1]?.before] }
  };
}

/** Two texts with all their rows, as they stand side by side in the window of papers. */
export interface WholeComparison extends Pick<DocumentComparison, "additions" | "deletions"> {
  rows: readonly ComparedRow[];
}

export function compareWhole(before: string, after: string): WholeComparison {
  const rows = comparedRows(documentRows(before), documentRows(after));
  return { rows, ...linesChanged(rows) };
}

export interface ComparedTexts {
  before: string;
  after: string;
  /** The second has a new wording of locked text, which names its words: they are the same in a heading, a list or a paragraph, and a question to the User is none of them. */
  isWording?: boolean;
}

/** `whole`: see comparisonOf. `rows`: those of the first text, where several are compared with it. */
export function compareDocuments({ before, after, isWording }: ComparedTexts, whole = false, rows?: readonly DocumentRow[]): DocumentComparison {
  const rowsOf = (content: string): readonly DocumentRow[] => (isWording ? documentRows(content, true).filter(({ kind }) => kind !== "card") : documentRows(content));
  return comparisonOf(comparedRows(rows ?? rowsOf(before), rowsOf(after)), whole);
}
