import { documentText, type PlacedBlock } from "./documentText";
import { withWords, wordsOfCode, type DocumentWord } from "./documentWords";
import type { MarkdownBlock } from "./markdownBlocks";
import { parseMarkdownInline } from "./markdownInline";
import type { DecisionCard } from "./types";

/**
 * A document cut into rows: a paragraph, a heading, an item of a list, a row of
 * a table, a line of code, a picture that stands by itself, a question to the
 * User. So it is compared (documentComparison.ts), and so a piece of it is
 * taken out of the text while something else stands in its place (cutBlocks).
 */
type RowKind = "paragraph" | "heading" | "item" | "table" | "code" | "picture" | "card";

/** What one row is drawn from: its block with this row alone in it. */
interface BlockRow {
  kind: RowKind;
  placed: PlacedBlock;
  /** How many lines after its block's first one it is written, and on how many. */
  line: number;
  lines: number;
  card?: DecisionCard;
}

export interface DocumentRow extends BlockRow {
  /** Which block it is a row of: two rows of one table stand in it together. */
  block: number;
  /** The same for two rows that read the same and are drawn the same. An item's number is none of it. */
  key: string;
  words: readonly DocumentWord[];
}

const endOfText = ({ starts, end }: PlacedBlock, index: number): number => (index + 1 < starts.length ? starts[index + 1]! - 1 : end);

/** A list, a table or code with only some of its items, rows or lines; a table keeps its heads. */
function partOf(placed: PlacedBlock, from: number, to: number): PlacedBlock {
  const { block, starts, end } = placed;
  switch (block.type) {
    case "ul":
    case "ol": {
      const items = block.items.slice(from, to);
      return {
        ...placed, at: starts[from]!, end: endOfText(placed, to - 1), starts: starts.slice(from, to),
        block: block.type === "ul" ? { ...block, items } : { ...block, items, start: (block.start ?? 1) + from }
      };
    }
    case "table": {
      const columns = block.headers.length;
      return {
        ...placed, at: starts[from * columns]!, end: endOfText(placed, to * columns - 1),
        starts: [...starts.slice(0, columns), ...starts.slice(Math.max(1, from) * columns, to * columns)],
        block: { ...block, rows: block.rows.slice(Math.max(0, from - 1), to - 1) }
      };
    }
    case "code": {
      const lines = block.content.split("\n");
      const at = placed.at + lines.slice(0, from).reduce((sum, { length }) => sum + length + 1, 0);
      const content = lines.slice(from, to).join("\n");
      return { ...placed, at, end: to < lines.length ? at + content.length : end, starts: [at], block: { ...block, content } };
    }
    default: return placed;
  }
}

/** How many rows a block has by itself. */
function countOf(block: MarkdownBlock): number {
  switch (block.type) {
    case "ul":
    case "ol": return block.items.length;
    case "table": return block.rows.length + 1;
    case "code": return block.content.split("\n").length;
    default: return 1;
  }
}

const isPicture = ({ lines }: Extract<MarkdownBlock, { type: "paragraph" }>): boolean => {
  const [only, ...rest] = lines.length === 1 ? parseMarkdownInline(lines[0]!.trim(), { pictures: true }) : [];
  return only?.type === "picture" && rest.length === 0;
};

function rowsOfBlock(placed: PlacedBlock, firstLines: ReadonlyMap<MarkdownBlock, number>): BlockRow[] {
  const { block, card, inner } = placed;
  if (card) return [{ kind: "card", card, placed, line: 0, lines: (block.type === "code" ? countOf(block) : 0) + 2 }];
  const each = (kind: RowKind, skipped: (row: number) => number): BlockRow[] =>
    Array.from({ length: countOf(block) }, (_none, row) => ({ kind, placed: partOf(placed, row, row + 1), line: row + skipped(row), lines: 1 }));
  switch (block.type) {
    case "ul":
    case "ol": return each("item", () => 0);
    // Under its heads a table has the line that makes it one, and over code stands its fence.
    case "table": return each("table", (row) => (row > 0 ? 1 : 0));
    case "code": return each("code", () => 1);
    case "paragraph": return [{ kind: isPicture(block) ? "picture" : "paragraph", placed, line: 0, lines: block.lines.length }];
    case "quote": return inner.flatMap((one) => rowsOfBlock(one, firstLines).map((row) => ({
      ...row, line: row.line + (firstLines.get(one.block) ?? 0),
      placed: { ...placed, at: row.placed.at, end: row.placed.end, inner: [row.placed], block: { ...block, blocks: [row.placed.block] } }
    })));
    default: return [{ kind: "heading", placed, line: 0, lines: 1 }];
  }
}

const languageOf = (block: MarkdownBlock): string => (block.type === "code" ? block.language ?? "" : block.type === "quote" ? block.blocks.map(languageOf).join() : "");

