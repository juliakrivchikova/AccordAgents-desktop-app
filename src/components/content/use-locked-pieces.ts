import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { DocumentText } from "../../shared/documentText";
import { lockedParts, shownPieces, viewsWith, type LockedPiece, type LockedWords, type PieceViews, type ShownPiece } from "../../shared/foldedPieces";
import type { ArtifactLock } from "../../shared/types";
import { overFolded } from "./markdown-notes";

const NO_LOCKS: readonly ArtifactLock[] = [];

interface LockedPiecesArgs {
  document: DocumentText;
  locks: readonly ArtifactLock[] | undefined;
  /** Something in it waits for the User. */
  isHeld: (piece: LockedPiece) => boolean;
  /** How she left the pieces she had on screen, and the way to change what is kept of it now. */
  views: PieceViews;
  keep: (change: (views: PieceViews) => PieceViews) => void;
}

export interface LockedPieces {
  pieces: readonly ShownPiece[];
  words: readonly LockedWords[];
  setOpen: (pieces: readonly ShownPiece[], isOpen: boolean) => void;
  /** This text is drawn with other pieces folded than before. */
  isMoving: boolean;
}

/** The locked text of a paper on screen, each piece open or folded as the User left it (foldedPieces.ts). */
export function useLockedPieces({ document, locks = NO_LOCKS, isHeld, views, keep }: LockedPiecesArgs): LockedPieces {
  const { pieces, words } = useMemo(() => lockedParts(document, locks), [document, locks]);
  const last = useRef<{ text: string; pieces: readonly ShownPiece[] }>();
  const before = last.current?.text === document.text ? last.current.pieces : undefined;
  const shown = shownPieces(pieces, views, isHeld, before);
  const folded = (all: readonly ShownPiece[]): string => all.filter(({ isOpen }) => !isOpen).map(({ id }) => id).join();
  useLayoutEffect(() => { last.current = { text: document.text, pieces: shown }; });
  useEffect(() => { if (viewsWith(views, shown) !== views) keep((kept) => viewsWith(kept, shown)); });
  useEffect(() => {
    window.addEventListener("copy", copyFolded);
    return () => window.removeEventListener("copy", copyFolded);
  }, []);
  return { pieces: shown, words, setOpen: (some, isOpen) => keep((kept) => viewsWith(kept, some.map((piece) => ({ ...piece, isOpen })))), isMoving: before !== undefined && folded(before) !== folded(shown) };
}

/** A piece is folded for her eyes alone: what is copied over it has its words
 *  (the styles of `data-copying`), also where the selection began outside the
 *  paper's text. One that begins on a line begins for the copy before all it hides. */
function copyFolded(): void {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const own = selection.getRangeAt(0);
  const range = overFolded(own);
  const pieces = [...window.document.querySelectorAll("[data-folded]")].filter((piece) => range.intersectsNode(piece));
  if (pieces.length === 0) return;
  const isLonger = range.compareBoundaryPoints(Range.START_TO_START, own) < 0;
  if (isLonger) selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
  pieces.forEach((piece) => piece.setAttribute("data-copying", ""));
  window.requestAnimationFrame(() => {
    pieces.forEach((piece) => piece.removeAttribute("data-copying"));
    if (isLonger) selection.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset);
  });
}
