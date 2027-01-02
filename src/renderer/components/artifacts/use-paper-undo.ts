import { useContext, useEffect, useRef, useState, type RefObject } from "react";

import { isDecisionComment } from "../../../shared/chatComments";
import { typedIn } from "../../../shared/decisionCards";
import type { ArtifactError, ArtifactReadResult, ChatComment } from "../../../shared/types";
import { OPEN_DIALOG_SELECTOR } from "../../app/chat-search-shortcut";
import { cleanIpcError } from "../../lib/ipc-error";
import { pressesCommandLetter } from "../../lib/pressed-letter";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { asideId, draftPictures, picturesToEdit, pickAgain, pickId, putAside, useCommentDrafts } from "../comments/use-comment-drafts";
import { allDone, doing, dropPaperStep, forgetPaperSteps, isSameComment, lastPaperStep, optionOf, type PaperStep } from "./paper-steps";

/** Fields that take back what is typed in them themselves. */
const TYPED_IN = 'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable]';

interface PaperUndoArgs {
  panel: RefObject<HTMLElement>;
  /** The paper read on screen; none while it is edited or a list is there. */
  detail: ArtifactReadResult | undefined;
  /** Whether its current version is what is read: its locks stand in no other. */
  isCurrent: boolean;
  /** False when the lock stays as it is and can be asked for again. */
  undoLock: (lockId: string) => Promise<boolean>;
  onError: (error: ArtifactError) => void;
}

/**
 * ⌘Z (Ctrl+Z) in the open paper takes back the last thing the User did in it:
 * a lock set or taken off, an answer or a comment that is not sent yet.
 * Sending, a signature, a new version or name of hers end that: nothing before
 * them is taken back (the User, 2027-01-01).
 */
export function usePaperUndo({ panel, detail, isCurrent, undoLock, onError }: PaperUndoArgs): void {
  const paperId = detail?.summary.archivedAt ? undefined : detail?.summary.id;
  const chat = useContext(ChatCommentsContext);
  const { drafts, open, close } = useCommentDrafts(chat?.conversationId);

  /** The words ⌘Z put into their box again: another ⌘Z goes on past them, unless she wrote there since. */
  const reopened = useRef<ChatComment>();
  const picturesOf = (id: string): string => (chat ? draftPictures(chat.conversationId, id).map((picture) => picture.id).join() : "");

  const takeBackComment = async (paper: string, { before, after }: Extract<PaperStep, { kind: "comment" }>): Promise<void> => {
    const { id } = (before ?? after)!;
    // Sent or changed from elsewhere since.
    if (!chat || chat.sent.some((comment) => comment.id === id) || !isSameComment(chat.waiting.find((comment) => comment.id === id), after)) return forgetPaperSteps(paper);
    const reopens = !before && after?.place.kind !== "decision" ? after : undefined;
    // Read while it waits: they go with it.
    const pictures = reopens?.images && await picturesToEdit(chat.conversationId, reopens.images);
    const unread = pictures?.find(({ error }) => error);
    if (unread) throw new Error(unread.error);
    await (before ? chat.save(before, true) : chat.remove(id, true));
    const edited = drafts.find((draft) => draft.id === id);
    close(id);
    if (before && isDecisionComment(before)) {
      const { place } = before;
      const picked = drafts.find((draft) => draft.id === pickId(place) && !optionOf(draft as ChatComment));
      const typed = (after && isDecisionComment(after) ? typedIn(after) : (edited ?? picked)?.text.trim()) ?? "";
      // On screen again, they are not kept twice: she may take them out there.
      if (typedIn(before)) close(asideId(place));
      // Words for a card stay with it, whatever is chosen there now.
      else if (typed) open(putAside(place, typed, before.createdAt));
      close(pickId(place));
    } else if (after && isDecisionComment(after)) open(pickAgain(after));
    // Her words are not lost: they are in their box again, as before she added them.
    if (reopens) open(reopened.current = reopens, pictures);
  };

  const takeBack = async (paper: string): Promise<void> => {
    // She went to another paper while it waited: nothing of that one is taken back.
    const step = paper === paperId ? lastPaperStep(paper) : undefined;
    if (!step) return;
    if (step.kind === "comment") {
      const { id } = (step.before ?? step.after)!;
      const words = drafts.find((draft) => draft.id === id)?.text;
      const isAsReopened = id === reopened.current?.id && words === reopened.current.text && picturesOf(id) === (reopened.current.images ?? []).map((picture) => picture.id).join();
      // She is writing in it now.
      if ((words?.trim() || picturesOf(id)) && !isAsReopened) return;
      await takeBackComment(paper, step);
    } else if (!isCurrent || !await undoLock(step.lockId)) return;
    dropPaperStep(paper, step);
  };

  // Asked for through the state: it is done on what the actions before it left on screen.
  const [asked, setAsked] = useState<{ paper: string; done: () => void }>();
  // Closed before it began, it is done with: the next paper's actions do not wait for it.
  const unbegun = useRef<() => void>();
  useEffect(() => () => unbegun.current?.(), []);
  useEffect(() => {
    if (!asked) return;
    unbegun.current = undefined;
    takeBack(asked.paper).catch((cause: unknown) => onError({ code: "invalid_request", message: cleanIpcError(cause) })).finally(asked.done);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  useEffect(() => {
    if (!paperId) return;
    const press = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !pressesCommandLetter(event, "z")) return;
      const at = document.activeElement ?? document.body;
      if ((at !== document.body && !panel.current?.contains(at)) || at.matches(TYPED_IN) || document.querySelector(OPEN_DIALOG_SELECTOR)) return;
      if (!allDone() && !lastPaperStep(paperId)) return;
      event.preventDefault();
      void doing(Promise.resolve(allDone()).then(() => new Promise<void>((done) => {
        if (!panel.current) return done();
        unbegun.current = done;
        setAsked({ paper: paperId, done });
      })));
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [panel, paperId]);
}