/** `anyBlock`: a row is the same in a heading, a list or a paragraph (documentWords). */
export function documentRows(content: string, anyBlock = false): DocumentRow[] {
  const firstLines = new Map<MarkdownBlock, number>();
  const { text, blocks, words } = withWords(documentText(content, undefined, undefined, firstLines), anyBlock);
  let next = 0;
  const wordsTo = (end: number): DocumentWord[] => {
    const first = next;
    while (next < words.length && words[next]!.to <= end) next += 1;
    return words.slice(first, next);
  };
  return blocks.flatMap((block, index) => rowsOfBlock(block, firstLines).map((row): DocumentRow => {
    const { card, placed: { at, end, block: { type } } } = row;
    const placed = { ...row, line: row.line + firstLines.get(block.block)! + 1, block: index };
    wordsTo(at);
    if (card) return { ...placed, words: [], key: `card ${JSON.stringify(card)}` };
    const own = wordsTo(end);
    if (row.kind !== "code") return { ...placed, words: own, key: own.map(({ key }) => key).join("\u0000") };
    const line = text.slice(at, end);
    return { ...placed, words: wordsOfCode(line, at), key: `${type} ${languageOf(row.placed.block)}\n${line}` };
  }));
}

/** Something that stands in the text in place of the rows within `from`..`to`; `from` the same as `to`, between two rows. */
export interface InPlace {
  id: string;
  from: number;
  to: number;
}

/** What is drawn of a document one under another: a block, the part of one that is left, or (`ids`) what stands in place of its rows. */
export interface ShownPart {
  key: string;
  at: number;
  end: number;
  /** The last place of the text that is its own: what stands under it has its place up to here. */
  until: number;
  placed?: PlacedBlock;
  ids?: readonly string[];
}

/** The rows of a block that stand within `from`..`to`, as a block; none when there are none. */
function within(placed: PlacedBlock, from: number, to: number): PlacedBlock | undefined {
  if (from <= placed.at && to >= placed.end) return placed;
  const { block, inner } = placed;
  if (block.type === "quote") {
    const left = inner.flatMap((one) => within(one, from, to) ?? []);
    return left.length ? { ...placed, at: left[0]!.at, end: left.at(-1)!.end, inner: left, block: { ...block, blocks: left.map((one) => one.block) } } : undefined;
  }
  const rows = Array.from({ length: countOf(block) }, (_none, row) => row).filter((row) => {
    const { at, end } = partOf(placed, row, row + 1);
    return at >= from && end <= to;
  });
  const [first, last] = [rows[0], rows.at(-1)];
  // The heads of a table alone say nothing: they stand over its rows.
  if (first === undefined || (block.type === "table" && last === 0)) return undefined;
  return partOf(placed, first, last! + 1);
}

/** The blocks with these in the place of some of their rows. Where two take the same rows, one stands under the other. */
export function cutBlocks(blocks: readonly PlacedBlock[], instead: readonly InPlace[] = []): ShownPart[] {
  const places: { ids: string[]; from: number; to: number }[] = [];
  for (const { id, from, to } of [...instead].sort((one, other) => one.from - other.from || one.to - other.to)) {
    const last = places.at(-1);
    if (last && (from < last.to || (from === last.from && to === last.to))) [last.to, last.ids] = [Math.max(last.to, to), [...last.ids, id]];
    else places.push({ ids: [id], from, to });
  }
  const shown: Omit<ShownPart, "until">[] = [];
  let [next, past] = [0, 0];
  blocks.forEach((placed, index) => {
    if (placed.card) return void shown.push({ key: `card ${placed.card.id}`, at: placed.at, end: placed.at, placed });
    let part = 0;
    const add = (left: PlacedBlock | undefined): void => {
      if (left) shown.push({ key: part ? `${index}.${part}` : `${index}`, at: left.at, end: left.end, placed: left });
      part += 1;
    };
    while (places[next] && places[next]!.from <= placed.end) {
      const { ids, from, to } = places[next]!;
      add(within(placed, past, from === to ? from : from - 1));
      shown.push({ key: `in place ${ids.join(" ")}`, at: from, end: to, ids });
      past = Math.max(past, from === to ? from : to + 1);
      next += 1;
    }
    add(within(placed, past, placed.end));
  });
  // A question, and what stands between two rows, has no place of the text for itself.
  const ownsPlaces = ({ at, end, placed }: Omit<ShownPart, "until">): boolean => !placed?.card && (placed !== undefined || end > at);
  return shown.map((one, index) => ({
    ...one, until: ownsPlaces(one) ? (shown.slice(index + 1).find(ownsPlaces)?.at ?? Infinity) - 1 : -1
  }));
}
