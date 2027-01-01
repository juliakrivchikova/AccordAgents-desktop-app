import { decisionCards } from "./decisionCards";
import { locatePassage, type DocumentText } from "./documentText";
import { documentWords, type DocumentWord } from "./documentWords";
import { inlineNodeText } from "./markdownInline";
import type { EditedWords, Passage, WordsRun } from "./types";
import { isFixed, linesOf, withoutQuotes, writtenTextAt, type Letter, type WrittenPiece, type WrittenText } from "./writtenText";

/**
 * The User changes words of a paper where she reads them. What she has in the
 * field is the selected words with what she typed: a letter that stands as it
 * was keeps its look (bold, emphasis, code, a link), a typed one takes that of the
 * letter it stands for. Only what she changed is written anew; the rest of
 * the content stays as it is, letter by letter.
 */

interface RunLetter { text: string; at: number; typed: boolean }

const lettersOfRuns = (runs: readonly WordsRun[]): RunLetter[] =>
  runs.flatMap(({ text, at, typed = false }) => text.split("").map((sign, index) => ({ text: sign, at: typed ? at : at + index, typed })));

const runsOfLetters = (letters: readonly RunLetter[]): WordsRun[] => letters.reduce<WordsRun[]>((runs, { text, at, typed }) => {
  const last = runs.at(-1);
  if (last && typed === Boolean(last.typed) && at === (typed ? last.at : last.at + last.text.length)) last.text += text;
  else runs.push({ text, at, ...(typed ? { typed } : {}) });
  return runs;
}, []);

export const wordsOfRuns = (runs: readonly WordsRun[]): string => runs.map(({ text }) => text).join("");

/** The words as they were selected. */
export const untouchedRuns = (words: string): WordsRun[] => [{ text: words, at: 0 }];

/** The runs once the field reads `words`, with the caret at `caret`: one stretch of them was put in another's place. */
export function retyped(runs: readonly WordsRun[], words: string, caret: number): WordsRun[] {
  const letters = lettersOfRuns(runs);
  const before = wordsOfRuns(runs);
  let tail = 0;
  while (tail < Math.min(before.length, words.length - caret) && before[before.length - 1 - tail] === words[words.length - 1 - tail]) tail += 1;
  let head = 0;
  while (head < Math.min(before.length, words.length) - tail && before[head] === words[head]) head += 1;
  // What is typed over others looks as the first of them; put between, as what it goes on.
  const like = letters[head < letters.length - tail ? head : Math.max(0, head - 1)]?.at ?? 0;
  const typed = words.slice(head, words.length - tail).split("").map((text): RunLetter => ({ text, at: like, typed: true }));
  return runsOfLetters([...letters.slice(0, head), ...typed, ...letters.slice(letters.length - tail)]);
}

/** How much of what stood around the words has to stand there still: the same words elsewhere are not these. */
const TELLING = 12;

/** Signs written together with the words are of the same word: "nine" in "nineteen" is not "nine", and "10" in "10,5" is not "10". */
const GLUED = 3;
const gluedBefore = (text: string): string => /\S*$/.exec(text.slice(-GLUED))![0];
const gluedAfter = (text: string): string => /^\S*/.exec(text.slice(0, GLUED))![0];

/** Where the selected words stand in a text now; none once they, or what was around them, read differently. */
export function standsNow({ text }: Pick<DocumentText, "text">, passage: Passage): { from: number; to: number } | undefined {
  const { from, to, found } = locatePassage(text, passage);
  if (!found) return undefined;
  const { before, after } = passage;
  if (gluedBefore(text.slice(0, from)) !== gluedBefore(before) || gluedAfter(text.slice(to)) !== gluedAfter(after)) return undefined;
  let around = 0;
  for (let step = 1; step <= before.length && text[from - step] === before[before.length - step]; step += 1) around += 1;
  for (let step = 0; step < after.length && text[to + step] === after[step]; step += 1) around += 1;
  return around >= Math.min(TELLING, before.length + after.length) ? { from, to } : undefined;
}

const withoutBlanks = (text: string): string => text.replace(/\s+/g, "");

/** Whether a text reads as she made it already, between what stood on both sides: with little before it, or after it, at that very end of the text. */
export function isWritten({ text }: Pick<DocumentText, "text">, { passage: { before, after }, runs }: EditedWords): boolean {
  const [whole, hers] = [withoutBlanks(text), withoutBlanks(before.slice(-TELLING) + wordsOfRuns(runs) + after.slice(0, TELLING))];
  const [isFirst, isLast] = [before.length < TELLING, after.length < TELLING];
  if (isFirst && isLast) return whole === hers;
  return isFirst ? whole.startsWith(hers) : isLast ? whole.endsWith(hers) : whole.includes(hers);
}

