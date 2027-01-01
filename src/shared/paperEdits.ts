import type { PaperEdit } from "./types";

/** How much of a piece a refusal quotes: its beginning tells which one it is. */
const QUOTED = 160;
export const quoted = (text: string): string => JSON.stringify(text.length > QUOTED ? `${text.slice(0, QUOTED)}…` : text);

/** Where `piece` stands in `text`, at every place, those that overlap too. */
export function placesOf(text: string, piece: string): number[] {
  const places: number[] = [];
  for (let at = text.indexOf(piece); at !== -1; at = text.indexOf(piece, at + 1)) places.push(at);
  return places;
}

const withoutBlanks = (text: string): string => text.replace(/\s+/g, "");
const lineAt = (text: string, at: number): number => text.slice(0, at).split("\n").length;

/** The one place of a piece in a paper's text as it is written, or why it cannot be told. */
export function pieceIn(content: string, piece: string): { at: number } | { problem: string } {
  const places = placesOf(content, piece);
  if (places.length === 1) return { at: places[0]! };
  if (places.length > 1) {
    const lines = [...new Set(places.map((at) => lineAt(content, at)))];
    return { problem: `${quoted(piece)} stands in the text ${places.length} times (line${lines.length === 1 ? "" : "s"} ${lines.slice(0, 10).join(", ")}${lines.length > 10 ? "…" : ""}): take more of the text around the one you mean.` };
  }
  return {
    problem: `${quoted(piece)} is not in the text. ${withoutBlanks(content).includes(withoutBlanks(piece)) ? "It differs only in spaces or line breaks: copy"
      : "Copy"} it exactly as it is written in the paper's content, with its Markdown marks and line breaks.`
  };
}

/**
 * A paper's text with some pieces of it replaced, or why it is not done. Each
 * old piece is looked for in the text as the member read it, never in what
 * another piece of the same call puts there, so their order means nothing.
 */
export function withEdits(content: string, edits: readonly PaperEdit[]): { content: string } | { problem: string } {
  const placed: { at: number; number: number; edit: PaperEdit }[] = [];
  const problems: string[] = [];
  edits.forEach((edit, index) => {
    const number = index + 1;
    const found = !edit.oldText ? { problem: "oldText is empty. To add text, take the words it goes next to and repeat them in newText." }
      : edit.oldText === edit.newText ? { problem: `newText is the same as oldText (${quoted(edit.oldText)}): there is nothing to change.` }
        : pieceIn(content, edit.oldText);
    if ("problem" in found) problems.push(`- Edit ${number}: ${found.problem}`);
    else placed.push({ at: found.at, number, edit });
  });
  placed.sort((one, other) => one.at - other.at);
  placed.forEach(({ at, number }, index) => {
    const before = placed[index - 1];
    if (before && before.at + before.edit.oldText.length > at) problems.push(`- Edits ${before.number} and ${number} change the same text: make them one edit.`);
  });
  if (problems.length > 0) return { problem: problems.join("\n") };
  let [text, from] = ["", 0];
  for (const { at, edit } of placed) {
    text += content.slice(from, at) + edit.newText;
    from = at + edit.oldText.length;
  }
  return { content: text + content.slice(from) };
}
