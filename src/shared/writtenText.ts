import { closesFence, openingFence } from "./codeFence";
import { DOCUMENT_INLINE, documentText, textsOfBlock, type PlacedBlock } from "./documentText";
import { tableCellSpans, type MarkdownBlock } from "./markdownBlocks";
import { inlineNodeText, placedInline, type MarkdownInlineNode, type PlacedInlineNode } from "./markdownInline";

/**
 * A paper's text letter by letter, with the place where each is written in
 * the content: between what is read and what is written stand markdown's own
 * marks. For changing words where they are read (wordsEdit.ts).
 */

interface Span { from: number; to: number }

/** Code or a link that letters stand in, and where all of it is written. */
export type WrittenPiece = Span & { node: Exclude<MarkdownInlineNode, { type: "text" | "strong" | "emphasis" }> };

/** Bold or emphasis that letters stand in, its stars included. */
export type WrittenMark = Span & { stars: "**" | "*" };

/** One letter (a UTF-16 unit) of a text, or the line break between two of its lines. */
export interface Letter extends Span {
  text: string;
  /** From the outer one in; letters of one stretch have the same list. */
  marks?: readonly WrittenMark[];
  piece?: WrittenPiece;
}

/** One text of a paper: a paragraph, an item, a cell, a heading, a block of code. */
export interface WrittenText {
  block: MarkdownBlock;
  /** Which of its block's texts (textsOfBlock). */
  index: number;
  /** Its place in the document's text. */
  at: number;
  letters: readonly Letter[];
  /** The lines of the content that are its own, from..to (a cell's are its row). */
  lines: Span;
  /** How many quotes it stands in. */
  depth: number;
}

/** Where each line of a content is, without its break. */
export function linesOf(content: string): Span[] {
  const lines: Span[] = [];
  let from = 0;
  for (const { index, 0: { length } } of content.matchAll(/\r\n?|\n/g)) {
    lines.push({ from, to: index });
    from = index + length;
  }
  return [...lines, { from, to: content.length }];
}

/** A line without the marks of the quotes it stands in. */
export const withoutQuotes = (line: string, depth: number): string => (depth > 0 ? withoutQuotes(line.replace(/^ {0,3}> ?/, ""), depth - 1) : line);

/** A cell as it is read: its "\|" is a sign and its "<br>", but in code, a line break (tableCellText). `at`: where each letter is, and where it ends. */
function readCell(written: string): { text: string; at: number[] } {
  const [at, letters]: [number[], string[]] = [[], []];
  for (const { index, 0: part } of written.matchAll(/`(?:\\\||[^`])*`|<br\s*\/?>|\\\||[^]/gi)) {
    const pieces = part.length > 2 && part[0] === "`" ? [...part.matchAll(/\\\||[^]/g)].map((piece) => [index + piece.index, piece[0]] as const) : [[index, part] as const];
    for (const [place, piece] of pieces) {
      at.push(place);
      letters.push(piece === "\\|" ? "|" : /^<br/i.test(piece) ? "\n" : piece);
    }
  }
  return { text: letters.join(""), at: [...at, written.length] };
}

/** Words that stand for what a link leads to now, or for a picture: none of its own letters are read there. */
export const isFixed = ({ node }: WrittenPiece): boolean =>
  node.type === "picture" || node.type === "artifactLink" || node.type === "chatLink" || (node.type === "messageLink" && node.label === undefined);

/** The letters of one line of markdown; `place`: where its characters are written, its end too. */
function lettersOfLine(line: string, place: (index: number) => number): Letter[] {
  const spanOf = (from: number, to: number): Span => ({ from: place(from), to: place(to) });
  const walk = (nodes: readonly PlacedInlineNode[], marks?: readonly WrittenMark[]): Letter[] => nodes.flatMap((node) => {
    if ("children" in node) {
      return walk(node.children as PlacedInlineNode[], [...(marks ?? []), { ...spanOf(node.at, node.end), stars: node.type === "strong" ? "**" : "*" }]);
    }
    const words = inlineNodeText(node);
    // A member's handle and an address written out are their own words.
    const isWords = node.type === "text" || node.type === "mention";
    const piece: WrittenPiece | undefined = isWords ? undefined : { node, ...spanOf(node.at, node.end) };
    const isWhole = piece ? isFixed(piece) : node.end - node.at > words.length;
    const begins = node.at + (node.type === "code" || line[node.at] === "[" && piece ? 1 : 0);
    return words.split("").map((text, index): Letter => ({
      text, ...(isWhole ? spanOf(node.at, node.end) : spanOf(begins + index, begins + index + 1)), ...(marks ? { marks } : {}), ...(piece ? { piece } : {})
    }));
  });
  return walk(placedInline(line, DOCUMENT_INLINE));
}

