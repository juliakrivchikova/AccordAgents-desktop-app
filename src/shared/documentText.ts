import { decisionCardOf } from "./decisionCards";
import { markdownBlocks, type MarkdownBlock } from "./markdownBlocks";
import { markdownInlinePlainText, type MarkdownInlineOptions } from "./markdownInline";
import type { DecisionCard, Passage } from "./types";

/**
 * A document's text as it is read: its words, without markdown's own marks.
 * A place in a document (what a comment is on) is an offset into this text,
 * the same for everyone who reads the content, whatever draws it.
 */
export interface DocumentText {
  text: string;
  blocks: readonly PlacedBlock[];
}

/** How a line of a paper is read, the same by everyone who counts its words or draws it. */
export const DOCUMENT_INLINE: MarkdownInlineOptions = { pictures: true, escapes: true, emphasis: true };

/** One block of the content and where its words stand in the text. */
export interface PlacedBlock {
  block: MarkdownBlock;
  at: number;
  end: number;
  /** Where each of its texts starts (textsOfBlock); a quote's are in its own blocks. */
  starts: readonly number[];
  inner: readonly PlacedBlock[];
  /** A question to the User: it stands between the words and has none of its own. */
  card?: DecisionCard;
}

/** A table cell's text with its "<br>" as a line break: a cell has no other
 *  way to hold one (GitHub draws it so). Inside code it stays as written. */
