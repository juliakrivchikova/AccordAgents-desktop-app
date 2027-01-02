import { APP_ARTIFACT_REVISE_TOOL } from "./appMcpToolContracts/toolNames";
import { decisionCards, decisionCardsProblem } from "./decisionCards";
import { documentWords, type WordedDocument } from "./documentWords";
import { asksMoved, changedPieces, codeAround, isApart, lockedTextIn, placeOf, rangeOf, wordingChange, type Range } from "./lockedText";
import { pieceIn, placesOf, quoted } from "./paperEdits";
import type { ArtifactLock, ChangedPiece, LockedPieceAsked, LockedPieceMade, PaperEdit, Passage } from "./types";

/**
 * A change of one piece of locked text, as a member asks for it: an old piece
 * of the paper's text as it is written, and what comes in its place. Locked
 * text is words of the document as it reads (lockedText.ts), so what a piece
 * is and what its change does is told by reading the document both ways: a
 * change belongs to a locked text when everything outside that text reads the
 * same after it. The server makes an allowed change by this, and her computer
 * follows it from the text it agreed to last.
 */
type Piece = Pick<LockedPieceAsked, "from" | "to">;

const replaced = (content: string, at: number, { from, to }: Piece): string => content.slice(0, at) + to + content.slice(at + from.length);

/** The same text in other words: marks of Markdown, numbers of a list and line breaks stay, so the blocks around it do too. */
const inOtherWords = (text: string): string => text.replace(/[\p{L}\p{N}]/gu, (sign) => (/\p{N}/u.test(sign) ? (sign === "1" ? "2" : "1") : sign === "x" ? "y" : "x"));

/** The words of the document that a piece written at `at` holds, without the blanks at its ends, as a passage keeps them; none when it has only marks. */
function wordsOfPiece(content: string, { words }: WordedDocument, at: number, from: string): Range | undefined {
  const other = documentWords(replaced(content, at, { from, to: inOtherWords(from) })).words;
  let start = 0;
  while (start < words.length && words[start]!.key === other[start]?.key) start += 1;
  let after = 0;
  while (after < words.length - start && words[words.length - 1 - after]!.key === other[other.length - 1 - after]?.key) after += 1;
  let end = words.length - after;
  while (start < end && words[start]!.blank) start += 1;
  while (start < end && words[end - 1]!.blank) end -= 1;
  return start < end ? { start, end } : undefined;
}

/** The locked text, and the requests about it, that stand in a piece of the text, `from` up to `to` of it. */
export function locksInPart(content: string, locks: readonly ArtifactLock[], { from, to }: { from: number; to: number }): ArtifactLock[] {
  const document = documentWords(content);
  const words = wordsOfPiece(content, document, from, content.slice(from, to));
  const isIn = (passage: Passage): boolean => {
    const range = words && rangeOf(document, passage);
    return Boolean(range && words && !isApart(range, words));
  };
  return locks.filter(({ passage }) => isIn(passage)).map(({ asks, ...lock }) => {
    const own = asks?.filter(({ passage }) => isIn(passage));
    return { ...lock, ...(own?.length ? { asks: own } : {}) };
  });
}

/** The questions to the User in a text: no words of it, so no comparison of words tells that one is gone. */
const questionsIn = (content: string): string => JSON.stringify(decisionCards(content));

const isWithin = (inner: Range, outer: Range): boolean => inner.start >= outer.start && inner.end <= outer.end;

/** The text with a piece of a locked text changed, and where that locked text stands then. */
interface Changed { content: string; document: WordedDocument; locked: Range }

/** None when something outside the locked text would read differently, or a question would go or change. */
function changedAt(content: string, { words }: WordedDocument, locked: Range, at: number, piece: Piece): Changed | undefined {
  const next = replaced(content, at, piece);
  const document = documentWords(next);
  const grown = document.words.length - words.length;
  const isSame = words.every(({ key }, index) => (index >= locked.start && index < locked.end) || document.words[index < locked.start ? index : index + grown]?.key === key);
  return isSame && locked.end + grown >= locked.start && questionsIn(content) === questionsIn(next) ? { content: next, document, locked: { start: locked.start, end: locked.end + grown } } : undefined;
}

/** Where a request's piece is written now; none once it is written differently there. */
const standsAt = (content: string, document: WordedDocument, { from, passage }: Pick<LockedPieceAsked, "from" | "passage">): number | undefined => {
  const range = rangeOf(document, passage);
  return range && placesOf(content, from).find((at) => {
    const words = wordsOfPiece(content, document, at, from);
    return words?.start === range.start && words.end === range.end;
  });
};

