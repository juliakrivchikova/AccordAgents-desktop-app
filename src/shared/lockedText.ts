import type { CommonRun } from "./commonRuns";
import { locatePassage, passageOf, type DocumentText } from "./documentText";
import { documentWords, sameWords, tellingRuns, textOfWords, withWords, wordsWithin, type DocumentWord, type WordedDocument } from "./documentWords";
import type { MarkdownBlock } from "./markdownBlocks";
import type { ArtifactLock, ChangedPiece, LockedPieceAsked, Passage } from "./types";

/**
 * Text of an artifact the User locked: whole words, as they read and as they
 * are drawn (a link's address and bold are part of it). A version keeps it
 * when the same words stand in the same place; everything around them may
 * change. The server decides by this, the computer checks by it, and the
 * window draws it.
 */

/** Words `start`..`end` of a document. */
export interface Range { start: number; end: number }

/** Where a passage stands in the content it was taken from, in whole words.
 *  Counted by an older program, it is found again by its words. */
export function rangeOf(document: WordedDocument, passage: Passage): Range | undefined {
  const { from, to, quote, after } = passage;
  if (document.text.startsWith(quote, from) && (to - from <= quote.length || document.text.startsWith(after, to))) return wordsWithin(document.words, from, to);
  const held = locatePassage(document.text, passage);
  return held.found ? wordsWithin(document.words, held.from, held.to) : undefined;
}

export const placeOf = ({ text, words }: WordedDocument, { start, end }: Range): Passage | undefined => passageOf(text, words[start]!.from, words[end - 1]!.to);

/** Locks, with what is asked about their pieces, where their words stand as the text is read now: those set while
 *  a paper showed signs it reads as marks since (locatePassage) are some letters off. */
export function locksInPlace(document: DocumentText, locks: ArtifactLock[]): ArtifactLock[] {
  const { text } = document;
  const stands = ({ passage: { from, to, quote, before, after } }: Pick<ArtifactLock, "passage">): boolean =>
    text.startsWith(quote, from) && text.startsWith(after, to) && text.slice(0, from).endsWith(before);
  if (locks.every((lock) => stands(lock) && (lock.asks ?? []).every(stands))) return locks;
  const worded = withWords(document);
  const placed = <Held extends { passage: Passage }>(held: Held): Held => {
    const range = stands(held) ? undefined : rangeOf(worded, held.passage);
    const passage = range && placeOf(worded, range);
    return passage ? { ...held, passage } : held;
  };
  return locks.map((lock) => placed(lock.asks ? { ...lock, asks: lock.asks.map(placed) } : lock));
}

/** The place of a selection as a lock takes it: a word is locked whole. */
export function lockablePlace(content: string, from: number, to: number): Passage | undefined {
  const document = documentWords(content);
  const range = wordsWithin(document.words, from, to);
  return range && placeOf(document, range);
}

const startsWithWords = (words: readonly DocumentWord[], at: number, wanted: readonly DocumentWord[]): boolean =>
  at + wanted.length <= words.length && wanted.every(({ key }, index) => words[at + index]!.key === key);

/** Every place in `within` where these very words stand. */
function placesOf(words: readonly DocumentWord[], wanted: readonly DocumentWord[], within: Range = { start: 0, end: words.length }): number[] {
  const found: number[] = [];
  for (let at = within.start; at + wanted.length <= within.end; at += 1) if (startsWithWords(words, at, wanted)) found.push(at);
  return found;
}

interface Section { at: number; level: number; title: string }

const sectionsOf = ({ text, blocks }: WordedDocument): Section[] =>
  blocks.flatMap(({ block, at, end }) => (block.type === "heading" ? [{ at, level: block.level, title: text.slice(at, end) }] : []));

/** The heading a place stands under; a heading itself stands under the one above it. */
function titleOver(sections: readonly Section[], at: number): string | undefined {
  const own = sections.find((section) => section.at === at);
  return sections.filter((section) => section.at < at && (!own || section.level < own.level)).at(-1)?.title;
}

/** How many words around a place read the same as around another one. */
const NEIGHBOURS = 24;
function likeness(before: readonly DocumentWord[], one: Range, after: readonly DocumentWord[], other: Range): number {
  let same = 0;
  for (let step = 1; step <= NEIGHBOURS && before[one.start - step] && before[one.start - step]!.key === after[other.start - step]?.key; step += 1) same += 1;
  for (let step = 0; step < NEIGHBOURS && before[one.end + step] && before[one.end + step]!.key === after[other.end + step]?.key; step += 1) same += 1;
  return same;
}

/** Of the same words standing in several places, which of the new places is
 *  each old one: in order, so that their neighbours fit best. */
