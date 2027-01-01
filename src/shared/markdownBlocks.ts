export type MarkdownBlock =
  | { type: "paragraph"; lines: string[] }
  | { type: "heading"; level: MarkdownHeadingLevel; text: string }
  | { type: "code"; content: string; language?: string }
  | { type: "visualization"; path: string }
  | { type: "ul"; items: string[]; indent: number }
  | { type: "ol"; items: string[]; start?: number; indent: number }
  | { type: "table"; headers: string[]; rows: string[][] }
  /** A quote: lines that start with ">", their text parsed again as blocks. */
  | { type: "quote"; blocks: MarkdownBlock[] };

export type MarkdownHeadingLevel = 1 | 2 | 3;

// One test per kind of line, used both to start a block and to end a
// paragraph: a line that ends a paragraph always starts another block, so the
// parse always moves on. `s` lets an item or heading hold a line separator.
const HEADING_RE = /^(#{1,3})\s+(.+)$/s;
const LIST_ITEM_RE = /^(\s*)(?:([-*])|(\d+)[.)])\s+(.+)$/s;
// Up to three spaces before the ">", and one space after it, as in CommonMark.
const QUOTE_LINE_RE = /^ {0,3}> ?(.*)$/s;
// Quotes nested deeper stay as written: each level parses its text again, so
// a line of thousands of ">" would run out of stack and blank the window.
const MAX_QUOTE_DEPTH = 16;

/** Codex puts a JSON reference on a line of its own. Incomplete streamed
 *  references and examples in quotes or code stay ordinary Markdown. */
function visualizationPath(line: string): string | undefined {
  const match = /^\ue200visualize\ue202(\{.*\})\ue201$/.exec(line.trim());
  if (!match) return undefined;
  try {
    const { path } = JSON.parse(match[1]) as { path?: unknown };
    return typeof path === "string" && /^(?:\/|[a-z]:[\\/]).+\.html$/i.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/** `firstLines` takes the line each block begins on, those of a quote counted in the quote's own lines. */
export function markdownBlocks(content: string, depth = 0, visualizations = false, firstLines?: Map<MarkdownBlock, number>): MarkdownBlock[] {
  const quotes = depth < MAX_QUOTE_DEPTH;
  // A lone carriage return ends a line too, as in CommonMark.
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  const starts: number[] = [];
  let index = 0;
  const readFrom = (from: number): number => {
    while (starts.length < blocks.length) starts.push(from);
    return index;
  };

  for (let from = 0; index < lines.length; from = readFrom(from)) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed) {
      index += 1;
      continue;
    }

    const fence = trimmed.match(/^```(\S*)/);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      blocks.push({ type: "code", language: fence[1] || undefined, content: codeLines.join("\n") });
      continue;
    }

    if (quotes && QUOTE_LINE_RE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const match = lines[index].match(QUOTE_LINE_RE);
        if (match) quoted.push(match[1]);
        // A line without ">" goes on the quote's paragraph, as CommonMark's
        // lazy continuation ("> " + a comment of several lines).
        else if (continuesQuotedParagraph(quoted, lines, index)) quoted.push(lines[index]);
        else break;
        index += 1;
      }
      blocks.push({ type: "quote", blocks: markdownBlocks(quoted.join("\n"), depth + 1, false, firstLines) });
      continue;
    }

    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length as MarkdownHeadingLevel, text: heading[2].trim() });
      index += 1;
      continue;
    }

    if (isMarkdownTableStart(lines, index)) {
      const headers = parseMarkdownTableRow(lines[index]);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && isMarkdownTableRow(lines[index])) {
        rows.push(normalizeMarkdownTableRow(parseMarkdownTableRow(lines[index]), headers.length));
        index += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    const listMatch = line.match(LIST_ITEM_RE);
    if (listMatch) {
      const indent = markdownIndent(listMatch[1]);
      const ordered = Boolean(listMatch[3]);
      const start = ordered ? Number.parseInt(listMatch[3], 10) : undefined;
      const items: string[] = [];
      while (index < lines.length) {
        const current = lines[index];
        const match = current.match(LIST_ITEM_RE);
        if (!match || Boolean(match[3]) !== ordered || markdownIndent(match[1]) !== indent) {
          break;
        }
        items.push(match[4].trim());
        index += 1;
      }
      blocks.push(ordered ? { type: "ol", items, start, indent } : { type: "ul", items, indent });
      continue;
    }

    // No other block starts here, so this line opens a paragraph that runs
    // until a blank line or the start of another block.
    const paragraphLines = [line];
    index += 1;
    while (index < lines.length && !endsParagraph(lines, index, quotes)) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    if (!visualizations) {
      blocks.push({ type: "paragraph", lines: paragraphLines });
      continue;
    }
    let start = 0;
    paragraphLines.forEach((text, at) => {
      const path = visualizationPath(text);
      if (!path) return;
      if (at > start) blocks.push({ type: "paragraph", lines: paragraphLines.slice(start, at) });
      blocks.push({ type: "visualization", path });
      start = at + 1;
    });
    if (start < paragraphLines.length) blocks.push({ type: "paragraph", lines: paragraphLines.slice(start) });
  }

  const read = normalizeOrderedListStarts(blocks);
  read.forEach((block, position) => firstLines?.set(block, starts[position]!));
  return read;
}

function normalizeOrderedListStarts(blocks: MarkdownBlock[]): MarkdownBlock[] {
  const nextOrderedStarts = new Map<number, number>();
  const continuableOrderedIndents = new Set<number>();

  return blocks.map((block) => {
    if (block.type === "heading") {
      nextOrderedStarts.clear();
      continuableOrderedIndents.clear();
      return block;
    }

    if (block.type === "ol") {
      const requestedStart = block.start ?? 1;
      const nextStart = nextOrderedStarts.get(block.indent);
      const start = continuableOrderedIndents.has(block.indent) && requestedStart === 1 && nextStart !== undefined ? nextStart : requestedStart;
      nextOrderedStarts.set(block.indent, start + block.items.length);
      continuableOrderedIndents.add(block.indent);
      return { ...block, start };
    }

    if (block.type !== "ul") {
      nextOrderedStarts.clear();
      continuableOrderedIndents.clear();
    }

    return block;
  });
}

/** A blank line, or a line that starts a code block, quote, heading, table or list. */
function endsParagraph(lines: string[], index: number, quotes = true): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  return !trimmed || trimmed.startsWith("```") || (quotes && QUOTE_LINE_RE.test(line)) || HEADING_RE.test(trimmed) || isMarkdownTableStart(lines, index) || LIST_ITEM_RE.test(line);
}

/** Whether a line without ">" still belongs to the quote above it: the
 *  quote's last line is text (not a heading, a table row or code) and this
 *  line starts no block of its own. */
function continuesQuotedParagraph(quoted: string[], lines: string[], index: number): boolean {
  const last = (quoted[quoted.length - 1] ?? "").replace(/^(?: {0,3}> ?)+/, "");
  if (!last.trim() || !lines[index].trim()) return false;
  // Inside a quoted code block a line without ">" ends the quote.
  if (quoted.filter((entry) => entry.replace(/^(?: {0,3}> ?)+/, "").trim().startsWith("```")).length % 2 === 1) return false;
  return !last.trim().startsWith("```") && !HEADING_RE.test(last.trim()) && !isMarkdownTableRow(last) && !endsParagraph(lines, index);
}

function markdownIndent(value: string): number {
  return value.replace(/\t/g, "    ").length;
}

function isMarkdownTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length || !isMarkdownTableRow(lines[index])) {
    return false;
  }
  const headers = parseMarkdownTableRow(lines[index]);
  if (headers.length < 2) {
    return false;
  }
  const separator = parseMarkdownTableRow(lines[index + 1]);
  return separator.length === headers.length && separator.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s+/g, "")));
}

function isMarkdownTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && parseMarkdownTableRow(line).length > 1;
}

function normalizeMarkdownTableRow(row: string[], columnCount: number): string[] {
  if (row.length === columnCount) {
    return row;
  }
  if (row.length > columnCount) {
    return row.slice(0, columnCount);
  }
  return [...row, ...Array.from({ length: columnCount - row.length }, () => "")];
}

/** Where the cells of a table's row are written in its line. */
export function tableCellSpans(line: string): { from: number; to: number }[] {
  const trimmed = line.trim();
  const isFramed = trimmed.startsWith("|") && trimmed.endsWith("|");
  const last = line.trimEnd().length - (isFramed ? 1 : 0);
  const cells: { from: number; to: number }[] = [];
  let from = line.length - line.trimStart().length + (isFramed ? 1 : 0);
  for (let index = from; index <= last; index += 1) {
    if (line[index] === "\\" && line[index + 1] === "|" && index + 1 < last) index += 1;
    else if (line[index] === "|" || index === last) {
      const cell = line.slice(from, index);
      const at = from + cell.indexOf(cell.trim());
      cells.push({ from: at, to: at + cell.trim().length });
      from = index + 1;
    }
  }
  return cells;
}

const parseMarkdownTableRow = (line: string): string[] => tableCellSpans(line).map(({ from, to }) => line.slice(from, to).replace(/\\\|/g, "|"));

/** Whether two blocks draw the same: a block of a text parsed again (a
 *  streamed reply on every chunk) is a new object even when it did not change. */
export function sameMarkdownBlock(before: MarkdownBlock, after: MarkdownBlock): boolean {
  if (before === after) return true;
  switch (before.type) {
    case "paragraph":
      return after.type === "paragraph" && sameStrings(before.lines, after.lines);
    case "heading":
      return after.type === "heading" && before.level === after.level && before.text === after.text;
    case "code":
      return after.type === "code" && before.content === after.content && before.language === after.language;
    case "visualization":
      return after.type === "visualization" && before.path === after.path;
    case "ul":
      return after.type === "ul" && before.indent === after.indent && sameStrings(before.items, after.items);
    case "ol":
      return after.type === "ol" && before.indent === after.indent && before.start === after.start && sameStrings(before.items, after.items);
    case "table":
      return after.type === "table" && sameStrings(before.headers, after.headers) && before.rows.length === after.rows.length
        && before.rows.every((row, index) => sameStrings(row, after.rows[index]!));
    case "quote":
      return after.type === "quote" && before.blocks.length === after.blocks.length
        && before.blocks.every((block, index) => sameMarkdownBlock(block, after.blocks[index]!));
  }
}

function sameStrings(before: readonly string[], after: readonly string[]): boolean {
  return before.length === after.length && before.every((value, index) => value === after[index]);
}
