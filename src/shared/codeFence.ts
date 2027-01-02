/**
 * The fences of a block of code, by one rule wherever a text is read line by
 * line (CommonMark's): a block opened by N marks ends at a line of N or more
 * of them and nothing else. One opened by fewer stands inside it as it is
 * written: that is how a paper shows what a question to the User looks like.
 */
export interface CodeFence {
  marks: string;
  /** The word right after them; empty when there is none. */
  language: string;
}

/** How a reader looks for blocks; the app draws one opened by three marks or more at any indent, and nothing else. */
interface Reading {
  /** `~~~` too. */
  tildes?: boolean;
  /** A block that begins on the first line of a list's item too ("- ```js"). */
  items?: boolean;
  /** None that stands further in than three spaces, CommonMark's limit outside a list. */
  outsideLists?: boolean;
}

const ITEM = /^\s*(?:(?:[-*+]|\d+[.)])\s+)+/;

/** The fence a line opens a block with. "```x```" opens none: it is code within a line. */
export function openingFence(line: string, { tildes = false, items = false, outsideLists = false }: Reading = {}): CodeFence | undefined {
  const text = (items ? line.replace(ITEM, "") : line).trim();
  const marks = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
  if (!marks || (outsideLists && !/^ {0,3}\S/.test(line))) return undefined;
  const info = text.slice(marks.length);
  return (marks.startsWith("~") ? tildes : !info.includes("`")) ? { marks, language: /^\S*/.exec(info)![0] } : undefined;
}

export function closesFence(line: string, { marks }: CodeFence): boolean {
  const closing = line.trim();
  return closing.startsWith(marks) && /^(?:`+|~+)$/.test(closing);
}

/** The line that ends the block whose text begins at `from`; past the last one while it is not closed. */
export function fenceEnd(lines: readonly string[], from: number, fence: CodeFence): number {
  let end = from;
  while (end < lines.length && !closesFence(lines[end]!, fence)) end += 1;
  return end;
}

/** The fence a whole text begins with. */
export const leadingFence = (text: string): CodeFence | undefined => openingFence(text.trimStart().split("\n", 1)[0]!, { tildes: true });

/** The fence of a block these lines leave open. */
export const fenceLeftOpen = (lines: readonly string[]): CodeFence | undefined =>
  lines.reduce<CodeFence | undefined>((open, line) => (open ? (closesFence(line, open) ? undefined : open) : openingFence(line)), undefined);

/** A piece of code of three marks and more in a text, its marks included. */
interface CodePiece {
  from: number;
  to: number;
  /** A block that nothing ends: it goes to the end of the text. */
  isOpen: boolean;
}

/** The code of three marks and more in a text, in the order it is written: a block goes to the line that ends it, and
 *  marks that open none, or one that is never ended, to the next such marks. */
export function codePieces(content: string): CodePiece[] {
  const pieces: CodePiece[] = [];
  const lines = content.split("\n");
  // Where the line being read begins, and from where on it is read.
  let [at, start, column] = [0, 0, 0];
  const goTo = (place: number): void => {
    while (start + lines[at]!.length < place) start += lines[at++]!.length + 1;
    column = place - start;
  };
  // Nothing further on ends a block, or code, of so many marks; nor of more.
  let [unclosed, unpaired] = [Infinity, Infinity];
  const run = /`{3,}/g;
  while (at < lines.length) {
    run.lastIndex = column;
    const found = run.exec(lines[at]!);
    if (!found) {
      start += lines[at++]!.length + 1;
      column = 0;
      continue;
    }
    const [marks] = found;
    const from = start + found.index;
    const fence = column === 0 ? openingFence(lines[at]!, { items: true }) : undefined;
    const end = fence && marks.length < unclosed ? fenceEnd(lines, at + 1, fence) : lines.length;
    if (end < lines.length) {
      for (; at < end; at += 1) start += lines[at]!.length + 1;
      column = lines[end]!.trimEnd().length;
      pieces.push({ from, to: start + column, isOpen: false });
      continue;
    }
    if (fence) unclosed = Math.min(unclosed, marks.length);
    const next = marks.length < unpaired ? content.indexOf(marks, from + marks.length) : -1;
    if (next >= 0) {
      let to = next + marks.length;
      while (content[to] === "`") to += 1;
      pieces.push({ from, to, isOpen: false });
      goTo(to);
      continue;
    }
    unpaired = Math.min(unpaired, marks.length);
    if (fence) pieces.push({ from, to: content.length, isOpen: true });
    column = found.index + marks.length;
  }
  return pieces;
}

/** A text without its code of three marks and more, in which no `@name`, command or file is read. */
export function withoutFencedCode(content: string): string {
  let [kept, from] = ["", 0];
  for (const piece of codePieces(content)) {
    if (piece.isOpen) continue;
    kept += content.slice(from, piece.from);
    from = piece.to;
  }
  return kept + content.slice(from);
}

/** A text as a block of code, whatever code it holds itself. */
export function inCodeBlock(text: string, language = ""): string {
  const fence = "`".repeat([...text.matchAll(/`+/g)].reduce((most, [run]) => Math.max(most, run.length + 1), 3));
  return `${fence}${language}\n${text}\n${fence}`;
}
