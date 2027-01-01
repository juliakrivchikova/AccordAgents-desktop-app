import { ArrowsInLineVerticalIcon, ArrowsOutLineVerticalIcon, LockIcon } from "@phosphor-icons/react";
import { useContext, useMemo } from "react";
import type { MarkdownBox, MarkdownMark, MarkdownNotes } from "@/components/content/markdown-notes";
import { useLockedPieces } from "@/components/content/use-locked-pieces";
import { cn } from "@/lib/utils";
import { documentText } from "../../shared/documentText";
import type { LockedPiece, PieceViews, ShownPiece } from "../../shared/foldedPieces";
import { askedChange, lockedChangeCards, type AskedLock } from "../../shared/lockedChange";
import type { ArtifactLock, DecisionCard } from "../../shared/types";
import { usePhone } from "../app/nav";
import { MessageText } from "../chat/message-text";
import { PRESENCE_NAME } from "../data/presence";
import { DecisionCardView, drawDecision } from "./decision-card";
import { drawPicture } from "./document-files";
import { DecidingContext } from "./use-deciding";

interface DocumentTextProps {
  text: string;
  chatId: string;
  /** With its current version: the text she approved on her computer, and the changes of it that are asked for. */
  locks?: readonly ArtifactLock[];
  /** How she left the approved pieces on this phone. */
  views?: PieceViews;
}

const NO_VIEWS: PieceViews = {};

/** The text of a document, its questions to her as cards, what she approved folded to a line. */
export const DocumentText = ({ text, chatId, locks, views = NO_VIEWS }: DocumentTextProps): JSX.Element => {
  const { folds } = usePhone();
  const { of } = useContext(DecidingContext) ?? {};
  const document = useMemo(() => documentText(text), [text]);
  const asked = useMemo(() => {
    const cards = lockedChangeCards(locks, PRESENCE_NAME);
    return {
      cards,
      under: cards.map(({ id, lock }) => ({ id, at: lock!.passage.to })),
      drawUnder: (under: string) => cards.filter(({ id }) => id === under).map((card) => (
        <DecisionCardView key={card.id} card={card}><AskedChange text={text} lock={card.lock!} /></DecisionCardView>
      ))
    };
  }, [text, locks]);

  const isAsking = (card: DecisionCard): boolean => {
    const { made, given } = of?.(card) ?? {};
    return !made || given !== undefined;
  };
  const isHeld = ({ from, to, cards }: LockedPiece): boolean =>
    cards.some(isAsking) || asked.cards.some((card) => card.lock!.passage.from <= to && card.lock!.passage.to >= from && isAsking(card));
  const { pieces, words, setOpen } = useLockedPieces({ document, locks, isHeld, views, keep: folds.keepPieces });

  const notes: MarkdownNotes = {
    marks: words.map((mark): MarkdownMark => ({ ...mark, className: "locked-text" })),
    boxes: pieces.map((piece): MarkdownBox => ({
      id: piece.id, from: piece.from, to: piece.to, isFolded: !piece.isOpen, className: cn("locked-box", piece.hasOpened && "ui-motion-unfold"),
      drawn: <PieceFrame piece={piece} onOpenChange={(isOpen) => setOpen([piece], isOpen)} />
    })),
    removed: [], under: asked.under, drawUnder: asked.drawUnder, drawIn: drawLock
  };
  return <div className="text-reading"><MessageText asWritten text={text} chatId={chatId} card={drawDecision} picture={drawPicture} notes={notes} /></div>;
};

/** It only says that the text is locked: a lock is taken off on the computer. */
const Lock = (): JSX.Element => <span className="text-lock"><LockIcon size={14} weight="fill" role="img" aria-label="Approved and locked" /></span>;
const drawLock = (): JSX.Element => <Lock />;

/** Folded, the line that opens approved text; open, its lock and the button that folds it. */
const PieceFrame = ({ piece: { begins, paragraphs, isOpen, isHeld }, onOpenChange }: { piece: ShownPiece; onOpenChange: (isOpen: boolean) => void }): JSX.Element => (
  <>
    {!isOpen && (
      <button type="button" aria-expanded={false} onClick={() => onOpenChange(true)} className="folded-piece text-row active:bg-ui-row-active">
        <ArrowsOutLineVerticalIcon size={16} aria-hidden className="shrink-0 text-quiet" />
        <span dir="auto" className="min-w-0 truncate">{begins}</span>
        <span className="shrink-0 text-note text-quiet">{paragraphs} {paragraphs === 1 ? "paragraph" : "paragraphs"}</span>
      </button>
    )}
    <Lock />
    {isOpen && paragraphs > 0 && !isHeld && (
      <button type="button" aria-expanded aria-label="Collapse" onClick={() => onOpenChange(false)} className="piece-collapse text-quiet active:text-ui-text">
        <ArrowsInLineVerticalIcon size={16} aria-hidden />
      </button>
    )}
  </>
);

/** Why locked text should change, and what of it does. */
const AskedChange = ({ text, lock }: { text: string; lock: AskedLock }): JSX.Element => (
  <div className="flex flex-col gap-1.5 pb-2 text-note">
    {lock.asked.why && <p dir="auto" className="whitespace-pre-wrap text-ui-text-2 wrap-anywhere">{lock.asked.why}</p>}
    <p dir="auto" className="whitespace-pre-wrap text-ui-text wrap-anywhere">
      {askedChange(text, lock).map(({ kind, text: words }, index, all) =>
        kind === "added" ? <ins key={index} className="rounded-ui-4 bg-ui-success/20 no-underline">{words}</ins>
          : kind === "removed" ? <span key={index}><del className="rounded-ui-4 bg-ui-danger/15 text-quiet">{words}</del>{all[index + 1]?.kind === "added" && " "}</span>
            : words)}
    </p>
  </div>
);