/** The text with a piece changed the way a request asks; none when the piece is not written there that way now. */
export function withPieceChanged(content: string, document: WordedDocument, ask: Piece & Pick<LockedPieceAsked, "passage">): string | undefined {
  const at = standsAt(content, document, ask);
  return at === undefined ? undefined : replaced(content, at, ask);
}

/** What a new request is about: the lock, where the piece stands, and the requests of that lock that stay beside it. */
export interface PieceOfLock { lock: ArtifactLock; passage: Passage; others: LockedPieceAsked[] }

/** The locked text a member asks to change a piece of, or why it cannot be asked. */
export function pieceOfLock(content: string, locks: readonly ArtifactLock[], { oldText: from, newText: to }: PaperEdit): PieceOfLock | { problem: string } {
  const found = from ? pieceIn(content, from) : { problem: "oldText is empty. To add text, take the words it goes next to and repeat them in newText." };
  if ("problem" in found) return found;
  const document = documentWords(content);
  const words = wordsOfPiece(content, document, found.at, from);
  // In a block of code its lines are words of an example, unless the piece takes the block's own fences with it.
  const isInCode = words !== undefined && codeAround(document, placeOf(document, words)!) !== undefined;
  const next = replaced(content, found.at, { from, to });
  const asks = isInCode ? questionsIn(next) !== questionsIn(content) || decisionCardsProblem(next) !== decisionCardsProblem(content) : decisionCardsProblem(to) !== undefined || decisionCards(to).length > 0;
  if (asks) return { problem: "A question to User cannot stand in locked text: leave it out of newText." };
  if (questionsIn(replaced(content, found.at, { from, to: inOtherWords(from) })) !== questionsIn(content)) return { problem: "A question to User is no part of locked text: leave it out of oldText and ask for the words alone." };
  if (!words) return { problem: `${quoted(from)} has no words, only marks: take the words next to it too.` };
  const ranges = locks.flatMap((lock) => {
    const range = rangeOf(document, lock.passage);
    return range ? [{ lock, range }] : [];
  });
  const over = ranges.find(({ range }) => isWithin(words, range));
  if (!over) {
    return ranges.some(({ range }) => !isApart(words, range))
      ? { problem: `${quoted(from)} is locked only in part. Ask for the locked part alone; what stands outside it you change yourself with ${APP_ARTIFACT_REVISE_TOOL}.` }
      : { problem: `${quoted(from)} is not locked: change it yourself with ${APP_ARTIFACT_REVISE_TOOL}.` };
  }
  const changed = changedAt(content, document, over.range, found.at, { from, to });
  const isLeft = document.words.slice(over.range.start, over.range.end).some((word, index) =>
    !isWithin({ start: over.range.start + index, end: over.range.start + index + 1 }, words) && /[\p{L}\p{N}]/u.test(document.text.slice(word.from, word.to)));
  if ((!isLeft && !(isInCode ? to : documentWords(to).text).trim()) || (changed && !placeOfWords(changed))) return { problem: "Nothing would be left of the locked text. Ask User to unlock it instead, then take it out yourself." };
  if (!changed) return { problem: "With newText in its place, text outside the locked text would change too: take a larger piece of the locked text, or keep its Markdown marks as they are." };
  const isSame = changed.document.words.length === document.words.length && changed.document.words.every(({ key }, index) => key === document.words[index]!.key);
  if (isSame) return { problem: "newText reads the same as oldText: there is nothing to ask for." };
  const ends = found.at + from.length;
  const others = (over.lock.asks ?? []).filter((ask) => {
    const [at, held] = [standsAt(content, document, ask), rangeOf(document, ask.passage)];
    return at !== undefined && held !== undefined && isApart(held, words) && (at >= ends || at + ask.from.length <= found.at);
  });
  return { lock: over.lock, passage: placeOf(document, words)!, others };
}

const placeOfWords = ({ document, locked }: Changed): Passage | undefined => (locked.end > locked.start ? placeOf(document, locked) : undefined);

