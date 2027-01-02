import type { DocumentText, PlacedBlock } from "./documentText";
import type { ArtifactLock, DecisionCard } from "./types";

/**
 * What the User approved and locked folds to one line, so that what is still
 * to be read is left on screen (the User, 2027-01-01). Only how a window
 * shows the paper: its text and its locks know nothing of it.
 */

/** The whole blocks of a paper that one lock holds. */
export interface LockedPiece {
  /** The lock's. */
  id: string;
  from: number;
  to: number;
  /** Its first words, for the line it folds to. */
  begins: string;
  /** How many that line hides; with none of them it does not fold. */
  paragraphs: number;
  /** The questions to her that stand between its blocks. */
  cards: readonly DecisionCard[];
  /** Tells this text from any other. */
  text: string;
}

/** Locked words drawn in their line. */
export interface LockedWords {
  id: string;
  from: number;
  to: number;
  /** Its lock stands on them: no whole blocks have it. */
  ends: boolean;
}

const BEGINS_MAX = 200;

/** A heading is none; each item of a list is one. */
const paragraphsIn = (blocks: readonly PlacedBlock[]): number =>
  blocks.reduce((count, { block, inner }) => count + (block.type === "heading" ? 0 : block.type === "ol" || block.type === "ul" ? block.items.length : block.type === "quote" ? paragraphsIn(inner) : 1), 0);

/** Enough to see that a text is another one (FNV-1a). */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `${text.length}.${(hash >>> 0).toString(36)}`;
}

/** Locked text as it is drawn: whole blocks in one piece, a part of a block in
 *  its line. A lock that begins or ends within a paragraph has both when
 *  there are whole paragraphs between its ends. */
export function lockedParts({ text, blocks }: DocumentText, locks: readonly ArtifactLock[]): { pieces: LockedPiece[]; words: LockedWords[] } {
  const pieces: LockedPiece[] = [];
  const words: LockedWords[] = [];
  for (const { id, passage: { from, to } } of locks) {
    const whole = blocks.filter(({ card, at, end }) => !card && at >= from && end <= to);
    const [first, last] = [whole[0], whole[whole.length - 1]];
    const paragraphs = paragraphsIn(whole);
    if (!first || !last || (paragraphs === 0 && !(first.at === from && last.end === to))) {
      words.push({ id, from, to, ends: true });
      continue;
    }
    if (from < first.at) words.push({ id, from, to: first.at, ends: false });
    if (last.end < to) words.push({ id, from: last.end, to, ends: false });
    pieces.push({
      id, from: first.at, to: last.end, paragraphs, cards: blocks.slice(blocks.indexOf(first), blocks.indexOf(last)).flatMap(({ card }) => card ?? []), text: fingerprint(text.slice(first.at, last.end)),
      begins: text.slice(first.at, Math.min(first.end, first.at + BEGINS_MAX)).replace(/\s+/g, " ").trim()
    });
  }
  return { pieces, words };
}

/** A piece as the User last had it on this device. */
export interface PieceView {
  isOpen: boolean;
  /** LockedPiece.text at that time. */
  text: string;
}

/** By the lock. */
export type PieceViews = Readonly<Record<string, PieceView>>;

/** A piece as it stands on screen. */
export interface ShownPiece extends LockedPiece {
  isOpen: boolean;
  /** Something in it waits for the User: it cannot be folded. */
  isHeld: boolean;
  /** It was folded while it was on screen, and stands open since. */
  hasOpened: boolean;
}

const holds = (one: LockedPiece, other: LockedPiece): boolean => one.from <= other.from && one.to >= other.to;

/**
 * Which pieces stand open. A piece folds as soon as it is locked, and one
 * locked before there were folds is folded too. It is open once the User
 * opened it, while something in it waits for her, and when its text is not
 * the one she last had before her. `before`: the pieces of the same text on
 * screen until now; what is left of an open one, when she unlocks a part of
 * it, stays open.
 */
export const shownPieces = (pieces: readonly LockedPiece[], views: PieceViews, isHeld: (piece: LockedPiece) => boolean, before: readonly ShownPiece[] = []): ShownPiece[] =>
  pieces.map((piece) => {
    const view = views[piece.id];
    const was = before.find(({ id }) => id === piece.id);
    const held = isHeld(piece);
    const isOpen = piece.paragraphs === 0 || held || (view ? view.isOpen || view.text !== piece.text : before.some((one) => one.isOpen && holds(one, piece)));
    return { ...piece, isHeld: held, isOpen, hasOpened: isOpen && was !== undefined && (!was.isOpen || was.hasOpened) };
  });

/** Pieces remembered; the ones not touched for longest go first. */
const KEPT_MAX = 2_000;

/** What is remembered once these pieces were on screen: the same object when that is known already. */
export function viewsWith(views: PieceViews, shown: readonly ShownPiece[]): PieceViews {
  // The text of an open one matters once she folds it.
  const isKnown = ({ id, isOpen, text }: ShownPiece): boolean => views[id]?.isOpen === isOpen && (isOpen || views[id]?.text === text);
  const news = shown.filter((piece) => piece.paragraphs > 0 && !isKnown(piece));
  if (news.length === 0) return views;
  const ids = new Set(news.map(({ id }) => id));
  const others = Object.entries(views).filter(([id]) => !ids.has(id));
  return Object.fromEntries([...others, ...news.map(({ id, isOpen, text }) => [id, { isOpen, text }] as const)].slice(-KEPT_MAX));
}

/** What was kept of them, as far as it can be read. */
export const readPieceViews = (kept: unknown): PieceViews =>
  Object.fromEntries(Object.entries(kept ?? {}).filter((entry): entry is [string, PieceView] => typeof entry[1]?.isOpen === "boolean" && typeof entry[1].text === "string"));