/** `placeIn`: where the characters of a line are written. */
function lettersOfLines(text: string, placeIn: (line: number, words: string) => (index: number) => number, isCode = false): Letter[] {
  const lines = text.split("\n");
  const places = lines.map((line, number) => placeIn(number, line));
  return lines.flatMap((line, number) => {
    const place = places[number]!;
    const letters = isCode ? line.split("").map((sign, index): Letter => ({ text: sign, from: place(index), to: place(index + 1) })) : lettersOfLine(line, place);
    return number === 0 ? letters : [{ text: "\n", from: places[number - 1]!(lines[number - 1]!.length), to: place(0) }, ...letters];
  });
}

/** One text, its letters read only when they are asked for. */
type Text = Omit<WrittenText, "letters"> & { end: number; read: () => Letter[] };

/** The texts of a paper, in order. */
function* textsOf(content: string): Generator<Text> {
  const firstLines = new Map<MarkdownBlock, number>();
  const { blocks } = documentText(content, DOCUMENT_INLINE, false, firstLines);
  const lines = linesOf(content);
  const lineAt = (number: number, depth: number): string => withoutQuotes(content.slice(lines[number]!.from, lines[number]!.to), depth);

  /** The lines of a block's text, from..to. */
  const own = (block: MarkdownBlock, first: number, index: number, depth: number): Span => {
    if (block.type === "paragraph") return { from: first, to: first + block.lines.length };
    if (block.type === "table") {
      const row = Math.floor(index / block.headers.length);
      return { from: first + (row && row + 1), to: first + (row && row + 1) + 1 };
    }
    if (block.type !== "code") return { from: first + index, to: first + index + 1 };
    const fence = openingFence(lineAt(first, depth))!;
    let last = first + 1;
    while (last < lines.length && !closesFence(lineAt(last, depth), fence)) last += 1;
    return { from: first, to: Math.min(last + 1, lines.length) };
  };

  const lettersOf = (block: MarkdownBlock, { from }: Span, index: number, text: string, depth: number): Letter[] => {
    if (block.type === "table") {
      const line = lineAt(from, depth);
      const cell = tableCellSpans(line)[index % block.headers.length];
      if (!cell) return [];
      const begins = lines[from]!.to - line.length + cell.from;
      const { text: words, at } = readCell(line.slice(cell.from, cell.to));
      const starts = words.split("\n").reduce<number[]>((all, { length }) => [...all, all.at(-1)! + length + 1], [0]);
      return lettersOfLines(words, (number) => (place) => begins + at[starts[number]! + place]!);
    }
    const isCode = block.type === "code";
    const isWhole = isCode || block.type === "paragraph";
    // What is read of a line is its end, without the blanks after a heading and an item.
    return lettersOfLines(text, (number, { length }) => {
      const line = from + number + (isCode ? 1 : 0);
      const ends = isWhole ? lines[line]!.to : lines[line]!.from + content.slice(lines[line]!.from, lines[line]!.to).trimEnd().length;
      return (place) => ends - length + place;
    }, isCode);
  };

  function* within(placed: readonly PlacedBlock[], over: number, depth: number): Generator<Text> {
    for (const { block, card, end, starts, inner } of placed) {
      if (card) continue;
      const first = over + firstLines.get(block)!;
      if (block.type === "quote") yield* within(inner, first, depth + 1);
      for (const [index, text] of textsOfBlock(block).entries()) {
        const span = own(block, first, index, depth);
        yield { block, index, at: starts[index]!, end: index + 1 < starts.length ? starts[index + 1]! - 1 : end, lines: span, depth, read: () => lettersOf(block, span, index, text, depth) };
      }
    }
  }
  yield* within(blocks, 0, 0);
}

/** The one text that holds `from`..`to` of a paper's text; none when that is over several. */
export function writtenTextAt(content: string, from: number, to: number): WrittenText | undefined {
  for (const { end, read, ...text } of textsOf(content)) {
    if (from >= text.at && from <= end && to <= end) return { ...text, letters: read() };
    if (text.at > from) break;
  }
  return undefined;
}

/** Where each of these places of a paper's text is written, its marks at the ends left out. */
export function writtenPlaces(content: string, places: readonly Span[]): (Span | undefined)[] {
  const texts = [...textsOf(content)];
  const letterAt = (place: number): Letter | undefined => {
    const text = texts.find(({ at, end }) => place >= at && place < end);
    return text?.read()[place - text.at];
  };
  return places.map(({ from, to }) => {
    const [one, other] = [letterAt(from), letterAt(to - 1)];
    return one && other && { from: one.from, to: other.to };
  });
}

export const writtenPlace = (content: string, from: number, to: number): Span | undefined => writtenPlaces(content, [{ from, to }])[0];
