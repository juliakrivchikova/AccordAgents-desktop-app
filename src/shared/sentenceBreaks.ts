// Where a text's sentences and paragraphs end, found in one pass so that each
// step of a streamed reply is placed by a lookup, not by scanning the text
// before it (that made a reply with hundreds of steps quadratic to draw).
//
// The rules, as the transcript has always placed steps:
// - a sentence ends after `.`, `!`, `?` or `:` and any closing quotes or
//   brackets, where whitespace or the end of the text follows; a parenthetical
//   right after it (`Done. (see below)`) belongs to that sentence;
// - a paragraph ends at a blank line.
//
// Runs of blanks and of closing quotes and brackets are indexed too: a lookup
// jumps over a run instead of walking it, so many steps or sentences that
// share one long run do not walk it again each.

/** A text with where its sentences and paragraphs end. */
export interface SentenceBreaks {
  text: string;
  /** Every `)`, ascending. */
  closeParens: number[];
  /** Runs of two or more spaces, tabs, form feeds or vertical tabs. */
  blankRuns: Runs;
  /** Runs of two or more closing quotes and brackets. */
  closerRuns: Runs;
  /** Every `(` opening a parenthetical right after a sentence's end
   *  (`. (`), ascending. */
  parentheticalOpens: number[];
  /** Ascending places at which a sentence or a paragraph ends, and for each
   *  (`breakEnd`, same index) where the text after that end starts. */
  breakAt: number[];
  breakEnd: number[];
}

/** Runs of characters of one kind, each from `starts[i]` up to (without)
 *  `ends[i]`, ascending; a run is never next to another. */
interface Runs {
  starts: number[];
  ends: number[];
}

const LF = 10;
const CR = 13;
const SPACE = 32;
const OPEN_PAREN = 40;
const CLOSE_PAREN = 41;

export function sentenceBreaks(text: string): SentenceBreaks {
  const breaks: SentenceBreaks = {
    text,
    closeParens: [],
    blankRuns: { starts: [], ends: [] },
    closerRuns: { starts: [], ends: [] },
    parentheticalOpens: [],
    breakAt: [],
    breakEnd: []
  };
  // Where a sentence or a paragraph may end, looked at once the runs after
  // them are known.
  const marks: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (isPlain(code)) continue;
    if (isTrailingBlank(code)) {
      if (isTrailingBlank(text.charCodeAt(index - 1))) extendRun(breaks.blankRuns, index);
    } else if (isClosingChar(code)) {
      if (code === CLOSE_PAREN) breaks.closeParens.push(index);
      if (isClosingChar(text.charCodeAt(index - 1))) extendRun(breaks.closerRuns, index);
    } else if (code === LF || code === OPEN_PAREN || isSentencePunctuation(code)) {
      marks.push(index);
    }
  }
  for (const index of marks) {
    const code = text.charCodeAt(index);
    if (code === LF) {
      if (text.charCodeAt(index + 1) === LF) {
        breaks.breakAt.push(index);
        breaks.breakEnd.push(index);
      }
    } else if (isSentencePunctuation(code)) {
      const end = sentenceEndAt(breaks, index);
      if (end !== undefined) {
        breaks.breakAt.push(index);
        breaks.breakEnd.push(end);
      }
    } else if (code === OPEN_PAREN && text.charCodeAt(index - 1) === SPACE) {
      const before = runStart(breaks, breaks.closerRuns, isClosingChar, index - 1) - 1;
      if (before >= 0 && isSentencePunctuation(text.charCodeAt(before))) breaks.parentheticalOpens.push(index);
    }
  }
  return breaks;
}

/** Whether the text's first `length` characters, blanks at their end aside,
 *  end a sentence or a line. */
