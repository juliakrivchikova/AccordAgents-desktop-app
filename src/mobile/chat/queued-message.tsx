import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pickedElementLabel, splitPickedElements, withPickedElements } from "../../shared/pickedElements";
import { usePhone } from "../app/nav";
import { AnswerField } from "../composer/answer-field";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { CopyButton } from "../kit/copy";
import type { Chat } from "../protocol/chats";
import { editQueued, sendNow, stopTurn } from "../queue/operations";
import { editState, releaseOf, type QueueEdit } from "../view/queue-edit";
import { withListed } from "../view/rows";
import type { Row } from "../view/rows";
import type { Queued } from "../view/timeline";
import { Message } from "./message";
import { UnknownNames, useIsLate, WaitingToSend } from "./row-notes";
import { isOnRow } from "./tap";
import { useAct } from "./use-act";

interface QueuedMessageProps {
  row: Row;
  chat: Chat;
  queued: Queued;
  /** Names in it that are no member's. */
  unknown?: readonly string[];
  /** Whether what she can do about it is shown. */
  isOpen: boolean;
  onToggle: () => void;
}

/** A message of hers that waits for a member to be done: subdued, with what she can do about it one tap away. */
export const QueuedMessage = ({ row, chat, queued: { turns, asked, isRemoving, sendAll }, unknown, isOpen, onToggle }: QueuedMessageProps): JSX.Element => {
  const { drafts, queueEdit } = usePhone();
  const { busy, act } = useAct();
  const isLate = useIsLate(row);
  const isLocked = busy || isRemoving;
  const { text } = splitPickedElements(row.content);
  const startEdit = async (): Promise<void> => {
    const edit: QueueEdit = { editId: crypto.randomUUID(), chatId: chat.id, messageId: row.id, turns, asked, content: row.content };
    const release = releaseOf(queueEdit.get());
    drafts.clear(`edit:${row.id}`);
    // Before it is kept: iOS brings the keyboard only for what appears with the tap.
    queueEdit.set(edit);
    const isKept = await act([...release, ...editQueued(chat.id, turns, { editId: edit.editId, action: "hold" })]);
    if (!isKept && queueEdit.get() === edit) queueEdit.set(undefined);
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="w-full text-ui-text-2" onClick={(event) => { if (isOnRow(event)) onToggle(); }}><Message row={row} chat={chat} /></div>
      <button type="button" aria-expanded={isOpen} onClick={onToggle} className="relative text-caption text-quiet after:absolute after:-inset-x-2 after:-inset-y-3">
        {isRemoving ? "Removing…" : isLate ? <WaitingToSend /> : "Not taken yet"}
      </button>
      {unknown && <UnknownNames names={unknown} />}
      {isOpen && (
        <div className="flex flex-wrap justify-end">
          {text.trim() && <CopyButton text={text} label="Copy" />}
          {!row.comments && <Button variant="text" disabled={isLocked || turns.length === 0} onClick={startEdit}>Edit</Button>}
          {!row.staysSent && <Button variant="text" className="text-ui-danger" disabled={isLocked || asked.length === 0} onClick={() => act(asked.flatMap((turn) => stopTurn(chat.id, turn)))}>Remove from queue</Button>}
        </div>
      )}
      {sendAll && (
        <Button variant="outline" disabled={busy || sendAll.turns.length === 0} onClick={() => act(sendAll.turns.flatMap(({ running, waiting }) => sendNow(chat.id, running, waiting)))}>
          {sendAll.count > 1 ? `Send ${sendAll.count} now` : "Send now"}
        </Button>
      )}
    </div>
  );
};

/** The same message while she rewrites it, in its place. What she typed stays, also when the member has taken it meanwhile. */
export const QueueEditor = ({ edit, chat }: { edit: QueueEdit; chat: Chat }): JSX.Element => {
  const { drafts, queueEdit, rows, queue } = usePhone();
  const place = `edit:${edit.messageId}` as const;
  const { files = [], isReading = false } = useStore(drafts.all)[place] ?? {};
  const { busy, act } = useAct();
  const field = useRef<HTMLTextAreaElement>(null);
  const { text: words, elements } = splitPickedElements(edit.content);
  const [text, setText] = useState(words);
  const [isEmpty, setEmpty] = useState(false);
  const stands = editState(edit, withListed(useStore(rows), chat), useStore(queue.state).entries);
  const isDone = stands === "done";
  const isRefused = typeof stands === "object";
  // Not while a refused edit is let go of: a field that is switched off takes the keyboard away.
  const isSaving = !isRefused && (busy || edit.saved !== undefined);

  useEffect(() => { if (isDone) queueEdit.set(undefined); }, [isDone, queueEdit]);
  useEffect(() => {
    // One member has taken it: the others go on too.
    const release = isRefused ? releaseOf(queueEdit.get()) : [];
    if (release.length === 0) return;
    queueEdit.set({ ...queueEdit.get()!, isReleased: true });
    act(release);
  }, [isRefused, queueEdit]);
  useLayoutEffect(() => field.current?.setSelectionRange(words.length, words.length), [words.length]);

  const save = async (): Promise<void> => {
    const content = withPickedElements(text.trim(), elements);
    if (!content) setEmpty(true);
    else if (await act(editQueued(chat.id, edit.turns, { editId: edit.editId, action: "save", content, attachments: files })) && queueEdit.get() === edit) queueEdit.set({ ...edit, saved: content, withFiles: files.length > 0 });
  };
  /** Let go of first: a stopped turn takes no word about its edit any more, and would hold back what she sent after it. */
  const end = (next: ReturnType<typeof stopTurn> = []): void => {
    queueEdit.set(undefined);
    act([...releaseOf(edit), ...next]);
  };
  return (
    <div className="flex flex-col gap-2">
      <AnswerField ref={field} place={place} label="Edit your message" hideLabel autoFocus value={text} disabled={isSaving} isLeft={isRefused}
        onChange={(next) => { setText(next); setEmpty(false); }}
        error={isRefused ? stands.refused : isEmpty ? "There is nothing to send: write something, or remove it from the queue." : undefined} />
      {elements.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {elements.map((element, index) => {
            const { tag, words: said, page } = pickedElementLabel(element);
            return <li key={index} className="max-w-full truncate rounded-ui-6 bg-ui-subtle px-2 py-1 text-caption"><span className="text-literal">{tag}</span> {said} <span className="text-quiet">{page}</span></li>;
          })}
        </ul>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {isRefused ? (
          <>
            <CopyButton text={text} label="Copy" />
            <Button variant="outline" onClick={() => end()}>Close</Button>
          </>
        ) : (
          <>
            {isEmpty && <Button variant="danger" onClick={() => end(edit.asked.flatMap((turn) => stopTurn(chat.id, turn)))}>Remove from queue</Button>}
            <Button variant="text" disabled={isSaving} onClick={() => end()}>Cancel</Button>
            <Button variant="primary" disabled={isSaving || isReading} onClick={save}>{isSaving ? "Saving…" : "Save"}</Button>
          </>
        )}
      </div>
      {!isRefused && <p className="text-note text-ui-text-2">This message and those sent after it wait while you edit.</p>}
    </div>
  );
};
