import { diffArrays } from "diff";

/** Items that stay in both lists, in order: `length` of them from `before` and from `after`. */
export interface CommonRun {
  before: number;
  after: number;
  length: number;
}

// The longest common part is found over a table of before × after. Past this
// size only lists that differ little are compared (MAX_EDITS steps); two long
// lists that share little are simply different.
const MAX_CELLS = 16_000_000;
const MAX_EDITS = 1_000;

/**
 * What two lists have in common, their same beginning and end first. With
 * `early` an end that could stand in two places stays in the earlier one: a new
 * paragraph after a reworded one does not take the full stop of the old one.
 */
export function commonRuns(before: readonly string[], after: readonly string[], early = false): CommonRun[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  const small = (left: number, right: number): boolean => (left + 1) * (right + 1) <= MAX_CELLS;
  const trims = !early || !small(before.length - head, after.length - head);
  while (trims && tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const [left, right] = [before.slice(head, before.length - tail), after.slice(head, after.length - tail)];
  const middle = left.length === 0 || right.length === 0 ? [] : small(left.length, right.length) ? longest(left, right) : nearby(left, right);
  return [
    ...(head ? [{ before: 0, after: 0, length: head }] : []),
    ...middle.map((run) => ({ before: run.before + head, after: run.after + head, length: run.length })),
    ...(tail ? [{ before: before.length - tail, after: after.length - tail, length: tail }] : [])
  ];
}

function longest(before: readonly string[], after: readonly string[]): CommonRun[] {
  // Numbers compare faster than long strings.
  const ids = new Map<string, number>();
  const idOf = (item: string): number => ids.get(item) ?? ids.set(item, ids.size).size - 1;
  const [left, right] = [Uint32Array.from(before, idOf), Uint32Array.from(after, idOf)];
  const cols = right.length + 1;
  const table = new Uint16Array((left.length + 1) * cols);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] = left[i] === right[j] ? table[(i + 1) * cols + j + 1]! + 1 : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
    }
  }
  const runs: CommonRun[] = [];
  let [i, j] = [0, 0];
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      const last = runs[runs.length - 1];
      if (last && last.before + last.length === i && last.after + last.length === j) last.length += 1;
      else runs.push({ before: i, after: j, length: 1 });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!) i += 1;
    else j += 1;
  }
  return runs;
}

function nearby(before: readonly string[], after: readonly string[]): CommonRun[] {
  const runs: CommonRun[] = [];
  let [i, j] = [0, 0];
  for (const { count, added, removed } of diffArrays([...before], [...after], { maxEditLength: MAX_EDITS }) ?? []) {
    if (!added && !removed) runs.push({ before: i, after: j, length: count });
    if (!added) i += count;
    if (!removed) j += count;
  }
  return runs;
}
