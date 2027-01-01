import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { NotedMarkdown } from "@/components/content/markdown";
import type { MarkdownMark, MarkdownNotes, MarkdownRemoved } from "@/components/content/markdown-notes";
import type { DocumentChange } from "../../../shared/documentChanges";
import { documentText, locatePassage, type DocumentText } from "../../../shared/documentText";
import { lockedChangeCards } from "../../../shared/lockedChange";
import { lockedWithin } from "../../../shared/lockedPieces";
import type { ArtifactLock, PublishedArtifactReadResult } from "../../../shared/types";
import { CommentItem } from "../comments/comment-item";
import { useArtifactComments } from "../comments/use-artifact-comments";
import { STOP_ID } from "./artifact-changes";
import { LockedChange, PRESENCE_NAME, RestoredText, TextLock, UnlockQuestion, type ArtifactLocking, type UnlockedPiece } from "./artifact-locks";
import { DecisionCardView, usePaperParts } from "./decision-card";
import { TEXT_ACTIONS, TextActionButton, UNLOCK_ACTION, useTextSelectedOnce } from "./text-actions";
import { TextSelectionMenu, useTextSelection, type TextSelection } from "./text-selection-menu";

/** Holds an element that is drawn elsewhere: what is in it stays as it is when its place in the text moves. */
const Host = ({ element }: { element: HTMLElement }): JSX.Element => {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { slot.current?.append(element); }, [element]);
  return <div ref={slot} className="comment-slot" />;
};

/** Something under a place of the text: a comment, a paragraph taken out. */
interface UnderText {
  id: string;
  at: number;
  node: ReactNode;
}

const lockMarks = (locks: readonly ArtifactLock[], { blocks }: DocumentText): Pick<MarkdownNotes, "marks" | "boxes"> => {
  const marks = locks.map(({ id, passage: { from, to } }): MarkdownMark => ({ id, from, to, className: "locked-text", ends: true }));
  // Whole blocks stand in one frame; a part of one is marked in its line.
  const isWhole = ({ from, to }: MarkdownMark): boolean => blocks.some(({ at }) => at === from) && blocks.some(({ end }) => end === to);
  return { marks: marks.filter((mark) => !isWhole(mark)), boxes: marks.filter(isWhole).map((mark) => ({ ...mark, className: "locked-box" })) };
};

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
}

/** A version of an artifact as it is read: the User's comments on the words
 *  they are about, the text she locked, what changed since she read it, and
 *  the menu for what she selects. */
export const ArtifactText = ({ detail, changes, currentChange, locking }: ArtifactTextProps): JSX.Element => {
  const { content } = detail.version;
  const parts = usePaperParts();
  const document = useMemo(() => documentText(content), [content]);
  const { text } = document;
  const comments = useArtifactComments(detail, text);
  const area = useRef<HTMLDivElement>(null);
  const { selection, clear } = useTextSelection(area, comments || locking?.lock ? text : undefined);
  useTextSelectedOnce(Boolean(selection));

  const { locks } = detail;
  const { restored } = detail.summary;
  const changed = useMemo(() => changeMarks(changes, currentChange), [changes, currentChange]);
  const locked = useMemo(() => lockMarks(locks ?? [], document), [locks, document]);
  const under = (comments?.items ?? []).map((item) => ({ item, ...locatePassage(text, item.place.passage) }));
  const commented = under.filter(({ found }) => found).map(({ item: { id }, from, to }): MarkdownMark => ({ id, from, to, className: "commented-text" }));

  const restoredCard = restored && locking && <RestoredText key="restored" restored={restored} onSeen={locking.seen} />;
  const restoredLock = restored && locks?.find(({ id }) => restored.changes.some(({ lockId }) => lockId === id));
  const askedChanges = lockedChangeCards(locks, PRESENCE_NAME).flatMap((card): UnderText[] => (card.lock ? [{
    id: card.id, at: card.lock.passage.to, node: <DecisionCardView card={card}><LockedChange content={content} lock={card.lock} /></DecisionCardView>
  }] : []));
  const all: UnderText[] = [
    ...changed.under,
    ...askedChanges,
    ...(restoredCard && restoredLock ? [{ id: "restored", at: restoredLock.passage.to, node: restoredCard }] : []),
    ...under.map(({ item, to }) => ({ id: item.id, at: to, node: comments && <CommentItem item={item} comments={comments} /> }))
  ];

  // Each in an element of its own: what is typed into it stays when the text around it is drawn again.
  const hosts = useRef(new Map<string, HTMLElement>());
  const hosted = all.map((item) => ({ ...item, host: hosts.current.get(item.id) ?? window.document.createElement("div") }));
  hosts.current = new Map(hosted.map(({ id, host }) => [id, host]));
  const drawUnder = useCallback((id: string) => {
    const element = hosts.current.get(id);
    return element ? <Host element={element} /> : null;
  }, []);
  const unlock = useRef(locking?.unlock);
  unlock.current = locking?.unlock;
  const canUnlock = Boolean(locking?.unlock);
  const drawIn = useCallback((id: string) => <TextLock onUnlock={canUnlock ? async () => unlock.current?.({ lockId: id }) : undefined} />, [canUnlock]);
  const notes: MarkdownNotes = {
    marks: [...locked.marks, ...changed.marks, ...commented], boxes: locked.boxes, removed: changed.removed,
    under: all.map(({ id, at }) => ({ id, at })), drawUnder, drawIn
  };

  // A new version drawn while a comment is being typed moves its field: the caret stays in it.
  const typing = hosted.some(({ host }) => host.contains(window.document.activeElement)) ? window.document.activeElement as HTMLElement : undefined;
  useLayoutEffect(() => {
    if (typing && window.document.activeElement !== typing) typing.focus({ preventScroll: true });
  });
  // A box opened under the last lines on screen comes into view.
  const writing = comments?.items.find((item) => item.draft && !item.draft.text)?.id;
  useLayoutEffect(() => { if (writing) hosts.current.get(writing)?.scrollIntoView?.({ block: "nearest" }); }, [writing]);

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
      <NotedMarkdown content={content} parts={parts} notes={notes} />
      {hosted.map(({ id, node, host }) => createPortal(node, host, id))}
      {selection && (comments || canLock || canOpen) && (
        <TextSelectionMenu selection={selection}>
          {comments && <TextActionButton action={TEXT_ACTIONS.comment} onPress={() => { comments.start(selection); clear(); }} />}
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
