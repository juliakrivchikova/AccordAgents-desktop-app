import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightTree } from "@lezer/highlight";

import { codeHighlighter } from "./code-highlight";
import type { PatchRow } from "./recorded-patch-view";

/** A piece of a row's text and its color class ("" for plain text). */
export interface PatchToken {
  text: string;
  className: string;
}

interface Mark {
  from: number;
  to: number;
  className: string;
}

/** The tokens of one line at `from` in a text whose color marks, in order, start at `marks[first]`. */
function lineTokens(line: string, from: number, marks: readonly Mark[], first: number): PatchToken[] {
  const tokens: PatchToken[] = [];
  const to = from + line.length;
  let at = from;
  for (let index = first; index < marks.length && marks[index]!.from < to; index += 1) {
    const mark = marks[index]!;
    if (mark.to <= at) continue;
    const start = Math.max(mark.from, at);
    if (start > at) tokens.push({ text: line.slice(at - from, start - from), className: "" });
    const end = Math.min(mark.to, to);
    tokens.push({ text: line.slice(start - from, end - from), className: mark.className });
    at = end;
  }
  if (at < to) tokens.push({ text: line.slice(at - from), className: "" });
  return tokens;
}

/** Each hunk is read twice: as it was (unchanged and removed rows) to color
 *  the removed rows, and as it is (unchanged and added rows) for the rest. */
const SIDES = [
  { read: (row: PatchRow) => row.kind !== "add", colors: (row: PatchRow) => row.kind === "del" },
  { read: (row: PatchRow) => row.kind !== "del", colors: (row: PatchRow) => row.kind !== "del" }
];

/**
 * The rows of a recorded change in the colors of the file's language, so
 * Review reads like the editor. undefined for a language not known.
 */
export async function highlightPatchRows(filename: string, hunks: readonly PatchRow[][]): Promise<PatchToken[][][] | undefined> {
  const description = LanguageDescription.matchFilename(languages, filename);
  if (!description) return undefined;
  const { parser } = (await description.load()).language;
  return hunks.map((rows) => {
    const tokens: PatchToken[][] = rows.map((row) => [{ text: row.text, className: "" }]);
    for (const side of SIDES) {
      const read = rows.flatMap((row, index) => side.read(row) ? [index] : []);
      const marks: Mark[] = [];
      highlightTree(parser.parse(read.map((index) => rows[index]!.text).join("\n")), codeHighlighter, (from, to, className) => {
        marks.push({ from, to, className });
      });
      let offset = 0;
      let first = 0;
      for (const index of read) {
        const row = rows[index]!;
        while (first < marks.length && marks[first]!.to <= offset) first += 1;
        if (side.colors(row)) tokens[index] = lineTokens(row.text, offset, marks, first);
        offset += row.text.length + 1;
      }
    }
    return tokens;
  });
}