function pairOf(index: number, olds: readonly Range[], news: readonly number[], fit: (old: Range, next: number) => number): number | undefined {
  // best[i][j]: the best fit of the old places from i on with the new ones from j on. Being kept at all counts first.
  const best = Array.from({ length: olds.length + 1 }, () => new Array<number>(news.length + 1).fill(0));
  const kept = (i: number, j: number): number => 1_000 + fit(olds[i]!, news[j]!) + best[i + 1]![j + 1]!;
  for (let i = olds.length - 1; i >= 0; i -= 1) for (let j = news.length - 1; j >= 0; j -= 1) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, kept(i, j));
  let [i, j] = [0, 0];
  while (i < olds.length && j < news.length) {
    if (best[i]![j] === kept(i, j)) {
      if (i === index) return news[j];
      [i, j] = [i + 1, j + 1];
    } else if (best[i]![j] === best[i]![j + 1]) j += 1;
    else {
      if (i === index) return undefined;
      i += 1;
    }
  }
  return undefined;
}

/** Where a word of the old version stands in the new one, when it stayed. */
export const newPlaceOf = (same: readonly CommonRun[], word: number): number | undefined => {
  const run = same.find(({ before, length }) => word >= before && word < before + length);
  return run && run.after + word - run.before;
};

export const isApart = (one: Range, other: Range): boolean => one.end <= other.start || one.start >= other.end;

/**
 * Where the words of `range` stand in a new version, or undefined when the
 * version changed them, took them out or moved them to another section. The
 * words may stand elsewhere too; the locked ones are told by their
 * neighbours. `wording`: other words that may stand in their place.
 */
function newPlace(before: WordedDocument, range: Range, after: WordedDocument, wording?: readonly DocumentWord[]): Range | undefined {
  const wanted = wording ?? before.words.slice(range.start, range.end);
  const all = placesOf(after.words, wanted);
  if (all.length === 0) return undefined;
  const [oldSections, newSections] = [sectionsOf(before), sectionsOf(after)];
  const oldTitle = (at: number): string | undefined => titleOver(oldSections, before.words[at]!.from);
  const newTitle = (at: number): string | undefined => titleOver(newSections, after.words[at]!.from);
  const title = oldTitle(range.start);
  const under = all.filter((at) => newTitle(at) === title);
  // Its section is still there without it: the text was moved out of it.
  if (under.length === 0 && title !== undefined && newSections.some((section) => section.title === title)) return undefined;
  const others = placesOf(before.words, wanted).map((start) => ({ start, end: start + wanted.length }))
    .filter((place) => isApart(place, range) && (under.length === 0 || oldTitle(place.start) === title));
  const olds = [...others, range].sort((one, other) => one.start - other.start);
  const at = pairOf(olds.indexOf(range), olds, under.length ? under : all, (old, next) =>
    likeness(before.words, old, after.words, { start: next, end: next + wanted.length }));
  if (at === undefined) return undefined;
  if (under.length === 0 && !wording) {
    // Its heading was renamed or taken away: the text around it tells whether it stayed.
    const same = sameWords(before.words, after.words);
    const stayed = wanted.filter((_word, index) => newPlaceOf(same, range.start + index) === at + index).length;
    if (same.length > 0 && stayed * 2 < wanted.length) return undefined;
  }
  return { start: at, end: at + wanted.length };
}

/** Where the locked text stands in a new version, when the version keeps it. */
export function lockedTextIn(before: WordedDocument, passage: Passage, after: WordedDocument): Passage | undefined {
  const range = rangeOf(before, passage);
  const place = range && newPlace(before, range, after);
  return place && placeOf(after, place);
}

/** The words of a new wording of locked text, whatever block they stand in: "## Format" and "Format" are the same words. */
export function wordingWords(wording: string): readonly DocumentWord[] {
  const { words, text } = documentWords(wording, true);
  const range = wordsWithin(words, 0, text.length);
  return range ? words.slice(range.start, range.end) : [];
}

/** A document's locks as a new version keeps them, and the locked text it
 *  does not keep. `allowed`: what each may become instead, by its lock; one
 *  that became it holds the new text (`changed`). */
