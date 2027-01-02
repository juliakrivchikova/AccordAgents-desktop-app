import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { MarkdownBox, MarkdownMark, MarkdownNotes, MarkdownRemoved } from "@/components/content/markdown-notes";
import { ComparedText } from "@/components/content/compared-text";
import { NotedMarkdown } from "@/components/content/noted-markdown";
import { useLockedPieces } from "@/components/content/use-locked-pieces";
import { useStillText } from "@/components/content/use-still-text";
import { cn } from "@/lib/utils";
import type { DocumentChange } from "../../../shared/documentChanges";
import { documentText, locatePassage } from "../../../shared/documentText";
import { cutBlocks, type InPlace } from "../../../shared/documentRows";
import { readPieceViews, type LockedPiece, type PieceViews } from "../../../shared/foldedPieces";
import { lockedWithin } from "../../../shared/lockedPieces";
import { locksInPlace } from "../../../shared/lockedText";
import { lockRequests } from "../../../shared/requestedChange";
import type { DecisionCard, PublishedArtifactReadResult } from "../../../shared/types";
import { storedValue } from "../../lib/stored-value";
import { CommentItem } from "../comments/comment-item";
import { PictureActionsContext, type PlacedPicture } from "../comments/commentable-picture";
import { InlineHost, useUnderText, type UnderText } from "../comments/under-text";
import { useArtifactComments } from "../comments/use-artifact-comments";
import { CHANGE_STOP } from "./artifact-changes";
import { ArtifactDecisionsContext } from "./artifact-decisions";
import { FoldAll, PieceFrame, PRESENCE_NAME, RestoredText, TextLock, UnlockQuestion, type ArtifactLocking, type UnlockedPiece } from "./artifact-locks";
import { usePaperParts } from "./decision-card";
import { EditedWordsField, LostWords } from "./edited-words";
import { LockRequestView } from "./lock-request";
import { COMMENT_ON_PICTURE, EDIT_ACTION, LOCK_PICTURE, TEXT_ACTIONS, TextActionButton, UNLOCK_ACTION, useTextSelectedOnce } from "./text-actions";
import { notesBeside, useTextBeside, versionBeside, type TextBeside } from "./use-text-beside";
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
    const id = `${CHANGE_STOP}${index}`;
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

/** Words she selected, or a picture under her pointer. */
type TextPiece = TextSelection | PlacedPicture;

