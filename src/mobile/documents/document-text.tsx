import { ArrowsInLineVerticalIcon, ArrowsOutLineVerticalIcon, LockIcon } from "@phosphor-icons/react";
import { useContext, useMemo } from "react";
import type { MarkdownBox, MarkdownMark, MarkdownNotes } from "@/components/content/markdown-notes";
import { NotedMarkdown } from "@/components/content/noted-markdown";
import { useLockedPieces } from "@/components/content/use-locked-pieces";
import { cn } from "@/lib/utils";
import { cutBlocks, type InPlace } from "../../shared/documentRows";
import { documentText } from "../../shared/documentText";
import type { LockedPiece, PieceViews, ShownPiece } from "../../shared/foldedPieces";
import { locksInPlace } from "../../shared/lockedText";
import { lockRequests } from "../../shared/requestedChange";
import type { ArtifactLock, DecisionCard } from "../../shared/types";
import { usePhone } from "../app/nav";
import { useTextParts } from "../chat/message-text";
import { PRESENCE_NAME } from "../data/presence";
import { drawDecision } from "./decision-card";
import { drawPicture } from "./document-files";
import { LockRequestSheets, LockRequestView } from "./lock-request";
import { DecidingContext } from "./use-deciding";

interface DocumentTextProps {
  text: string;
  chatId: string;
  /** With its current version: the text she approved on her computer, and the changes of it that are asked for. */
  locks?: ArtifactLock[];
  /** How she left the approved pieces on this phone. */
  views?: PieceViews;
}

const NO_VIEWS: PieceViews = {};

/** The text of a document, its questions to her as cards, what she approved folded to a line. */
export const DocumentText = ({ text, chatId, locks: kept, views = NO_VIEWS }: DocumentTextProps): JSX.Element => {
  const { folds } = usePhone();
  const { of } = useContext(DecidingContext) ?? {};
  const parts = useTextParts(chatId, false, true, drawDecision, drawPicture);
  const document = useMemo(() => documentText(text), [text]);
  const locks = useMemo(() => kept && locksInPlace(document, kept), [document, kept]);
  const requests = useMemo(() => lockRequests(text, locks, PRESENCE_NAME), [text, locks]);
  // Once she has answered, the text itself is back in its place.
  const inPlace = JSON.stringify(requests.flatMap(({ card, place }) => {
    const { made, isApplying } = of?.(card) ?? {};
    return place && (!made || isApplying) ? [place] : [];
  }));

  const isAsking = (card: DecisionCard): boolean => {
    const { made, given, isApplying } = of?.(card) ?? {};
    return !made || given !== undefined || Boolean(isApplying);
  };
  const isHeld = ({ from, to, cards }: LockedPiece): boolean =>
    cards.some(isAsking) || requests.some(({ card }) => card.lock.passage.from <= to && card.lock.passage.to >= from && isAsking(card));
  const { pieces, words, setOpen } = useLockedPieces({ document, locks, isHeld, views, keep: folds.keepPieces });

  const asked = useMemo((): Pick<MarkdownNotes, "under" | "parts" | "drawUnder"> => {
    const places = JSON.parse(inPlace) as InPlace[];
    return {
      under: requests.filter(({ card: { id } }) => !places.some((place) => place.id === id)).map(({ card: { id, lock }, place }) => ({ id, at: place?.to ?? lock.passage.to })),
      parts: places.length ? cutBlocks(document.blocks, places) : undefined,
      drawUnder: (under) => requests.filter(({ card: { id } }) => id === under).map((request) => <LockRequestView key={request.card.id} request={request} chatId={chatId} />)
    };
  }, [document, chatId, requests, inPlace]);
  const notes: MarkdownNotes = {
    ...asked,
    marks: words.map((mark): MarkdownMark => ({ ...mark, className: "locked-text" })),
    boxes: pieces.map((piece): MarkdownBox => ({
      id: piece.id, from: piece.from, to: piece.to, isFolded: !piece.isOpen, className: cn("locked-box", piece.hasOpened && "ui-motion-unfold"),
      drawn: <PieceFrame piece={piece} onOpenChange={(isOpen) => setOpen([piece], isOpen)} />
    })),
    removed: [], drawIn: drawLock
  };
  return (
    <>
      <div className="text-reading"><NotedMarkdown content={text} parts={parts} notes={notes} /></div>
      {locks && <LockRequestSheets requests={requests} chatId={chatId} />}
    </>
  );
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
