// Where a text's sentences and paragraphs end, found in one pass so that each
// step of a streamed reply is placed by a lookup, not by scanning the text
// before it (that made a reply with hundreds of steps quadratic to draw).
//
// The rules, as the transcript has always placed steps:
// - a sentence ends after `.`, `!`, `?` or `:` and any closing quotes or
//   brackets, where whitespace or the end of the text follows; a parenthetical
//   right after it (`Done. (see below)`) belongs to that sentence;
// - a paragraph ends at a blank line.

/** A text with where its sentences and paragraphs end. */
export interface SentenceBreaks {
  text: string;
  /** Every `)`, ascending. */
  closeParens: number[];
  /** Every `(` opening a parenthetical right after a sentence's end
   *  (`. (`), ascending. */
  parentheticalOpens: number[];
  /** Ascending places at which a sentence or a paragraph ends, and for each
   *  (`breakEnd`, same index) where the text after that end starts. */
  breakAt: number[];
  breakEnd: number[];
}

const LF = 10;
const CR = 13;
const SPACE = 32;
const OPEN_PAREN = 40;
const CLOSE_PAREN = 41;

export function sentenceBreaks(text: string): SentenceBreaks {
  const closeParens: number[] = [];
  for (let index = text.indexOf(")"); index >= 0; index = text.indexOf(")", index + 1)) {
    closeParens.push(index);
  }
  const parentheticalOpens: number[] = [];
  const breakAt: number[] = [];
  const breakEnd: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === LF) {
      if (text.charCodeAt(index + 1) === LF) {
        breakAt.push(index);
        breakEnd.push(index);
      }
    } else if (isSentencePunctuation(code)) {
      const end = sentenceEndAt(text, index, closeParens);
      if (end !== undefined) {
        breakAt.push(index);
        breakEnd.push(end);
      }
    } else if (code === OPEN_PAREN && text.charCodeAt(index - 1) === SPACE) {
      let before = index - 2;
      while (before >= 0 && isClosingChar(text.charCodeAt(before))) before -= 1;
      if (before >= 0 && isSentencePunctuation(text.charCodeAt(before))) parentheticalOpens.push(index);
    }
  }
  return { text, closeParens, parentheticalOpens, breakAt, breakEnd };
}

/** Whether the text's first `length` characters, blanks at their end aside,
 *  end a sentence or a line. */
export function endsAtSentenceOrParagraph(breaks: SentenceBreaks, length: number): boolean {
  const { text } = breaks;
  let end = Math.max(0, Math.min(length, text.length));
  while (end > 0 && isTrailingBlank(text.charCodeAt(end - 1))) end -= 1;
  if (end === 0) return false;
  const last = text.charCodeAt(end - 1);
  if (last === LF || last === CR) return true;
  // Its closing quotes and brackets, after the punctuation that ends it.
  let closers = end;
  while (closers > 0 && isClosingChar(text.charCodeAt(closers - 1))) closers -= 1;
  if (closers > 0 && isSentencePunctuation(text.charCodeAt(closers - 1))) return true;
  // Or a sentence and its parenthetical: the first `)` among those closers
  // closes a `(` opened right after a sentence's end, with no `)` between.
  let close = closers;
  while (close < end && text.charCodeAt(close) !== CLOSE_PAREN) close += 1;
  if (close === end) return false;
  const closeBefore = breaks.closeParens[lowerBound(breaks.closeParens, closers) - 1] ?? -1;
  const open = breaks.parentheticalOpens[lowerBound(breaks.parentheticalOpens, closeBefore + 1)];
  return open !== undefined && open < closers && open + 1 < close;
}

/** Where the text after the first sentence or paragraph end at or after
 *  `from` starts; the text's length when none follows. */
export function nextSentenceOrParagraphEnd(breaks: SentenceBreaks, from: number): number {
  const index = lowerBound(breaks.breakAt, from);
  return index < breaks.breakAt.length ? breaks.breakEnd[index]! : breaks.text.length;
}

/** Where a sentence whose punctuation is at `punctuation` ends, if it ends
 *  there. */
function sentenceEndAt(text: string, punctuation: number, closeParens: readonly number[]): number | undefined {
  const end = skipClosingChars(text, punctuation + 1);
  if (text.charCodeAt(end) === SPACE && text.charCodeAt(end + 1) === OPEN_PAREN) {
    const close = closeParens[lowerBound(closeParens, end + 2)] ?? -1;
    if (close > end + 2) {
      const afterParenthetical = skipClosingChars(text, close + 1);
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

function skipClosingChars(text: string, start: number): number {
  let cursor = start;
  while (cursor < text.length && isClosingChar(text.charCodeAt(cursor))) cursor += 1;
  return cursor;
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

/** The first index of the ascending `values` whose value is `value` or more. */
function lowerBound(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