/** The text that holds these words, when they are in one and she can change them there: no picture and no link that shows a name of its own. */
export function wordsInPlace(content: string, { from, to }: { from: number; to: number }): WrittenText | undefined {
  const text = to > from ? writtenTextAt(content, from, to) : undefined;
  return text?.letters.slice(from - text.at, to - text.at).some(({ piece }) => piece && isFixed(piece)) ? undefined : text;
}

/** A letter of the text as it will be: one that stands, or (`typed`) one that only looks as it. */
type NewLetter = Letter & { typed?: boolean };

const isBlank = ({ text }: Pick<Letter, "text">): boolean => !text.trim();
const isAddress = (words: string): boolean => /^https?:\/\/\S+$/i.test(words);
const textOf = (letters: readonly Pick<Letter, "text">[]): string => letters.map(({ text }) => text).join("");

/** Neighbours that stand in the same mark, or in the same piece. */
function together<Part>(letters: readonly NewLetter[], partOf: (letter: NewLetter) => Part): { part: Part; letters: NewLetter[] }[] {
  return letters.reduce<{ part: Part; letters: NewLetter[] }[]>((groups, letter) => {
    const last = groups.at(-1);
    if (last && last.part === partOf(letter)) last.letters.push(letter);
    else groups.push({ part: partOf(letter), letters: [letter] });
    return groups;
  }, []);
}

/** A typed sign that would end the code or the link it stands in stands beside it, and a link without a word is none. */
function settled(letters: readonly NewLetter[]): NewLetter[] {
  const plain = ({ piece: _, ...letter }: NewLetter): NewLetter => letter;
  const apart = letters.map((letter) => (letter.typed && letter.piece && letter.text === (letter.piece.node.type === "code" ? "`" : "]") ? plain(letter) : letter));
  return together(apart, ({ piece }) => piece).flatMap(({ part, letters: own }) => (part && part.node.type !== "code" && own.every(isBlank) ? own.map(plain) : own));
}

/** Signs that are marks wherever they stand in a line. */
const MARKS = /[*`[]/;
/** Words that read as a paper's own name. */
const REFERENCE = /^#(?:msg|artifact):/;

/** Plain words as markdown. `escapes`: what would be read as a mark is written as a plain sign. `opens`: they begin a line; `isLast`: no bold, code or link stands after them. */
function plainWords(letters: readonly NewLetter[], signOf: (letter: NewLetter) => string, escapes: boolean, opens: boolean, isLast: boolean): string {
  const words = textOf(letters);
  return letters.map((letter, index) => {
    const sign = signOf(letter);
    // Written as a plain sign already.
    if (!escapes || sign !== letter.text) return sign;
    const lineAt = words.lastIndexOf("\n", index - 1) + 1;
    const [over, rest] = [words.slice(lineAt, index), words.slice(index + 1)];
    const startsBlock = (opens || lineAt > 0) && (over.trim() ? /^\s*\d+$/.test(over) && /[.)]/.test(sign) && /^\s/.test(rest) : /[->#]/.test(sign));
    const takesMeaning = sign === "\\" && (/^\\*[*`[\]#>-]/.test(rest) || (!isLast && /^\\*$/.test(rest)));
    return MARKS.test(sign) || REFERENCE.test(sign + rest) || startsBlock || takesMeaning ? `\\${sign}` : sign;
  }).join("");
}

/** An address in brackets ends at the first one that closes. */
const inBrackets = (url: string): string => url.replace(/\(/g, "%28").replace(/\)/g, "%29");

