import { passageOf } from "./documentText";
import { documentWords, wordsWithin, type DocumentWord, type WordedDocument } from "./documentWords";
import { asksMoved, isApart, locksIn, movedPlace, newPlaceOf, placeOf, rangeOf, rewordedPlace, stayedWords, type Range } from "./lockedText";
import type { ArtifactLock, Passage } from "./types";

/**
 * What the User does to a paper's locks by selecting text: locking it,
 * unlocking a part of a lock, and how much of the paper she approved so far.
 * In whole words, as every lock (lockedText.ts). The server decides by this,
 * the computer checks by it, and the windows show it.
 */

interface Placed { lock: ArtifactLock; range: Range }

const placedIn = (document: WordedDocument, locks: readonly ArtifactLock[]): Placed[] =>
  locks.flatMap((lock) => {
    const range = rangeOf(document, lock.passage);
    return range ? [{ lock, range }] : [];
  });

/** A word with something to read in it: the sign that ends a sentence is none. */
const isRead = (word: DocumentWord, { text }: WordedDocument): boolean => !word.blank && /[^\p{P}\s]/u.test(text.slice(word.from, word.to));

const fromOf = ({ words }: WordedDocument, { start }: Range): number => words[start]!.from;
const toOf = ({ words }: WordedDocument, { end }: Range): number => words[end - 1]!.to;

/** The ends of a lock beside which so much text was unlocked out of it. */
function openEnds(before = 0, after = 0): Pick<ArtifactLock, "opened"> {
  return before > 0 || after > 0 ? { opened: { ...(before > 0 ? { before } : {}), ...(after > 0 ? { after } : {}) } } : {};
}

/** What was asked about pieces of these locks, and made of it, as the lock that takes their place keeps it. */
function withPiecesOf(locks: readonly ArtifactLock[], isIn: (piece: Passage) => boolean = () => true): Pick<ArtifactLock, "asks" | "made"> {
  const asks = locks.flatMap((lock) => lock.asks ?? []).filter(({ passage }) => isIn(passage));
  // Once, though both parts of a lock kept it.
  const made = [...new Map(locks.flatMap((lock) => lock.made ?? []).map((one) => [one.id, one])).values()];
  return { ...(asks.length ? { asks } : {}), ...(made.length ? { made } : {}) };
}

/** The locks once `added` is there too. What it overlaps becomes one lock with
 *  it, and so does text it was unlocked from (ArtifactLock.opened) when it
 *  stands right beside it. Any other text that was approved on its own stays
 *  a lock of its own. `waits`: a question about a lock's words still holds,
 *  so nothing beside it is added to it. */
export function withLock(content: string, locks: readonly ArtifactLock[], added: ArtifactLock, waits: (lock: ArtifactLock) => boolean = () => false): ArtifactLock[] {
  const document = documentWords(content);
  const own = rangeOf(document, added.passage);
  if (!own) return [...locks];
  const placed = placedIn(document, locks);
  const isBlank = (start: number, end: number): boolean => start <= end && document.words.slice(start, end).every(({ blank }) => blank);
  const joined = placed.filter(({ lock, range }) => !isApart(range, own) ||
    (!waits(lock) && Boolean(lock.opened?.after && isBlank(range.end, own.start) || lock.opened?.before && isBlank(own.end, range.start))));
  const [from, to] = [fromOf(document, own), toOf(document, own)];
  // The text unlocked out of other locks that it stands in: what of it is still open beside it.
  const open = placed.flatMap(({ lock: { opened }, range }) => [
    ...(opened?.after ? [[toOf(document, range), toOf(document, range) + opened.after] as const] : []),
    ...(opened?.before ? [[fromOf(document, range) - opened.before, fromOf(document, range)] as const] : [])
  ]).filter(([start, end]) => start < to && end > from);
  const parts: Placed[] = [...joined, { lock: { ...added, ...openEnds(Math.max(0, ...open.map(([start]) => from - start)), Math.max(0, ...open.map(([, end]) => end - to))) }, range: own }];
  const first = parts.reduce((one, other) => (other.range.start < one.range.start ? other : one));
  const last = parts.reduce((one, other) => (other.range.end > one.range.end ? other : one));
  const passage = placeOf(document, { start: first.range.start, end: last.range.end });
  if (!passage) return [...locks];
  return [
    ...locks.filter((lock) => !joined.some((part) => part.lock === lock)),
    { ...added, passage, ...withPiecesOf(joined.map(({ lock }) => lock)), ...openEnds(first.lock.opened?.before, last.lock.opened?.after) }
  ];
}

/** The locks once `from`..`to` is unlocked: of each lock it meets, what stands
 *  before and after stays locked, as locks of their own, each with what is
 *  asked about a piece of it (a question about unlocked words, or about the
 *  words of the whole, is gone with them). A sign left alone is not. */