/** The text and its locks with a change the User allowed in its place; none when its piece is not written there that way any more. */
export function withPieceMade(
  content: string, locks: readonly ArtifactLock[], askedId: string, allowed: Omit<LockedPieceMade, keyof Piece | "id" | "start">
): { content: string; locks: ArtifactLock[] } | undefined {
  const lock = locks.find(({ asks }) => asks?.some(({ id }) => id === askedId));
  const ask = lock?.asks!.find(({ id }) => id === askedId);
  const document = documentWords(content);
  const [locked, at] = [lock && rangeOf(document, lock.passage), ask && standsAt(content, document, ask)];
  const changed = locked && at !== undefined ? changedAt(content, document, locked, at, ask!) : undefined;
  const passage = changed && placeOfWords(changed);
  const words = ask && rangeOf(document, ask.passage);
  if (!passage || !words) return undefined;
  const grown = changed.document.words.length - document.words.length;
  // What stands after the change stands so many words further.
  const moved = (held: Passage): Passage | undefined => {
    const range = rangeOf(document, held);
    const by = range && range.start >= words.end ? grown : 0;
    return range && placeOf(changed.document, { start: range.start + by, end: range.end + by });
  };
  const made: LockedPieceMade = { id: ask.id, from: ask.from, to: ask.to, start: words.start - locked!.start, ...allowed };
  return {
    content: changed.content,
    locks: locks.map((one) => {
      if (one !== lock) {
        const by = (rangeOf(document, one.passage)?.start ?? 0) >= locked!.end ? grown : 0;
        return { ...one, passage: moved(one.passage) ?? one.passage, ...(one.asks ? { asks: asksMoved(document, one.asks, changed.document, by) } : {}) };
      }
      const asks = one.asks!.flatMap((other) => {
        const place = other === ask ? undefined : moved(other.passage);
        return place ? [{ ...other, passage: place }] : [];
      });
      return { ...withoutAsks(one), passage, ...(asks.length ? { asks } : {}), made: [...(one.made ?? []), made].slice(-PIECES_MADE_MAX) };
    })
  };
}

/** What a lock keeps of them: her computer may have been off while she allowed changes from her phone. */
const PIECES_MADE_MAX = 30;

export const withoutAsks = ({ asks: _asks, ...lock }: ArtifactLock): ArtifactLock => lock;

/** The locks without one request about a piece. */
export const withoutRequest = (locks: readonly ArtifactLock[], askedId: string): ArtifactLock[] => locks.map((lock) => {
  const { asked, ...rest } = lock;
  if (asked?.id === askedId) return rest;
  const asks = lock.asks?.filter(({ id }) => id !== askedId);
  return asks?.length === lock.asks?.length ? lock : { ...withoutAsks(lock), ...(asks?.length ? { asks } : {}) };
});

interface LockedIn { content: string; passage: Passage }
type Made = Piece & Pick<LockedPieceMade, "start" | "version" | "base">;

/** The text a change was made in, as `written` names it. */
export const madeIn = ({ base, version }: Pick<LockedPieceMade, "base" | "version">): string => base ?? `v${version - 1}`;

/** A locked text with one made change of a piece of it; none when the piece is not written there that way. */
function withMade({ content, passage }: LockedIn, piece: Made): LockedIn | undefined {
  const document = documentWords(content);
  const locked = rangeOf(document, passage);
  if (!locked) return undefined;
  for (const at of placesOf(content, piece.from)) {
    const words = wordsOfPiece(content, document, at, piece.from);
    const changed = words?.start === locked.start + piece.start ? changedAt(content, document, locked, at, piece) : undefined;
    const place = changed && placeOfWords(changed);
    if (place) return { content: changed.content, passage: place };
  }
  return undefined;
}

/**
 * A locked text with these changes of its pieces, one version after another;
 * those it has no place for are passed over. The same words may have been
 * written another way by the time of a change (an item before it gives a list
 * other numbers): then it is made in `written`, the text it was made in
 * (madeIn), where these very words are locked too.
 */
export function withPiecesMade(content: string, passage: Passage, pieces: readonly Made[], written: ReadonlyMap<string, string> = new Map()): LockedIn {
  return [...new Set(pieces.map(madeIn))].reduce<LockedIn>((before, text) => {
    const withAll = (held: LockedIn): LockedIn | undefined => pieces.reduce<LockedIn | undefined>((now, piece) => (now && madeIn(piece) === text ? withMade(now, piece) : now), held);
    const then = written.get(text);
    const place = then === undefined ? undefined : lockedTextIn(documentWords(before.content), before.passage, documentWords(then));
    return withAll(before) ?? (place && withAll({ content: then!, passage: place })) ?? before;
  }, { content, passage });
}

/** What changes in the piece, with the rest of its lines around it. */
export function pieceChange(content: string, ask: Piece & Pick<LockedPieceAsked, "passage">): ChangedPiece[] {
  const document = documentWords(content);
  const [at, words] = [standsAt(content, document, ask), rangeOf(document, ask.passage)];
  if (at === undefined || !words) {
    const { text } = documentWords(ask.from);
    return wordingChange(ask.from, { from: 0, to: text.length, quote: text, before: "", after: "" }, ask.to);
  }
  const after = documentWords(replaced(content, at, ask));
  let { start, end } = words;
  while (start > 0 && document.words[start - 1]!.key !== "\n") start -= 1;
  while (end < document.words.length && document.words[end]!.key !== "\n") end += 1;
  // A paragraph that goes takes the edge after it along.
  return changedPieces(document, { start, end }, after, { start, end: Math.max(start, end + after.words.length - document.words.length) });
}
