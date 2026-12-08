export type MarkdownBlock =
  | { type: "paragraph"; lines: string[] }
  | { type: "heading"; level: MarkdownHeadingLevel; text: string }
  | { type: "code"; content: string; language?: string }
  | { type: "ul"; items: string[]; indent: number }
  | { type: "ol"; items: string[]; start?: number; indent: number }
  | { type: "table"; headers: string[]; rows: string[][] };

export type MarkdownHeadingLevel = 1 | 2 | 3;

// One test per kind of line, used both to start a block and to end a
// paragraph: a line that ends a paragraph always starts another block, so the
// parse always moves on. `s` lets an item or heading hold a line separator.
const HEADING_RE = /^(#{1,3})\s+(.+)$/s;
const LIST_ITEM_RE = /^(\s*)(?:([-*])|(\d+)[.)])\s+(.+)$/s;

export function markdownBlocks(content: string): MarkdownBlock[] {
  // A lone carriage return ends a line too, as in CommonMark.
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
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
    while (index < lines.length && !endsParagraph(lines, index)) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push({ type: "paragraph", lines: paragraphLines });
  }

  return normalizeOrderedListStarts(blocks);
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

/** A blank line, or a line that starts a code block, heading, table or list. */
function endsParagraph(lines: string[], index: number): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  return !trimmed || trimmed.startsWith("```") || HEADING_RE.test(trimmed) || isMarkdownTableStart(lines, index) || LIST_ITEM_RE.test(line);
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

function parseMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  const content = trimmed.startsWith("|") && trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed;
  const cells: string[] = [];
  let current = "";

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (character === "\\" && content[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (character === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  cells.push(current.trim());
  return cells;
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
    case "ul":
      return after.type === "ul" && before.indent === after.indent && sameStrings(before.items, after.items);
    case "ol":
      return after.type === "ol" && before.indent === after.indent && before.start === after.start && sameStrings(before.items, after.items);
    case "table":
      return after.type === "table" && sameStrings(before.headers, after.headers) && before.rows.length === after.rows.length
        && before.rows.every((row, index) => sameStrings(row, after.rows[index]!));
  }
}

function sameStrings(before: readonly string[], after: readonly string[]): boolean {
  return before.length === after.length && before.every((value, index) => value === after[index]);
}
