import { useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { NotedMarkdown } from "@/components/content/markdown";
import type { MarkdownBox, MarkdownMark, MarkdownNotes, MarkdownRemoved } from "@/components/content/markdown-notes";
import { useLockedPieces } from "@/components/content/use-locked-pieces";
import { useStillText } from "@/components/content/use-still-text";
import { cn } from "@/lib/utils";
import type { DocumentChange } from "../../../shared/documentChanges";
import { documentText, locatePassage } from "../../../shared/documentText";
import { readPieceViews, type LockedPiece, type PieceViews } from "../../../shared/foldedPieces";
import { lockedChangeCards } from "../../../shared/lockedChange";
import { lockedWithin } from "../../../shared/lockedPieces";
import type { DecisionCard, PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue } from "../../lib/stored-value";
import { CommentItem } from "../comments/comment-item";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { InlineHost, useUnderText, type UnderText } from "../comments/under-text";
import { useArtifactComments } from "../comments/use-artifact-comments";
import { STOP_ID } from "./artifact-changes";
import { ArtifactDecisionsContext } from "./artifact-decisions";
import { FoldAll, LockedChange, PieceFrame, PRESENCE_NAME, RestoredText, TextLock, UnlockQuestion, type ArtifactLocking, type UnlockedPiece } from "./artifact-locks";
import { DecisionCardView, usePaperParts } from "./decision-card";
import { EditedWordsField, LostWords } from "./edited-words";
import { COMMENT_ON_PICTURE, EDIT_ACTION, TEXT_ACTIONS, TextActionButton, UNLOCK_ACTION, useTextSelectedOnce } from "./text-actions";
import { useWordsEdit, type PaperEditing } from "./use-words-edit";
import { TextSelectionMenu, useTextSelection, type TextSelection } from "./text-selection-menu";

/** How the User left the approved text of her papers: it is hers alone, and nothing the agents read. */
const pieceViews = storedValue("accordagents.artifacts.lockedPieces.v1", readPieceViews);
const keepViews = (change: (views: PieceViews) => PieceViews): void => pieceViews.write(change(pieceViews.read()));

const RemovedBlock = ({ id, text, className }: { id: string; text: string; className: string }): JSX.Element => <del className={`${className} is-block`} data-mark={id}>{text}</del>;

/** The changes of a version as they stand in its text: what came in, what went out within a line, and whole paragraphs that went out. */
function changeMarks(changes: readonly DocumentChange[], current: string | undefined) {
  const marks: MarkdownMark[] = [];
  const removed: MarkdownRemoved[] = [];
  const under: UnderText[] = [];
  const over: ReactNode[] = [];
  changes.forEach((change, index) => {
    const id = `${STOP_ID}${index}`;
    const state = id === current ? " is-current" : "";
    if (change.to > change.from) marks.push({ id, from: change.from, to: change.to, className: `added-text${state}` });
    if (!change.removed) return;
    const { apart, ...place } = change.removed;
    if (!apart) return void removed.push({ id, ...place, className: `removed-text${state}` });
    const block = <RemovedBlock key={id} id={id} text={place.text} className={`removed-text${state}`} />;
    if (place.opens) over.push(block);
    else under.push({ id, at: place.at, node: block });
  });
  return { marks, removed, under, over };
}

const LockAction = ({ selection, lock, onLocked }: { selection: TextSelection; lock: NonNullable<ArtifactLocking["lock"]>; onLocked: () => void }): JSX.Element => {
  const [locking, setLocking] = useState(false);
  return (
    <TextActionButton action={TEXT_ACTIONS.lock} disabled={locking} onPress={() => {
      setLocking(true);
      void lock(selection).then((done) => (done ? onLocked() : setLocking(false)));
    }} />
  );
};

interface ArtifactTextProps {
  detail: PublishedArtifactReadResult;
  changes: readonly DocumentChange[];
  /** The change Next stopped at. */
  currentChange?: string;
  /** Only with the current version. */
  locking?: ArtifactLocking;
  editing?: PaperEditing;
  /** Over the text, where it says how much of it is approved. */
  foldSlot?: Element | null;
}

/** A version of an artifact as it is read: the User's comments on the words
 *  they are about, the text she locked, what changed since she read it, and
 *  the menu for what she selects. */
export const ArtifactText = ({ detail, changes, currentChange, locking, editing, foldSlot }: ArtifactTextProps): JSX.Element => {
  const { content } = detail.version;
  const parts = usePaperParts();
  const document = useMemo(() => documentText(content), [content]);
  const { text } = document;
  const comments = useArtifactComments(detail, text);
  const area = useRef<HTMLDivElement>(null);
  const { selection, clear } = useTextSelection(area, comments || editing || locking?.lock ? text : undefined);
  const { edit, ...words } = useWordsEdit(detail, text, editing);
  const [wordsHost] = useState(() => window.document.createElement("span"));
  const drawWords = useCallback(() => <InlineHost element={wordsHost} />, [wordsHost]);
  // A picture is commented on with no selection; the hint would lie over its box.
  useTextSelectedOnce(Boolean(selection || comments?.items.some(({ draft }) => draft)));

  const { locks } = detail;
  const { restored } = detail.summary;
  const changed = useMemo(() => changeMarks(changes, currentChange), [changes, currentChange]);
  const under = (comments?.items ?? []).map((item) => ({ item, ...locatePassage(text, item.place.passage) }));
  const commented = under.filter(({ found }) => found).map(({ item: { id }, from, to }): MarkdownMark => ({ id, from, to, className: "commented-text" }));

  const restoredCard = restored && locking && <RestoredText key="restored" restored={restored} onSeen={locking.seen} />;
  const restoredLock = restored && locks?.find(({ id }) => restored.changes.some(({ lockId }) => lockId === id));
  const askedCards = lockedChangeCards(locks, PRESENCE_NAME);
  const askedChanges = askedCards.flatMap((card): UnderText[] => (card.lock ? [{
    id: card.id, at: card.lock.passage.to, node: <DecisionCardView card={card}><LockedChange content={content} lock={card.lock} /></DecisionCardView>
  }] : []));
  const all: UnderText[] = [
    ...changed.under,
    ...askedChanges,
    ...(restoredCard && restoredLock ? [{ id: "restored", at: restoredLock.passage.to, node: restoredCard }] : []),
    ...(edit?.isLost ? [{ id: "words", at: words.place, node: <LostWords edit={edit} onClose={words.close} /> }] : []),
    ...under.map(({ item, to }) => ({ id: item.id, at: to, node: comments && <CommentItem item={item} comments={comments} /> }))
  ];

  const { drawUnder, hosted } = useUnderText(all, comments?.items.find((item) => item.draft && !item.draft.text)?.id);
  const unlock = useRef(locking?.unlock);
  unlock.current = locking?.unlock;
  const canUnlock = Boolean(locking?.unlock);
  const drawIn = useCallback((id: string) => <TextLock onUnlock={canUnlock ? async () => unlock.current?.({ lockId: id }) : undefined} />, [canUnlock]);

  const answerOf = useContext(ArtifactDecisionsContext)?.answerOf;
  const isAsking = (card: DecisionCard): boolean => {
    const { made, waiting, draft } = answerOf?.(card) ?? {};
    return !made || Boolean(waiting ?? draft);
  };
  // What waits for the User, or for an agent, is never folded away with the text it is about.
  const waits: readonly { from: number; to: number }[] = [
    ...under, ...(restoredLock ? [restoredLock.passage] : []),
    ...(edit ? [edit.field ?? { from: words.place, to: words.place }] : []),
    ...askedCards.flatMap((card) => (card.lock && isAsking(card) ? [card.lock.passage] : []))
  ];
  const isHeld = (piece: LockedPiece): boolean => piece.cards.some(isAsking) || waits.some(({ from, to }) => from <= piece.to && to >= piece.from);
  const { pieces, words: lockedWords, setOpen, isMoving } = useLockedPieces({ document, locks, isHeld, views: pieceViews.use(), keep: keepViews });
  useStillText(() => area.current?.closest<HTMLElement>(".artifact-content-markdown"), area, { isMoving });

  const notes: MarkdownNotes = {
    marks: [...lockedWords.map((mark): MarkdownMark => ({ ...mark, className: "locked-text" })), ...changed.marks, ...commented],
    boxes: pieces.map((piece): MarkdownBox => ({
      id: piece.id, from: piece.from, to: piece.to, isFolded: !piece.isOpen, className: cn("locked-box", piece.hasOpened && "ui-motion-unfold"),
      drawn: <PieceFrame piece={piece} onUnlock={canUnlock ? async () => unlock.current?.({ lockId: piece.id }) : undefined} onOpenChange={(isOpen) => setOpen([piece], isOpen)} />
    })),
    removed: changed.removed,
    under: all.map(({ id, at }) => ({ id, at })), drawUnder, drawIn,
    edited: edit?.field && { from: edit.field.from, to: edit.field.to, draw: drawWords }
  };

  const within = useMemo(() => (selection ? lockedWithin(content, locks ?? [], selection.from, selection.to) : undefined), [selection, content, locks]);
  const canLock = Boolean(locking?.lock && within?.unlocked);
  const canOpen = Boolean(locking?.unlock && within?.locked);
  const [opening, setOpening] = useState<UnlockedPiece & { isConfirming?: boolean }>();
  const open = (piece: UnlockedPiece): void => {
    setOpening({ ...piece, isConfirming: true });
    void locking?.unlock?.(piece).then((done) => {
      setOpening(undefined);
      if (done) clear();
    });
  };
  return (
    <div ref={area} className="artifact-text">
      {restoredCard && !restoredLock && <div className="artifact-text-over">{restoredCard}</div>}
      {changed.over.length > 0 && <div className="artifact-text-over">{changed.over}</div>}
      <PictureCommentsContext.Provider value={comments?.startOnPicture}><NotedMarkdown content={content} parts={parts} notes={notes} /></PictureCommentsContext.Provider>
      {hosted}
      {foldSlot && createPortal(<FoldAll pieces={pieces} onOpenChange={setOpen} />, foldSlot)}
      {edit?.field && (
        <EditedWordsField key={`${edit.passage.from}-${edit.passage.to}`} edit={{ ...edit, field: edit.field }} host={wordsHost} area={area} onType={words.type} onSave={() => void words.save()} onCancel={words.close} />
      )}
      {selection && (comments || editing || canLock || canOpen) && (
        <TextSelectionMenu selection={selection}>
          {comments && <TextActionButton action={selection.picture ? COMMENT_ON_PICTURE : TEXT_ACTIONS.comment} onPress={() => { comments.start(selection); clear(); }} />}
          {editing && <TextActionButton action={EDIT_ACTION} onPress={() => { words.start(selection.letters ?? selection); clear(); }} />}
          {canLock && <LockAction selection={selection} lock={locking!.lock!} onLocked={clear} />}
          {canOpen && (
            <TextActionButton action={UNLOCK_ACTION} disabled={opening?.isConfirming}
              onPress={() => setOpening({ versionEventId: detail.version.versionEventId, from: selection.from, to: selection.to })} />
          )}
        </TextSelectionMenu>
      )}
      <UnlockQuestion open={opening !== undefined && !opening.isConfirming} onClose={() => setOpening(undefined)} onUnlock={() => opening && open(opening)} />
    </div>
  );
};