export function locksIn(
  before: string, locks: readonly ArtifactLock[], after: string, allowed: ReadonlyMap<string, string> = new Map()
): { kept: ArtifactLock[]; changed: string[]; touched: string[] } {
  if (locks.length === 0) return { kept: [], changed: [], touched: [] };
  const [old, next] = [documentWords(before), documentWords(after)];
  const plain = allowed.size > 0 ? [documentWords(before, true), documentWords(after, true)] as const : undefined;
  const kept: ArtifactLock[] = [];
  const [changed, touched]: [string[], string[]] = [[], []];
  for (const lock of locks) {
    const range = rangeOf(old, lock.passage);
    const same = range && newPlace(old, range, next);
    const to = allowed.get(lock.id);
    const wording = to === undefined ? [] : wordingWords(to);
    const reworded = range && plain && wording.length > 0 ? newPlace(plain[0], range, plain[1], wording) : undefined;
    // The new wording may hold the old one, and the old one the new.
    const place = reworded && (!same || (reworded.start <= same.start && reworded.end >= same.end)) ? reworded : same;
    const passage = place && placeOf(next, place);
    if (passage) kept.push({ ...lock, passage, ...(lock.asks ? { asks: place === reworded ? [] : asksMoved(old, lock.asks, next, place.start - range!.start) } : {}) });
    else touched.push(lockedTextOf(old, lock.passage));
    if (passage && place === reworded) changed.push(lock.id);
  }
  return { kept, changed, touched };
}

/** The pieces of a locked text that are asked about, `by` words further in a version that keeps that text. */
export const asksMoved = (before: WordedDocument, asks: readonly LockedPieceAsked[], after: WordedDocument, by: number): LockedPieceAsked[] =>
  asks.flatMap((ask) => {
    const range = rangeOf(before, ask.passage);
    const passage = range && placeOf(after, { start: range.start + by, end: range.end + by });
    return passage ? [{ ...ask, passage }] : [];
  });

/** The whole text of a lock (a passage keeps only the beginning of a long one). */
export function lockedTextOf(document: WordedDocument, passage: Passage): string {
  const range = rangeOf(document, passage);
  return range ? textOfWords(document, range.start, range.end) : passage.quote;
}

/** The block of code a passage is words of: what is written there is no block of its own. */
export function codeAround({ blocks }: WordedDocument, { from, to }: Passage): Extract<MarkdownBlock, { type: "code" }> | undefined {
  const block = blocks.find(({ at, end }) => at <= from && end >= to)?.block;
  return block?.type === "code" ? block : undefined;
}

/** Whether what these locks hold in `now` still holds `passage` of `agreed`, word for word. */
export function lockedTextKept(agreed: WordedDocument, passage: Passage, now: WordedDocument, locks: readonly Passage[]): boolean {
  const range = rangeOf(agreed, passage);
  if (!range) return true;
  const wanted = agreed.words.slice(range.start, range.end);
  return locks.some((lock) => {
    const held = rangeOf(now, lock);
    return Boolean(held && placesOf(now.words, wanted, held).length);
  });
}

/** Whether what these locks hold in `now` holds this wording, word for word. */
export function wordingKept(wording: string, now: string, locks: readonly Passage[]): boolean {
  const [document, wanted] = [documentWords(now, true), wordingWords(wording)];
  return wanted.length > 0 && locks.some((lock) => {
    const held = rangeOf(document, lock);
    return Boolean(held && placesOf(document.words, wanted, held).length);
  });
}

/** A new wording against the locked text as it reads now: its words with the changes in them. */
export function wordingChange(content: string, passage: Passage, wording: string): ChangedPiece[] {
  const [before, after] = [documentWords(content, true), documentWords(wording, true)];
  const range = rangeOf(before, passage);
  const whole = wordsWithin(after.words, 0, after.text.length);
  return range && whole ? changedPieces(before, range, after, whole) : [];
}

/** What stands between the nearest words around a text that stayed in a new version; of blanks, those alone that `isTelling` takes. */
function betweenStayed(before: WordedDocument, range: Range, after: WordedDocument, same: readonly CommonRun[], isTelling = (_word: DocumentWord): boolean => true): Range {
  const stayed = (index: number): boolean => newPlaceOf(same, index) !== undefined && isTelling(before.words[index]!);
  let start = range.start - 1;
  while (start >= 0 && !stayed(start)) start -= 1;
  let end = range.end;
  while (end < before.words.length && !stayed(end)) end += 1;
  return { start: start < 0 ? 0 : newPlaceOf(same, start)! + 1, end: end >= before.words.length ? after.words.length : newPlaceOf(same, end)! };
}

/** What stayed around a locked text and in it, in a version the User changed it in. A word that the text around it accounts
 *  for as well is not one of its own: with "Pay 5 euro." taken out before "Pay 6 euro.", nothing of it is left. */
