import type { WordedDocument } from "./documentWords";
import { lockedTextChange } from "./lockedText";
import type { Passage } from "./types";

/** How much of a change is quoted, and of the text that stands around it. */
const [QUOTED, AROUND] = [600, 60];
const quote = (text: string): string => JSON.stringify(text.length > QUOTED ? `${text.slice(0, QUOTED)}…` : text);

/** What a version made of one locked text, change by change and word for
 *  word, as the member that wrote the version is told it. */
export function touchedWords(before: WordedDocument, passage: Passage, after: WordedDocument): string[] {
  const pieces = lockedTextChange(before, passage, after);
  const changes = pieces.flatMap(({ kind, text }, index): string[] => {
    const [last, next] = [pieces[index - 1], pieces[index + 1]];
    // Told with the words it took the place of.
    if (!kind || (kind === "added" && last?.kind === "removed")) return [];
    const added = kind === "added" ? text : next?.kind === "added" ? next.text : undefined;
    const [left, right] = [last?.text ?? "", (kind === "removed" && added !== undefined ? pieces[index + 2] : next)?.text ?? ""];
    const said = kind === "added" ? `${quote(text.trim())} was put in`
      : added === undefined ? `${quote(text.trim())} was taken out`
        : added.trim() === text.trim() ? `${quote(text.trim())} reads the same but is drawn differently (bold, italics, code, a link's address, a picture's file, or the kind of its line)`
          : `${quote(text.trim())} became ${quote(added.trim())}`;
    const around = `${left.length > AROUND ? `…${left.slice(-AROUND)}` : left}${kind === "removed" ? text.slice(0, QUOTED) : " "}${right.length > AROUND ? `${right.slice(0, AROUND)}…` : right}`;
    return [left.trim() || right.trim() ? `${said}, in ${quote(around.replace(/\s+/g, " ").trim())}` : said];
  });
  return changes.length > 0 ? changes : [`${quote(passage.quote)} stands in another place or under another heading`];
}