export function endsAtSentenceOrParagraph(breaks: SentenceBreaks, length: number): boolean {
  const { text, closeParens } = breaks;
  const end = runStart(breaks, breaks.blankRuns, isTrailingBlank, Math.max(0, Math.min(length, text.length)));
  if (end === 0) return false;
  const last = text.charCodeAt(end - 1);
  if (last === LF || last === CR) return true;
  // Its closing quotes and brackets, after the punctuation that ends it.
  const closers = runStart(breaks, breaks.closerRuns, isClosingChar, end);
  if (closers > 0 && isSentencePunctuation(text.charCodeAt(closers - 1))) return true;
  // Or a sentence and its parenthetical: the first `)` among those closers
  // closes a `(` opened right after a sentence's end, with no `)` between.
  const first = lowerBound(closeParens, closers);
  const close = closeParens[first];
  if (close === undefined || close >= end) return false;
  const closeBefore = closeParens[first - 1] ?? -1;
  const open = breaks.parentheticalOpens[lowerBound(breaks.parentheticalOpens, closeBefore + 1)];
  return open !== undefined && open < closers && open + 1 < close;
}

/** Where the text after the first sentence or paragraph end at or after
 *  `from` starts; the text's length when none follows. */
export function nextSentenceOrParagraphEnd(breaks: SentenceBreaks, from: number): number {
  const index = lowerBound(breaks.breakAt, from);
  return index < breaks.breakAt.length ? breaks.breakEnd[index]! : breaks.text.length;
}

/** The first index of the ascending `values` whose value is `value` or more. */
export function lowerBound(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Where a sentence whose punctuation is at `punctuation` ends, if it ends
 *  there. */
function sentenceEndAt(breaks: SentenceBreaks, punctuation: number): number | undefined {
  const { text, closeParens } = breaks;
  const end = runEnd(breaks, breaks.closerRuns, isClosingChar, punctuation + 1);
  if (text.charCodeAt(end) === SPACE && text.charCodeAt(end + 1) === OPEN_PAREN) {
    const close = closeParens[lowerBound(closeParens, end + 2)] ?? -1;
    if (close > end + 2) {
      const afterParenthetical = runEnd(breaks, breaks.closerRuns, isClosingChar, close + 1);
      if (afterParenthetical >= text.length || /\s/.test(text[afterParenthetical]!)) {
        return afterParenthetical;
      }
    }
  }
  if (end >= text.length || /\s/.test(text[end]!)) {
    return end;
  }
  return undefined;
}

/** Adds the character at `index` to the run of the one before it, of the
 *  same kind. */
function extendRun(runs: Runs, index: number): void {
  const last = runs.ends.length - 1;
  if (last >= 0 && runs.ends[last] === index) {
    runs.ends[last] = index + 1;
  } else {
    runs.starts.push(index - 1);
    runs.ends.push(index + 1);
  }
}

/** Where the characters of a kind that start at `start` end. */
function runEnd(breaks: SentenceBreaks, runs: Runs, isKind: (code: number) => boolean, start: number): number {
  if (!isKind(breaks.text.charCodeAt(start))) return start;
  const run = runHolding(runs, start);
  return run < 0 ? start + 1 : runs.ends[run]!;
}

/** Where the characters of a kind that end at `end` start. */
function runStart(breaks: SentenceBreaks, runs: Runs, isKind: (code: number) => boolean, end: number): number {
  if (end <= 0 || !isKind(breaks.text.charCodeAt(end - 1))) return end;
  const run = runHolding(runs, end - 1);
  return run < 0 ? end - 1 : runs.starts[run]!;
}

/** The run that holds `index`, or -1. */
function runHolding(runs: Runs, index: number): number {
  const run = lowerBound(runs.starts, index + 1) - 1;
  return run >= 0 && runs.ends[run]! > index ? run : -1;
}

/** A character none of the rules look at (letters, mostly): every other one
 *  is below `@`, or `]`, `}`, `”`, `’`. */
function isPlain(code: number): boolean {
  return code > 63 && code !== 93 && code !== 125 && code !== 0x201d && code !== 0x2019;
}

/** `.`, `!`, `?`, `:` */
function isSentencePunctuation(code: number): boolean {
  return code === 46 || code === 33 || code === 63 || code === 58;
}

/** `"`, `'`, `)`, `]`, `}`, `”`, `’` */
function isClosingChar(code: number): boolean {
  return code === 34 || code === 39 || code === 41 || code === 93 || code === 125 || code === 0x201d || code === 0x2019;
}

/** A space, tab, form feed or vertical tab. */
function isTrailingBlank(code: number): boolean {
  return code === SPACE || code === 9 || code === 12 || code === 11;
}
