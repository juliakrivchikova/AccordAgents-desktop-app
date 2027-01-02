import { closesFence, openingFence, type CodeFence } from "./codeFence";

/**
 * Parts of a paper's text, as it is written: what stands under a heading, or
 * around some words. A member changes a part it read with edits, so a part is
 * never reworded, and it always holds whole lines.
 */

export interface PaperHeading {
  title: string;
  level: number;
  /** Counted from 1. */
  line: number;
  /** The characters of its section, those of the headings under it too. */
  characters: number;
}

/** A piece of the text, `from` up to `to`. */
export interface PaperPart { from: number; to: number }

interface PlacedHeading extends PaperHeading, PaperPart { /** "Plan > Steps": the headings it stands under, and itself. */ path: string }

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/** A title, or words that are looked for, as people read them: no marks, one blank, no case. */
const read = (text: string): string => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]+/g, "").replace(/\s+/g, " ").trim().toLowerCase();

function placedHeadings(content: string): PlacedHeading[] {
  const found: { title: string; level: number; line: number; from: number }[] = [];
  let at = 0;
  let fence: CodeFence | undefined;
  content.split("\n").forEach((text, index) => {
    const open = fence;
    fence = open ? (closesFence(text, open) ? undefined : open) : openingFence(text, { tildes: true, outsideLists: true });
    if (!open && !fence) {
      const [, marks, title] = HEADING.exec(text) ?? [];
      if (marks && title) found.push({ title, level: marks.length, line: index + 1, from: at });
    }
    at += text.length + 1;
  });
  const above: { title: string; level: number }[] = [];
  return found.map((heading, index) => {
    const to = found.slice(index + 1).find(({ level }) => level <= heading.level)?.from ?? content.length;
    while (above.length && above.at(-1)!.level >= heading.level) above.pop();
    above.push(heading);
    return { ...heading, to, characters: to - heading.from, path: above.map(({ title }) => title).join(" > ") };
  });
}

/** The table of contents. */
export const paperHeadings = (content: string): PaperHeading[] =>
  placedHeadings(content).map(({ title, level, line, characters }) => ({ title, level, line, characters }));

const NAMED = 20;
const listed = (headings: readonly PlacedHeading[]): string =>
  headings.slice(0, NAMED).map(({ path, line }) => `- ${path} (line ${line})`).join("\n") + (headings.length > NAMED ? `\n- and ${headings.length - NAMED} more` : "");

/** The section under a heading, named as it reads, alone or with the headings above it ("Plan > Steps"); or why it cannot be told. */
export function paperSection(content: string, heading: string): PaperPart | { problem: string } {
  const headings = placedHeadings(content);
  const wanted = read(heading.replace(/^#+\s+/, "")).replace(/\s*>\s*/g, " > ");
  if (!wanted) return { problem: "Name the heading of the section." };
  const isNamed = ({ title, path }: PlacedHeading): boolean => read(title) === wanted || read(path) === wanted || read(path).endsWith(` > ${wanted}`);
  const exact = headings.filter(isNamed);
  const found = exact.length ? exact : headings.filter(({ title }) => read(title).includes(wanted));
  if (found.length === 1) return { from: found[0]!.from, to: found[0]!.to };
  if (found.length > 1) return { problem: `Several headings read like that. Name one with the headings it stands under:\n${listed(found)}` };
  return { problem: headings.length ? `No heading reads "${heading}". The headings of the text:\n${listed(headings)}` : "The text has no headings." };
}

/** At most so many places are given, and so much of the lines beside each. */
export const PLACES_MAX = 5;
const BESIDE_MAX = 600;

/** The lines that hold some words, each place with the paragraph before it and after it; Markdown marks and line breaks between the words do not matter. `count`: in how many places they stand. */
export function paperPlaces(content: string, words: string): { places: PaperPart[]; count: number } | { problem: string } {
  const asked = read(words).split(" ").filter(Boolean);
  if (asked.length === 0) return { problem: "Name the words to look for." };
  // The marks are left out of the words, and may stand anywhere in the text: in user_id too.
  const pattern = new RegExp(asked.map((word) => [...word].map((sign) => sign.replace(/[.+?^${}()|[\]\\]/, "\\$&")).join("[*_`~]*")).join("[\\s*_`~]+"), "giu");
  const found = [...content.matchAll(pattern)].map(({ index, 0: text }) => ({ from: index, to: index + text.length }));
  if (found.length === 0) return { problem: `"${words}" is not in the text.` };
  const places: PaperPart[] = [];
  for (const one of found.slice(0, PLACES_MAX)) {
    const from = content.lastIndexOf("\n", one.from - 1) + 1;
    const end = content.indexOf("\n", one.to);
    const whole = { from: besideBefore(content, from), to: besideAfter(content, end < 0 ? content.length : end) };
    const last = places.at(-1);
    if (last && whole.from <= last.to) last.to = Math.max(last.to, whole.to);
    else places.push(whole);
  }
  return { places, count: found.length };
}

/** Where the lines beside a place begin: the nearest paragraph, unless it is long. */
function besideBefore(content: string, from: number): number {
  const before = content.slice(0, from).trimEnd();
  const gap = before.lastIndexOf("\n\n");
  const at = gap < 0 ? 0 : gap + 2;
  return before && from - at <= BESIDE_MAX ? at : from;
}

function besideAfter(content: string, to: number): number {
  const next = /\S/.exec(content.slice(to));
  if (!next) return content.length;
  const end = content.indexOf("\n\n", to + next.index);
  const at = end < 0 ? content.length : end;
  return at - to <= BESIDE_MAX ? at : to;
}

/** The headings a place stands under, as paperSection takes them. */
export const paperPathAt = (content: string, at: number): string | undefined => placedHeadings(content).filter(({ from, to }) => from <= at && at < to).at(-1)?.path;

export const lineAt = (content: string, at: number): number => content.slice(0, at).split("\n").length;
