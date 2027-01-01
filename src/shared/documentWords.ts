import { commonRuns, type CommonRun } from "./commonRuns";
import { DOCUMENT_INLINE, documentText, textsOfBlock, type DocumentText, type PlacedBlock } from "./documentText";
import type { MarkdownBlock } from "./markdownBlocks";
import { inlineNodeText, parseMarkdownInline, type MarkdownInlineNode } from "./markdownInline";

/** A word, a number, a sign or the blank between them, where it stands in the document's text. */
export interface DocumentWord {
  from: number;
  to: number;
  /** The same for two words that read the same and are drawn the same (bold, code, a link's address, the kind of block). */
  key: string;
  /** Nothing to read: a space or the edge of a line, an item, a cell or a block. */
  blank: boolean;
  /** A picture's words (its name or what stands for it), not text of the paper. */
  picture?: true;
}

export interface WordedDocument extends DocumentText {
  words: readonly DocumentWord[];
}

// A script written without spaces has no words to cut at: each of its characters is one.
const WORDS = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|\p{N}+(?:[.,:]\p{N}+)*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])[\p{L}\p{M}\p{N}_])+|[^\s]/gu;

/** The words of one line of code: every blank in it counts. */
export const wordsOfCode = (line: string, at: number): DocumentWord[] =>
  [...line.matchAll(WORDS)].map(({ index, 0: word }) => ({ from: at + index, to: at + index + word.length, key: `\n${word}`, blank: !word.trim() }));

/** What a piece of a line is besides its words. */
function styleOf(node: MarkdownInlineNode): string {
  switch (node.type) {
    case "text": return "";
    case "messageLink": return `message ${node.messageId}`;
    case "artifactLink": return `artifact ${node.artifactId}`;
    case "chatLink": return `chat ${node.conversationId}`;
    case "fileLink": return `file ${node.path}:${node.line ?? ""}:${node.column ?? ""}`;
    case "externalLink": return `link ${node.url}`;
    case "picture": return `picture ${node.name}`;
    default: return node.type;
  }
}

const blockStyle = (block: MarkdownBlock): string =>
  block.type === "heading" ? `heading ${block.level}` : block.type === "code" ? `code ${block.language ?? ""}` : block.type === "paragraph" ? "" : block.type;

function wordsOf({ text, blocks }: DocumentText, anyBlock: boolean): DocumentWord[] {
  const words: DocumentWord[] = [];
  let at = 0;
  const take = (piece: string, style: string, exact: boolean, picture = false): void => {
    for (const [word] of piece.matchAll(WORDS)) {
      const blank = !word.trim();
      words.push({ from: at, to: at + word.length, key: blank && !exact ? " " : `${style}\n${word}`, blank, ...(picture ? { picture } : {}) });
      at += word.length;
    }
  };
  // Up to where the next text starts: the edge of what was before it.
  const edge = (to: number): void => {
    if (to > at) words.push({ from: at, to, key: "\n", blank: true });
    at = to;
  };
  const takeNodes = (nodes: readonly MarkdownInlineNode[], style: string): void => {
    for (const node of nodes) {
      if ("children" in node) takeNodes(node.children, `${style}, ${node.type}`);
      else take(inlineNodeText(node), `${style}, ${styleOf(node)}`, node.type === "code", node.type === "picture");
    }
  };
  const takeBlocks = (placed: readonly PlacedBlock[], around: string): void => {
    for (const { block, at: start, starts, inner } of placed) {
      const style = anyBlock ? "" : `${around}${blockStyle(block)}`;
      if (block.type === "quote") takeBlocks(inner, `${style} > `);
      else textsOfBlock(block).forEach((item, index) => {
        edge(starts[index] ?? start);
        if (block.type === "code") return take(item, anyBlock ? ", " : style, !anyBlock);
        item.split("\n").forEach((line, row) => {
          if (row > 0) take("\n", style, false);
          takeNodes(parseMarkdownInline(line, DOCUMENT_INLINE), style);
        });
      });
    }
  };
  takeBlocks(blocks, "");
  edge(text.length);
  return words;
}

/** `anyBlock`: a word is the same in a heading, a list or a paragraph. The words themselves stand in the same places. */
export const withWords = (document: DocumentText, anyBlock = false): WordedDocument => ({ ...document, words: wordsOf(document, anyBlock) });

export const documentWords = (content: string, anyBlock = false): WordedDocument => withWords(documentText(content), anyBlock);

/** The words that `from`..`to` touches, without the blanks at its ends, as `start`..`end` in the list. */
export function wordsWithin(words: readonly DocumentWord[], from: number, to: number): { start: number; end: number } | undefined {
  let start = words.findIndex((word) => word.to > from && !word.blank);
  if (start === -1 || words[start]!.from >= to) return undefined;
  let end = start;
  for (let index = start; index < words.length && words[index]!.from < to; index += 1) if (!words[index]!.blank) end = index + 1;
  return { start, end };
}