/** The letters as markdown; `opensLine`: they begin a paragraph. */
function written(content: string, letters: readonly NewLetter[], isCell: boolean, escapes: boolean, opensLine: boolean): string {
  const kept = (from: number, to: number): string => content.slice(from, to);
  const signOf = (letter: NewLetter): string => (!letter.typed ? kept(letter.from, letter.to) : letter.text === "|" && isCell ? "\\|" : letter.text);
  const pieceOf = ({ node, from, to }: WrittenPiece, own: readonly NewLetter[]): string => {
    if (own.every(({ typed }) => !typed) && own.length === inlineNodeText(node).length) return kept(from, to);
    const words = own.map(signOf).join("");
    if (node.type === "code") return `\`${words}\``;
    if (content[from] === "[") return `[${words}${kept(from + kept(from, to).lastIndexOf("]("), to)}`;
    // An address written out is changed as it reads; other words in its place lead where it did.
    return isAddress(textOf(own)) || node.type !== "externalLink" ? words : `[${words}](${inBrackets(node.url)})`;
  };
  /** `depth`: in how many marks they stand here. */
  const marked = (inside: readonly NewLetter[], depth: number): string => {
    const groups = together(inside, ({ marks }) => marks?.[depth]);
    return groups.map(({ part: mark, letters: own }, number) => {
      if (!mark) {
        const pieces = together(own, ({ piece }) => piece);
        return pieces.map(({ part, letters: words }, index) => (part ? pieceOf(part, words)
          : plainWords(words, signOf, escapes, depth + number + index === 0 && opensLine, depth === 0 && number === groups.length - 1 && index === pieces.length - 1))).join("");
      }
      const words = marked(own, depth + 1);
      // Blanks at its ends stand outside: stars beside a blank are no mark elsewhere.
      const core = words.trim();
      const starts = words.indexOf(core);
      return core ? `${words.slice(0, starts)}${mark.stars}${core}${mark.stars}${words.slice(starts + core.length)}` : words;
    }).join("");
  };
  return marked(letters, 0);
}

/** What tells how each letter is drawn: an address written out is its own words. */
function looksOf(letters: readonly NewLetter[]): string[] {
  const target = ({ node }: WrittenPiece): string => (node.type === "externalLink" ? inBrackets(node.url)
    : node.type === "fileLink" ? `${node.path}:${node.line ?? ""}:${node.column ?? ""}` : node.type === "messageLink" ? node.messageId : "");
  return together(letters, ({ piece }) => piece).flatMap(({ part, letters: own }) => own.map((letter) => {
    const isOwn = !part || (part.node.type === "externalLink" && isAddress(textOf(own)));
    return isBlank(letter) && part?.node.type !== "code" ? " " : `${letter.text}${(letter.marks ?? []).map(({ stars }) => stars).join(" ")}${isOwn ? "" : `${part.node.type} ${target(part)}`}`;
  }));
}

