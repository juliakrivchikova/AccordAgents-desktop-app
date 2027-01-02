import { sameWords, tellingRuns, textOfWords, type DocumentWord, type WordedDocument } from "./documentWords";

/** One place where a version differs from an earlier one, in the new version's text. */
export interface DocumentChange {
  /** What it put in; empty where it only took something out. */
  from: number;
  to: number;
  removed?: RemovedText;
}

export interface RemovedText {
  text: string;
  /** Where it stood: after the word that ends at `at`, or (`opens`) before the one that starts there. */
  at: number;
  opens: boolean;
  /** Whole paragraphs, items or cells: they stood by themselves. */
  apart: boolean;
  /** A blank stood between it and the word it is drawn beside. */
  gap: boolean;
  /** Where it stands in the earlier text. */
  was: { from: number; to: number };
}

const isEdge = (word: DocumentWord | undefined): boolean => word === undefined || word.key === "\n";

/** The words `start`..`end` of one of the two texts. */
interface Part {
  words: readonly DocumentWord[];
  start: number;
  end: number;
}

/** Where the paragraph, item or cell that a part starts in ends, not past the part. */
function endOfRow({ words, start, end }: Part): number {
  while (start < end && !isEdge(words[start])) start += 1;
  return start;
}

/** Where the paragraph, item or cell that a part ends in starts, not before the part. */
function startOfRow({ words, start, end }: Part): number {
  while (end > start && !isEdge(words[end - 1])) end -= 1;
  return end;
}

/** A part without the blanks at its ends: the edges there belong to the text around it. */
function withoutBlanks({ words, start, end }: Part): [start: number, end: number] {
  while (start < end && words[start]!.blank) start += 1;
  while (end > start && words[end - 1]!.blank) end -= 1;
  return [start, end];
}

/** How many whole paragraphs, items or cells `start`..`end` is; none when it is a part of one. */
const rowsIn = (words: readonly DocumentWord[], start: number, end: number): number =>
  end > start && isEdge(words[start - 1]) && isEdge(words[end]) ? words.slice(start, end).filter(isEdge).length + 1 : 0;

/** Where something taken out before word `next` stood. */
function placeOfRemoved(words: readonly DocumentWord[], next: number, apart: boolean): { at: number; opens: boolean } {
  let last = next - 1;
  while (last >= 0 && words[last]!.blank && (apart || !isEdge(words[last]))) last -= 1;
  if (last >= 0 && !words[last]!.blank) return { at: words[last]!.to, opens: false };
  return { at: words.slice(last + 1).find(({ blank }) => !blank)?.from ?? 0, opens: true };
}

/** A change that starts or ends inside a paragraph is cut from the whole paragraphs next to it. */
function cutAtEdges(before: Part, after: Part): (readonly [before: Part, after: Part])[] {
  const { words } = before;
  const first = isEdge(words[before.start - 1]) ? [before.start, after.start] : [endOfRow(before), endOfRow(after)];
  if (first[0] === before.end && first[1] === after.end) return [[before, after]];
  const [restBefore, restAfter] = [{ ...before, start: first[0]! }, { ...after, start: first[1]! }];
  const last = isEdge(words[before.end]) ? [before.end, after.end] : [startOfRow(restBefore), startOfRow(restAfter)];
  return [
    [{ ...before, end: first[0]! }, { ...after, end: first[1]! }],
    [{ ...restBefore, end: last[0]! }, { ...restAfter, end: last[1]! }],
    [{ ...before, start: last[0]! }, { ...after, start: last[1]! }]
  ];
}

/** The changes of `after` against `before`, top to bottom. */
export function documentChanges(before: WordedDocument, after: WordedDocument): DocumentChange[] {
  const changes: DocumentChange[] = [];
  const add = (from: Part, to: Part): void => {
    const [outStart, outEnd] = withoutBlanks(from);
    const [inStart, inEnd] = withoutBlanks(to);
    if (outStart === outEnd && inStart === inEnd) return;
    const [out, put] = [rowsIn(before.words, outStart, outEnd), rowsIn(after.words, inStart, inEnd)];
    const apart = out > 0 && (inStart === inEnd || put > 0) && !(out === 1 && put === 1);
    const stood = placeOfRemoved(after.words, inStart < inEnd ? inStart : to.start, apart);
    const gap = before.words[stood.opens ? outEnd : outStart - 1]?.blank ?? true;
    changes.push({
      ...(inStart < inEnd ? { from: after.words[inStart]!.from, to: after.words[inEnd - 1]!.to } : { from: stood.at, to: stood.at }),
      ...(outStart < outEnd ? { removed: { text: textOfWords(before, outStart, outEnd), ...stood, apart, gap, was: { from: before.words[outStart]!.from, to: before.words[outEnd - 1]!.to } } } : {})
    });
  };
  let [i, j] = [0, 0];
  const between = (endBefore: number, endAfter: number): void => {
    for (const [from, to] of cutAtEdges({ words: before.words, start: i, end: endBefore }, { words: after.words, start: j, end: endAfter })) add(from, to);
  };
  for (const run of tellingRuns(sameWords(before.words, after.words), before.words, after.words)) {
    between(run.before, run.after);
    [i, j] = [run.before + run.length, run.after + run.length];
  }
  between(before.words.length, after.words.length);
  return changes;
}