const LockAction = ({ piece, lock, onLocked }: { piece: TextPiece; lock: NonNullable<ArtifactLocking["lock"]>; onLocked?: () => void }): JSX.Element => {
  const [locking, setLocking] = useState(false);
  return (
    <TextActionButton action={piece.picture ? LOCK_PICTURE : TEXT_ACTIONS.lock} disabled={locking} onPress={() => {
      setLocking(true);
      void lock(piece).then((done) => { setLocking(false); if (done) onLocked?.(); });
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
  /** The earlier text it stands beside; without it, it is read alone, with the changes marked in it. */
  beside?: TextBeside;
}

/** A version of an artifact as it is read: the User's comments on the words
 *  they are about, the text she locked, what changed since she read it, and
 *  the menu for what she selects. */
export const ArtifactText = ({ detail, changes, currentChange, locking, editing, foldSlot, beside }: ArtifactTextProps): JSX.Element => {
  const { content } = detail.version;
  const parts = usePaperParts();
  const document = useMemo(() => documentText(content), [content]);
  const { text } = document;
  const version = versionBeside(beside);
  const comments = useArtifactComments(detail, text, useMemo(() => (version === undefined ? undefined : { version, text: documentText(beside!.content).text }), [version, beside?.content]));
  const area = useRef<HTMLDivElement>(null);
  const { selection, clear } = useTextSelection(area, comments || editing || locking?.lock ? text : undefined);
  const { edit, ...words } = useWordsEdit(detail, text, editing);
  const [wordsHost] = useState(() => window.document.createElement("span"));
  const drawWords = useCallback(() => <InlineHost element={wordsHost} />, [wordsHost]);
  // A picture is commented on with no selection; the hint would lie over its box.
  useTextSelectedOnce(Boolean(selection || comments?.items.some(({ draft }) => draft)));

  const locks = useMemo(() => detail.locks && locksInPlace(document, detail.locks), [document, detail.locks]);
  const { restored } = detail.summary;
  const changed = useMemo(() => changeMarks(changes, currentChange), [changes, currentChange]);
  const compared = useTextBeside({ beside, parts, changes, current: currentChange, comments: comments?.items ?? [], drawComment: (item) => comments && <CommentItem item={item} comments={comments} /> });
  const under = (comments?.items ?? []).filter(({ id }) => !compared?.comments.has(id)).map((item) => ({ item, ...locatePassage(text, item.place.passage) }));
  const commented = under.filter(({ found }) => found).map(({ item: { id }, from, to }): MarkdownMark => ({ id, from, to, className: "commented-text" }));

  const restoredCard = restored && locking && <RestoredText key="restored" restored={restored} onSeen={locking.seen} />;
  const restoredLock = restored && locks?.find(({ id }) => restored.changes.some(({ lockId }) => lockId === id));
  const unlock = useRef(locking?.unlock);
  unlock.current = locking?.unlock;
  const canUnlock = Boolean(locking?.unlock);
  const unlockOf = (lockId: string): (() => Promise<unknown>) | undefined => (canUnlock ? async () => unlock.current?.({ lockId }) : undefined);
  const drawIn = useCallback((id: string) => <TextLock onUnlock={unlockOf(id)} />, [canUnlock]);

  const answerOf = useContext(ArtifactDecisionsContext)?.answerOf;
  const isAsking = (card: DecisionCard): boolean => {
    const { made, waiting, draft, isApplying } = answerOf?.(card) ?? {};
    return !made || Boolean(waiting ?? draft ?? isApplying);
  };
  const asked = useMemo(() => lockRequests(content, locks, PRESENCE_NAME), [content, locks]);
  const field = edit?.field;
  // What waits for the User, or for an agent, is never folded away with the text it is about.
  const waits: readonly { from: number; to: number }[] = [
    ...under, ...(compared?.across ?? []), ...(restoredLock ? [restoredLock.passage] : []),
    ...(edit ? [field ?? { from: words.place, to: words.place }] : []),
    ...asked.flatMap(({ card }) => (isAsking(card) ? [card.lock.passage] : []))
  ];
  const isHeld = (piece: LockedPiece): boolean => piece.cards.some(isAsking) || waits.some(({ from, to }) => from <= piece.to && to >= piece.from);
  const { pieces, words: lockedWords, setOpen, isMoving } = useLockedPieces({ document, locks, isHeld, views: pieceViews.use(), keep: keepViews });
  const wasBeside = useRef(beside !== undefined);
  // From one drawing to the other what she reads stays in its place too.
  useStillText(() => area.current?.closest<HTMLElement>(".artifact-content-markdown"), area, { isMoving: isMoving || wasBeside.current !== (beside !== undefined) });
  useLayoutEffect(() => { wasBeside.current = beside !== undefined; }, [beside]);

  // Once she has answered, the text itself is back in its place; while a change she let through is made, the next text takes it.
  // Words she is changing herself stay text: the request about them stands under it meanwhile.
  const inPlace = asked.flatMap(({ card, place }): InPlace[] => {
    const { made, isApplying } = answerOf?.(card) ?? {};
    return place && (!made || isApplying) && !(field && field.from < place.to && field.to > place.from) ? [place] : [];
  });
  const parted = useMemo(() => (inPlace.length ? cutBlocks(document.blocks, inPlace) : undefined), [document, JSON.stringify(inPlace)]);
  // The sign of a lock in a line stands after its last word: of its requests, the last one that stands for that word has it.
  const signOf = (lockId: string): string | undefined => {
    const mark = lockedWords.find(({ id, ends }) => id === lockId && ends);
    return mark && asked.filter(({ card, place }) => card.lock.id === lockId && inPlace.some(({ id }) => id === card.id) && mark.to > place!.from && mark.to <= place!.to).at(-1)?.card.id;
  };
  const own = { marks: [...changed.marks, ...commented], removed: changed.removed };
  const requests = asked.map((request): UnderText => {
    const { card: { id, lock }, place } = request;
    const isInPlace = inPlace.some((one) => one.id === id);
    return { id, at: place?.to ?? lock.passage.to, node: <LockRequestView request={request} parts={parts} paperName={detail.summary.name} own={isInPlace ? own : undefined} lockMark={signOf(lock.id) === id ? drawIn(lock.id) : undefined} /> };
  });
  const all: UnderText[] = [
    ...(compared ? compared.under : changed.under),
    ...requests,
    ...(restoredCard && restoredLock ? [{ id: "restored", at: restoredLock.passage.to, node: restoredCard }] : []),
    ...(edit?.isLost ? [{ id: "words", at: words.place, node: <LostWords edit={edit} onClose={words.close} /> }] : []),
    ...under.map(({ item, to }) => ({ id: item.id, at: to, node: comments && <CommentItem item={item} comments={comments} /> }))
  ];

  const { drawUnder, hosted } = useUnderText(all, comments?.items.find((item) => item.draft && !item.draft.text)?.id);
  const notes: MarkdownNotes = {
    marks: [...lockedWords.map((mark): MarkdownMark => ({ ...mark, className: "locked-text" })), ...(compared ? [...compared.marks.after, ...commented] : own.marks)],
    boxes: pieces.map((piece): MarkdownBox => ({
      id: piece.id, from: piece.from, to: piece.to, isFolded: !piece.isOpen, className: cn("locked-box", piece.isOpen && piece.paragraphs > 0 && "is-foldable", piece.hasOpened && "ui-motion-unfold"),
      onOpen: () => setOpen([piece], true),
      drawn: <PieceFrame piece={piece} onUnlock={unlockOf(piece.id)} onOpenChange={(isOpen) => setOpen([piece], isOpen)} />
    })),
    removed: compared ? [] : own.removed,
    under: all.filter(({ id }) => !inPlace.some((one) => one.id === id) && !compared?.comments.has(id)).map(({ id, at }) => ({ id, at })), parts: parted, drawUnder, drawIn,
    edited: field && { from: field.from, to: field.to, draw: drawWords }
  };

  const within = useMemo(() => (selection && !selection.isBefore ? lockedWithin(content, locks ?? [], selection.from, selection.to) : undefined), [selection, content, locks]);
  const canLock = Boolean(locking?.lock && within?.unlocked);
  const canOpen = Boolean(locking?.unlock && within?.locked);
  const [opening, setOpening] = useState<{ piece: UnlockedPiece; isPicture: boolean; onDone?: () => void; step?: "confirming" | "closed" }>();
  const open = (): void => {
    if (!opening) return;
    setOpening({ ...opening, step: "confirming" });
    void locking?.unlock?.(opening.piece).then((done) => {
      setOpening(undefined);
      if (done) opening.onDone?.();
    });
  };
  const actionsFor = (piece: TextPiece, can: { edit?: boolean; lock: boolean; open: boolean }, onDone?: () => void): JSX.Element => (
    <>
      {comments && <TextActionButton action={piece.picture ? COMMENT_ON_PICTURE : TEXT_ACTIONS.comment} onPress={() => { comments.start(piece); onDone?.(); }} />}
      {can.edit && <TextActionButton action={EDIT_ACTION} onPress={() => { words.start(piece.letters ?? piece); onDone?.(); }} />}
      {can.lock && <LockAction piece={piece} lock={locking!.lock!} onLocked={onDone} />}
      {can.open && (
        <TextActionButton action={UNLOCK_ACTION} disabled={opening?.step === "confirming"}
          onPress={() => setOpening({ piece: { versionEventId: detail.version.versionEventId, from: piece.from, to: piece.to }, isPicture: Boolean(piece.picture), onDone })} />
      )}
    </>
  );
  /** A picture is locked whole, or not at all; one of the earlier text is not locked from here. */
  const pictureActions = (picture: PlacedPicture): ReactNode => {
    const isLocked = Boolean(locks?.some(({ passage: { from, to } }) => from < picture.to && to > picture.from));
    const can = { lock: !picture.isBefore && !isLocked && Boolean(locking?.lock), open: !picture.isBefore && isLocked && Boolean(locking?.unlock) };
    return (comments || can.lock || can.open) && actionsFor(picture, can);
  };
  return (
    <div ref={area} className="artifact-text">
      {restoredCard && !restoredLock && <div className="artifact-text-over">{restoredCard}</div>}
      {!compared && changed.over.length > 0 && <div className="artifact-text-over">{changed.over}</div>}
      <PictureActionsContext.Provider value={pictureActions}>
        {compared ? <ComparedText rows={beside!.rows} before={notesBeside(compared, notes)} after={notes} parts={compared.parts} foldedBefore={compared.foldedBefore} /> : <NotedMarkdown content={content} parts={parts} notes={notes} />}
      </PictureActionsContext.Provider>
      {hosted}
      {foldSlot && createPortal(<FoldAll pieces={pieces} onOpenChange={setOpen} />, foldSlot)}
      {edit && field && (
        <EditedWordsField key={`${edit.passage.from}-${edit.passage.to}`} edit={{ ...edit, field }} host={wordsHost} area={area} onType={words.type} onSave={() => void words.save()} onCancel={words.close} />
      )}
      {selection && (selection.isBefore ? comments && version !== undefined : comments || editing || canLock || canOpen) && (
        <TextSelectionMenu selection={selection}>
          {actionsFor(selection, { edit: Boolean(editing && !selection.isBefore), lock: canLock, open: canOpen }, clear)}
        </TextSelectionMenu>
      )}
      <UnlockQuestion open={opening !== undefined && !opening.step} isPicture={opening?.isPicture} onClose={() => setOpening((asked) => asked && { ...asked, step: "closed" })} onUnlock={open} />
    </div>
  );
};