/** A document's blocks as lists of words: what is between two block edges. */
function rowsOf(words: readonly DocumentWord[]): { start: number; end: number; key: string }[] {
  const rows: { start: number; end: number; key: string }[] = [];
  let start = 0;
  words.forEach((word, index) => {
    if (word.key !== "\n") return;
    rows.push({ start, end: index + 1, key: "" });
    start = index + 1;
  });
  if (start < words.length) rows.push({ start, end: words.length, key: "" });
  return rows.map((row) => ({ ...row, key: words.slice(row.start, row.end).filter(({ key }) => key !== "\n").map(({ key }) => key).join("\u0000") }));
}

/**
 * What two versions of a document have in common, word by word. Whole
 * paragraphs, items and cells first, then the words of what stands between
 * them: a long document is compared fast, and a paragraph is never matched
 * by its small words to another one.
 */
export function sameWords(before: readonly DocumentWord[], after: readonly DocumentWord[]): CommonRun[] {
  const [left, right] = [rowsOf(before), rowsOf(after)];
  const same: CommonRun[] = [];
  const add = (run: CommonRun): void => {
    const last = same[same.length - 1];
    if (last && last.before + last.length === run.before && last.after + last.length === run.after) last.length += run.length;
    else if (run.length) same.push(run);
  };
  let [i, j] = [0, 0];
  const between = (rowsBefore: number, rowsAfter: number): void => {
    const [from, to] = [left[i]?.start ?? before.length, left[rowsBefore - 1]?.end ?? 0];
    const [start, end] = [right[j]?.start ?? after.length, right[rowsAfter - 1]?.end ?? 0];
    if (to > from && end > start) {
      for (const run of commonRuns(before.slice(from, to).map(({ key }) => key), after.slice(start, end).map(({ key }) => key), true)) {
        add({ before: run.before + from, after: run.after + start, length: run.length });
      }
    }
  };
  for (const run of commonRuns(left.map(({ key }) => key), right.map(({ key }) => key))) {
    if (run.before > i || run.after > j) between(run.before, run.after);
    for (let row = 0; row < run.length; row += 1) {
      const [one, other] = [left[run.before + row]!, right[run.after + row]!];
      // The last row of a document has no edge after it.
      add({ before: one.start, after: other.start, length: Math.min(one.end - one.start, other.end - other.start) });
    }
    [i, j] = [run.before + run.length, run.after + run.length];
  }
  if (i < left.length || j < right.length) between(left.length, right.length);
  return same;
}

export const textOfWords = ({ text, words }: WordedDocument, start: number, end: number): string => (end > start ? text.slice(words[start]!.from, words[end - 1]!.to) : "");

const isEdge = ({ key }: DocumentWord): boolean => key === "\n";
const isSameBlank = (one: DocumentWord, other: DocumentWord): boolean => one.blank && one.key === other.key;
const countOf = (words: readonly DocumentWord[], start: number, end: number): number => {
  let count = 0;
  for (let index = start; index < end; index += 1) if (!words[index]!.blank) count += 1;
  return count;
};

/**
 * What stayed, as a reader sees it: a word or two kept between two changes
 * that are longer than them are part of one change. The end of a paragraph
 * always stands: a change does not run over it. A blank before what stayed is
 * part of it.
 */
export function tellingRuns(same: readonly CommonRun[], before: readonly DocumentWord[], after: readonly DocumentWord[]): CommonRun[] {
  const kept: CommonRun[] = [];
  same.forEach((run, index) => {
    const last = kept[kept.length - 1];
    const next = same[index + 1];
    const [i, j] = last ? [last.before + last.length, last.after + last.length] : [0, 0];
    const changedBefore = Math.max(countOf(before, i, run.before), countOf(after, j, run.after));
    const [endI, endJ] = [run.before + run.length, run.after + run.length];
    const changedAfter = Math.max(countOf(before, endI, next?.before ?? before.length), countOf(after, endJ, next?.after ?? after.length));
    const words = countOf(before, run.before, endI);
    const lost = changedBefore > 0 && changedAfter > 0 && words <= Math.min(changedBefore, changedAfter) && !before.slice(run.before, endI).some(isEdge);
    if (lost) return;
    let blanks = 0;
    while (run.before - blanks > i && run.after - blanks > j && isSameBlank(before[run.before - blanks - 1]!, after[run.after - blanks - 1]!)) blanks += 1;
    kept.push({ before: run.before - blanks, after: run.after - blanks, length: run.length + blanks });
  });
  return kept;
}