export function stayedWords(before: WordedDocument, { start, end }: Range, after: WordedDocument): CommonRun[] {
  const all = sameWords(before.words, after.words);
  const around = sameWords([...before.words.slice(0, start), ...before.words.slice(end)], after.words);
  const countOf = (runs: readonly CommonRun[]): number => runs.reduce((sum, run) => sum + after.words.slice(run.after, run.after + run.length).filter(({ blank }) => !blank).length, 0);
  if (countOf(around) < countOf(all)) return all;
  return around.flatMap((run) => {
    const over = Math.min(run.length, Math.max(0, start - run.before));
    return [{ ...run, length: over }, { before: run.before + over + end - start, after: run.after + over, length: run.length - over }].filter(({ length }) => length > 0);
  });
}

/** Where the User moved a locked text in a version of hers: the same words, where others of the old version did not stand. */
export function movedPlace(before: WordedDocument, range: Range, after: WordedDocument, same: readonly CommonRun[]): Range | undefined {
  const wanted = before.words.slice(range.start, range.end);
  const stoodElsewhere = (at: number): boolean => same.some((run) => at >= run.after && at < run.after + run.length && isApart({ start: run.before + at - run.after, end: run.before + at - run.after + 1 }, range));
  const start = placesOf(after.words, wanted).find((at) => {
    const read = wanted.flatMap(({ blank }, index) => (blank ? [] : [at + index]));
    return read.filter(stoodElsewhere).length * 2 < read.length;
  });
  return start === undefined ? undefined : { start, end: start + wanted.length };
}

/** Where a locked text stands once the User changed it herself: what came in its place is all of it; a paragraph put
 *  beside it is not, nor open text beside it that she changed too, while its own first or last word tells where it
 *  ends. None when nothing is left of it. */
export function rewordedPlace(before: WordedDocument, range: Range, after: WordedDocument, same: readonly CommonRun[]): Range | undefined {
  // A space between new words is not the one that stood there.
  const isTelling = ({ blank, key }: DocumentWord): boolean => !blank || key === "\n";
  let { start, end } = betweenStayed(before, range, after, same, isTelling);
  /** Whether the open word next to it on this side is another one now. */
  const isChangedBeside = (from: number, step: 1 | -1): boolean => {
    let index = from;
    while (before.words[index] && !isTelling(before.words[index]!)) index += step;
    return before.words[index] !== undefined && newPlaceOf(same, index) === undefined;
  };
  const [head, tail] = [newPlaceOf(same, range.start), newPlaceOf(same, range.end - 1)];
  if (head !== undefined && isChangedBeside(range.start - 1, -1)) start = head;
  if (tail !== undefined && isChangedBeside(range.end, 1)) end = tail + 1;
  const edges = (words: readonly DocumentWord[], from: number, to: number): number => words.slice(from, to).filter(({ key }) => key === "\n").length;
  const stayed = Array.from({ length: range.end - range.start }, (_, index) => range.start + index).filter((word) => !before.words[word]!.blank && newPlaceOf(same, word) !== undefined);
  if (stayed.length > 0) {
    const [first, last] = [stayed[0]!, stayed.at(-1)!];
    const [over, under] = [edges(before.words, range.start, first), edges(before.words, last, range.end)];
    while (edges(after.words, start, newPlaceOf(same, first)!) > over) start += 1;
    while (edges(after.words, newPlaceOf(same, last)!, end) > under) end -= 1;
  }
  return start < end ? wordsWithin(after.words, after.words[start]!.from, after.words[end - 1]!.to) : undefined;
}

/** What a version made of the locked text: its words with the changes in them. */
export function lockedTextChange(before: WordedDocument, passage: Passage, after: WordedDocument): ChangedPiece[] {
  const range = rangeOf(before, passage);
  if (!range) return [];
  const { start: from, end: to } = betweenStayed(before, range, after, sameWords(before.words, after.words));
  const next = from < to ? wordsWithin(after.words, after.words[from]!.from, after.words[to - 1]!.to) : undefined;
  return changedPieces(before, range, after, next ?? { start: from, end: from });
}

export function changedPieces(before: WordedDocument, old: Range, after: WordedDocument, next: Range): ChangedPiece[] {
  const pieces: ChangedPiece[] = [];
  const add = (kind: ChangedPiece["kind"], text: string): void => { if (text) pieces.push(kind ? { kind, text } : { text }); };
  let [i, j] = [old.start, next.start];
  const [was, now] = [before.words.slice(old.start, old.end), after.words.slice(next.start, next.end)];
  for (const run of tellingRuns(sameWords(was, now), was, now)) {
    add("removed", textOfWords(before, i, old.start + run.before));
    add("added", textOfWords(after, j, next.start + run.after));
    add(undefined, textOfWords(after, next.start + run.after, next.start + run.after + run.length));
    [i, j] = [old.start + run.before + run.length, next.start + run.after + run.length];
  }
  add("removed", textOfWords(before, i, old.end));
  add("added", textOfWords(after, j, next.end));
  return pieces;
}