export const tableCellText = (text: string): string =>
  text.split(/(`[^`]*`)/).map((part, index) => (index % 2 === 1 ? part : part.replace(/<br\s*\/?>/gi, "\n"))).join("");

/** The texts a block is drawn from, in order: a list's items, a table's cells
 *  row by row. A question to the User (decisionCards.ts) is no text of the
 *  document: nothing in it is commented on, locked or marked as changed. */
export function textsOfBlock(block: MarkdownBlock): readonly string[] {
  switch (block.type) {
    case "heading": return [block.text];
    case "paragraph": return [block.lines.join("\n")];
    case "code": return decisionCardOf(block) ? [] : [block.content];
    case "ol":
    case "ul": return block.items;
    case "table": return [block.headers, ...block.rows].flat().map(tableCellText);
    // A visualization is only ever read in a member's reply, never in a paper.
    case "visualization":
    case "quote": return [];
  }
}

/** A text of a block as it reads; each line is markdown by itself, code is as written. */
const wordsOf = (block: MarkdownBlock, text: string, inline: MarkdownInlineOptions): string =>
  block.type === "code" ? text : text.split("\n").map((line) => markdownInlinePlainText(line, inline)).join("\n");

function placed(blocks: readonly MarkdownBlock[], from: number, inline: MarkdownInlineOptions): DocumentText {
  let text = "";
  const at = (): number => from + text.length;
  let first = true;
  const placedBlocks = blocks.map((block): PlacedBlock => {
    const card = decisionCardOf(block);
    if (card) return { block, at: at(), end: at(), starts: [], inner: [], card };
    if (!first) text += "\n\n";
    first = false;
    const start = at();
    if (block.type === "quote") {
      const inner = placed(block.blocks, start, inline);
      text += inner.text;
      return { block, at: start, end: at(), starts: [], inner: inner.blocks };
    }
    const starts = textsOfBlock(block).map((item, position) => {
      if (position > 0) text += "\n";
      const begins = at();
      text += wordsOf(block, item, inline);
      return begins;
    });
    return { block, at: start, end: at(), starts, inner: [] };
  });
  return { text, blocks: placedBlocks };
}

/** A paper's text; of a message in the chat, which reads its lines and its
 *  visualizations its own way, by how it is drawn (drawnText, markdown.tsx). */
export function documentText(content: string, inline = DOCUMENT_INLINE, visualizations = false, firstLines?: Map<MarkdownBlock, number>): DocumentText {
  return placed(markdownBlocks(content, 0, visualizations, firstLines), 0, inline);
}

/** What a place keeps of a long selection, and of the text on each side of it. */
export const PASSAGE_QUOTE_MAX = 8_000;
export const PASSAGE_AROUND = 80;

/** The place of `from`..`to`, without the blank ends of a selection; undefined where nothing but blanks is in it. */
export function passageOf(text: string, from: number, to: number): Passage | undefined {
  const words = text.slice(from, to);
  const start = from + words.length - words.trimStart().length;
  const end = from + words.trimEnd().length;
  if (end <= start) return undefined;
  return {
    from: start, to: end, quote: text.slice(start, Math.min(end, start + PASSAGE_QUOTE_MAX)),
    before: text.slice(Math.max(0, start - PASSAGE_AROUND), start), after: text.slice(end, end + PASSAGE_AROUND)
  };
}

const sameTail = (left: string, right: string): number => {
  let same = 0;
  while (same < left.length && same < right.length && left[left.length - 1 - same] === right[right.length - 1 - same]) same += 1;
  return same;
};
const sameHead = (left: string, right: string): number => {
  let same = 0;
  while (same < left.length && same < right.length && left[same] === right[same]) same += 1;
  return same;
};

/** Shorter than this, words that also stand elsewhere prove nothing by themselves. */
const TELLING = 12;

/**
 * Where a passage stands in the text as it is now (another version of the
 * document): the same words, among several the ones between the same
 * neighbours. `found` is false once they are gone: then it is the place
 * where they were, by what stood around them.
 */
export function locatePassage(text: string, passage: Passage): { from: number; to: number; found: boolean } {
  const held = placeIn(text, passage);
  const isWhole = held.found && (passage.to - passage.from <= passage.quote.length || text.startsWith(passage.after, held.to));
  return isWhole ? held : placedBefore(text, passage) ?? held;
}

/** Signs a paper once showed and reads as marks now: the stars of emphasis, and the backslash that takes a mark's meaning away. */
const ONCE_SHOWN = /[*\\]/g;

/** The place of a passage taken while a paper still showed them: of the same words without any. */
function placedBefore(text: string, { from, to, ...taken }: Passage): ReturnType<typeof locatePassage> | undefined {
  const [quote, before, after] = [taken.quote, taken.before, taken.after].map((words) => words.replace(ONCE_SHOWN, "")) as [string, string, string];
  if (!quote) return undefined;
  const places = [...text.matchAll(/[^*\\]/g)].map(({ index }) => index);
  const bare = text.replace(ONCE_SHOWN, "");
  const place = placeIn(bare, { from, to: to - taken.quote.length + quote.length, quote, before, after });
  if (!place.found) return undefined;
  // How many of them the rest of a passage longer than its quote had is not known: it ends where what came after it begins.
  const ends = to - from > taken.quote.length && after ? bare.lastIndexOf(after, place.to) : -1;
  return { from: places[place.from]!, to: places[(ends >= place.from + quote.length ? ends : place.to) - 1]! + 1, found: true };
}

function placeIn(text: string, passage: Passage): { from: number; to: number; found: boolean } {
  const { quote, before, after } = passage;
  const length = passage.to - passage.from;
  let best: { at: number; around: number } | undefined;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const around = sameTail(text.slice(Math.max(0, at - before.length), at), before) + sameHead(text.slice(at + length, at + length + after.length), after);
    const closer = best && around === best.around && Math.abs(at - passage.from) < Math.abs(best.at - passage.from);
    if (!best || around > best.around || closer) best = { at, around };
  }
  if (best && quote.length + best.around >= Math.min(TELLING, quote.length + before.length + after.length)) {
    return { from: best.at, to: Math.min(best.at + length, text.length), found: true };
  }
  const at = beside(text, before, (words, size) => words.slice(-size), true) ?? beside(text, after, (words, size) => words.slice(0, size), false)
    ?? Math.min(passage.from, text.length);
  return { from: at, to: at, found: false };
}

/** Where a passage of a text stands in `stretch`, a part cut out of that same
 *  text: what was around it may end at the cut. Undefined, it is not in it. */
export function locateInStretch(stretch: string, { from, to, quote, before, after }: Passage): { from: number; to: number; found: boolean } | undefined {
  for (let at = stretch.indexOf(quote); at !== -1; at = stretch.indexOf(quote, at + 1)) {
    const end = Math.min(at + to - from, stretch.length);
    const [head, tail] = [stretch.slice(0, at), stretch.slice(end)];
    if ((head.endsWith(before) || before.endsWith(head)) && (tail.startsWith(after) || after.startsWith(tail))) return { from: at, to: end, found: true };
  }
  return undefined;
}

/** The end (`past`) or the start of the longest telling part of `words` that is still in the text. */
function beside(text: string, words: string, part: (words: string, size: number) => string, past: boolean): number | undefined {
  for (let size = words.length; size >= TELLING; size -= 4) {
    const at = text.indexOf(part(words, size));
    if (at !== -1) return past ? at + size : at;
  }
  return undefined;
}