/** The letters without what a deletion leaves: two blanks beside each other, one before a sign that closes, a line with nothing on it. */
function joined(before: readonly NewLetter[], middle: readonly NewLetter[], after: readonly NewLetter[], isCode: boolean): NewLetter[] {
  if (isCode) return [...before, ...middle, ...after];
  const isGone = middle.every(isBlank);
  const own = isGone ? [] : [...middle];
  const [left, right] = [[...before], [...after]];
  const ends = (letters: readonly NewLetter[]): boolean => letters.length === 0 || letters[0]!.text === "\n";
  if (isGone) {
    while (left.length && isBlank(left.at(-1)!) && left.at(-1)!.text !== "\n" && (ends(right) || isBlank(right[0]!) || /[.,;:!?)\]}»”]/.test(right[0]!.text))) left.pop();
    const isOpen = left.length === 0 || left.at(-1)!.text === "\n";
    while ((isOpen || /[([{«“„]/.test(left.at(-1)!.text)) && right.length && isBlank(right[0]!) && right[0]!.text !== "\n") right.shift();
    if (isOpen) {
      if (right[0]?.text === "\n") right.shift();
      else if (right.length === 0 && left.length) left.pop();
    }
    return [...left, ...right];
  }
  while (own.length && isBlank(own[0]!) && (left.length === 0 || isBlank(left.at(-1)!))) own.shift();
  while (own.length && isBlank(own.at(-1)!) && (right.length === 0 || isBlank(right[0]!))) own.pop();
  return [...left, ...own, ...right];
}

const keysOf = (words: readonly DocumentWord[]): string[] => words.map(({ key }) => key);
const sameKeys = (one: readonly string[], other: readonly string[]): boolean => one.length === other.length && one.every((key, index) => key === other[index]);

/** The content without a text and its lines: with one blank line fewer where it stood between two; as it is then; with a blank line in its place. */
function withoutText(content: string, { block, index, lines: own, depth }: WrittenText): string[] {
  const lines = linesOf(content);
  const isEmpty = (number: number): boolean => {
    const line = lines[number];
    return !line || !withoutQuotes(content.slice(line.from, line.to), depth).trim();
  };
  const startOf = (number: number): number => lines[number]?.from ?? content.length;
  const without = (from: number, to: number, between = ""): string => {
    const rest = content.slice(0, startOf(from)) + between + content.slice(startOf(to));
    return to < lines.length ? rest : rest.replace(/\r?\n$/, "");
  };
  // The number of a list's first item is where it starts to count.
  if (block.type === "ol" && index === 0 && block.items.length > 1) {
    const number = /\d+/.exec(content.slice(startOf(own.from)))![0];
    return [content.slice(0, startOf(own.from)) + content.slice(startOf(own.to)).replace(/\d+/, number)];
  }
  let { from, to } = own;
  if (isEmpty(to)) {
    if (from === 0) while (to < lines.length && isEmpty(to)) to += 1;
    while (from > 0 && isEmpty(from - 1)) from -= 1;
  }
  return [without(from, to), without(own.from, own.to), without(own.from, own.to, `${">".repeat(depth)}\n`)];
}

/** What came of her words: the content with them, or why there is none. */
export type WordsWritten = { content: string } | { problem: "moved" | "unwritable" };

/** The content with what she made of the words, in the place where they stand now. */
export function withWordsEdited(content: string, { passage, runs }: EditedWords): WordsWritten {
  const document = documentWords(content);
  const place = standsNow(document, passage);
  const text = place && wordsInPlace(content, place);
  if (!text) return { problem: "moved" };
  const [first, last] = [place.from - text.at, place.to - text.at];
  const selected = text.letters.slice(first, last);
  const made = lettersOfRuns(runs).map(({ text: sign, at, typed }): NewLetter => ({ ...selected[Math.min(at, selected.length - 1)]!, text: sign, ...(typed ? { typed } : {}) }));
  const isCode = text.block.type === "code";
  const letters = settled(joined(text.letters.slice(0, first), made, text.letters.slice(last), isCode));

  const isIn = (from: number, to: number) => ({ from: start, to: end }: DocumentWord): boolean => start >= from && end <= to;
  const textEnd = text.at + text.letters.length;
  const [before, after] = [keysOf(document.words.filter(isIn(0, text.at))), keysOf(document.words.filter(isIn(textEnd, Infinity)))];
  const cards = JSON.stringify(decisionCards(content));
  /** Everything else reads as it did, and the words as she left them. */
  const reads = (next: string): boolean => {
    const now = documentWords(next);
    if (JSON.stringify(decisionCards(next)) !== cards) return false;
    if (letters.length === 0 && text.block.type !== "table") {
      const rest = before.length && after.length ? [...before, ...after.slice(1)] : [...before.slice(0, -1), ...after.slice(1)];
      return sameKeys(keysOf(now.words), rest);
    }
    const end = text.at + letters.length;
    if (!sameKeys(keysOf(now.words.filter(isIn(0, text.at))), before) || !sameKeys(keysOf(now.words.filter(isIn(end, Infinity))), after)) return false;
    const there = letters.length ? writtenTextAt(next, text.at, end) : undefined;
    return letters.length === 0 || Boolean(there && there.at === text.at && there.block.type === text.block.type && sameKeys(looksOf(there.letters), looksOf(letters)));
  };

  if (letters.length === 0 && text.block.type !== "table") {
    const next = withoutText(content, text).find(reads);
    return next === undefined ? { problem: "unwritable" } : { content: next };
  }
  // Only the nodes that changed are written anew: from the first of them to the last.
  const spanOf = ({ marks, piece, from, to }: Letter): { from: number; to: number } => marks?.[0] ?? piece ?? { from, to };
  const standing = new Set(letters.filter(({ typed }) => !typed).map(({ from }) => from));
  const changed = text.letters.filter((letter, index) => (index >= first && index < last) || !standing.has(letter.from)).map(spanOf);
  const [from, to] = [Math.min(...changed.map((span) => span.from)), Math.max(...changed.map((span) => span.to))];
  const [starts, ends] = [spanOf(text.letters[0]!).from, spanOf(text.letters.at(-1)!).to];
  const isParagraph = text.block.type === "paragraph";
  // As she typed it; else with her marks as plain signs, and those of the whole text, which what she took out may have brought together.
  for (const [start, end, escapes] of isCode ? [[from, to, false] as const] : [[from, to, false], [from, to, true], [starts, ends, true]] as const) {
    const anew = letters.filter((letter) => spanOf(letter).from >= start && spanOf(letter).to <= end);
    const next = content.slice(0, start) + (isCode ? anew.map((letter) => (letter.typed ? letter.text : content.slice(letter.from, letter.to))).join("")
      : written(content, anew, text.block.type === "table", escapes, isParagraph && start === starts)) + content.slice(end);
    if (reads(next)) return { content: next };
  }
  return { problem: "unwritable" };
}

/** Whether there is anything to save: other words, or the same ones looking another way. */
export function isEdited(content: string, edit: EditedWords): boolean {
  const { passage: { quote, from, to }, runs } = edit;
  if (quote.length === to - from && wordsOfRuns(runs) !== quote) return true;
  const next = runs.some(({ typed }) => typed) || runs.length !== 1 ? withWordsEdited(content, edit) : { content };
  return !("content" in next && next.content === content);
}