export function withoutLockOn(content: string, locks: readonly ArtifactLock[], from: number, to: number, newId: () => string): ArtifactLock[] {
  const document = documentWords(content);
  const open = wordsWithin(document.words, from, to);
  if (!open) return [...locks];
  return locks.flatMap((lock) => {
    const range = rangeOf(document, lock.passage);
    if (!range || isApart(range, open)) return [lock];
    const piece = (start: number, end: number): Passage | undefined => {
      const words = document.words.slice(start, end);
      const rest = words.some((word) => isRead(word, document)) ? wordsWithin(document.words, words[0]!.from, words.at(-1)!.to) : undefined;
      return rest && placeOf(document, rest);
    };
    const [before, after] = [piece(range.start, Math.max(range.start, open.start)), piece(Math.min(range.end, open.end), range.end)];
    // All that is open there now, with what was unlocked out of the same lock earlier.
    const opensAt = before?.to ?? fromOf(document, range) - (lock.opened?.before ?? 0);
    const opensTo = after?.from ?? toOf(document, range) + (lock.opened?.after ?? 0);
    const left = (passage: Passage, opened: Pick<ArtifactLock, "opened">): ArtifactLock =>
      ({ id: newId(), setAt: lock.setAt, passage, ...withPiecesOf([lock], ({ from: start, to: end }) => start >= passage.from && end <= passage.to), ...opened });
    return [
      ...(before ? [left(before, openEnds(lock.opened?.before, opensTo - before.to))] : []),
      ...(after ? [left(after, openEnds(after.from - opensAt, lock.opened?.after))] : [])
    ];
  });
}

/** A document's locks in a version in which the User changed text under them herself. Each stays, on what stands there
 *  now, or on its words where she moved them; one that nothing is left of goes, and those whose words she put into one
 *  another are one. A request about words she changed goes with them. */
export function locksReworded(before: string, locks: readonly ArtifactLock[], after: string): ArtifactLock[] {
  const { kept } = locksIn(before, locks, after);
  const [old, next] = [documentWords(before), documentWords(after)];
  const placed = locks.flatMap((lock): ArtifactLock[] => {
    const held = kept.find(({ id }) => id === lock.id);
    if (held) return [held];
    const range = rangeOf(old, lock.passage);
    if (!range) return [];
    const same = stayedWords(old, range, next);
    const moved = movedPlace(old, range, next, same);
    const there = moved && placeOf(next, moved);
    if (there) return [{ ...lock, passage: there, ...(lock.asks ? { asks: asksMoved(old, lock.asks, next, moved.start - range.start) } : {}) }];
    const place = rewordedPlace(old, range, next, same);
    const passage = place && placeOf(next, place);
    if (!passage) return [];
    const { asked: _asked, asks = [], allowed: _allowed, ...rest } = lock;
    const left = asks.flatMap((ask) => {
      const words = rangeOf(old, ask.passage);
      const at = words && newPlaceOf(same, words.start);
      if (at === undefined || at < place.start) return [];
      const end = at + words!.end - words!.start;
      const stays = end <= place.end && old.words.slice(words!.start, words!.end).every((_word, index) => newPlaceOf(same, words!.start + index) === at + index);
      const moved = stays ? placeOf(next, { start: at, end }) : undefined;
      return moved ? [{ ...ask, passage: moved }] : [];
    });
    return [{ ...rest, passage, ...(left.length ? { asks: left } : {}) }];
  });
  return placed.reduce<ArtifactLock[]>((all, lock) => {
    const met = all.find(({ passage }) => passage.from < lock.passage.to && passage.to > lock.passage.from);
    if (!met) return [...all, lock];
    const { asks: _asks, made: _made, ...one } = met;
    const passage = passageOf(next.text, Math.min(met.passage.from, lock.passage.from), Math.max(met.passage.to, lock.passage.to))!;
    return all.map((other) => (other === met ? { ...one, passage, ...withPiecesOf([met, lock]) } : other));
  }, []);
}

/** What of a selection is locked and what is not: what its buttons can do with it. */
export function lockedWithin(content: string, locks: readonly ArtifactLock[], from: number, to: number): { locked: boolean; unlocked: boolean } {
  const document = documentWords(content);
  const range = wordsWithin(document.words, from, to);
  if (!range) return { locked: false, unlocked: false };
  const held = placedIn(document, locks);
  const isLocked = (index: number): boolean => held.some((one) => index >= one.range.start && index < one.range.end);
  // A picture is locked whatever its caption, one of signs alone too.
  const read = document.words.slice(range.start, range.end).flatMap((word, index) => ((word.picture && !word.blank) || isRead(word, document) ? [range.start + index] : []));
  return { locked: read.some(isLocked), unlocked: read.some((index) => !isLocked(index)) };
}

/** How much of a paper's text the User approved, in percent: its letters in
 *  locks of all its letters; and in how many `places` between them it is not.
 *  Pictures and questions to her are no text. Undefined while nothing is; 100
 *  only when everything is. What is shown of it is paperProgress. */
export function approvedText(content: string, locks: readonly ArtifactLock[] | undefined): { percent: number; places: number } | undefined {
  if (!locks?.length) return undefined;
  const document = documentWords(content);
  const held = placedIn(document, locks);
  let [all, approved, places] = [0, 0, 0];
  let isOpen = false;
  document.words.forEach((word, index) => {
    if (word.picture || !isRead(word, document)) return;
    const length = word.to - word.from;
    const isLocked = held.some(({ range }) => index >= range.start && index < range.end);
    all += length;
    if (isLocked) approved += length;
    else if (!isOpen) places += 1;
    isOpen = !isLocked;
  });
  if (approved === 0) return undefined;
  return { percent: approved === all ? 100 : Math.min(99, Math.max(1, Math.round((approved / all) * 100))), places };
}
