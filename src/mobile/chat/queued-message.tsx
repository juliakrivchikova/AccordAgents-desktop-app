import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pickedElementLabel, splitPickedElements, withPickedElements } from "../../shared/pickedElements";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { CopyButton } from "../kit/copy";
import { Field } from "../kit/field";
import type { Chat } from "../protocol/chats";
import { editQueued, sendNow, stopTurn } from "../queue/operations";
import type { Row } from "../view/rows";
import { editState, type Queued, type QueueEdit } from "../view/timeline";
import { useQueueEdit } from "./chat-notes";
import { Message } from "./message";
import { isOnRow } from "./tap";
import { useAct } from "./use-act";

interface QueuedMessageProps {
  row: Row;
  chat: Chat;
  queued: Queued;
}

/** A message of hers that waits for a member to be done: faded, with what she can do about it one tap away. */
export const QueuedMessage = ({ row, chat, queued: { turns, isRemoving, sendAll } }: QueuedMessageProps): JSX.Element => {
  const { setEdit } = useQueueEdit(row.id);
  const { busy, act } = useAct();
  const [isOpen, setOpen] = useState(false);
  const isLocked = busy || isRemoving || turns.length === 0;
  const startEdit = (): void => {
    const editId = crypto.randomUUID();
    act(editQueued(chat.id, turns, { editId, action: "hold" }));
    setEdit({ editId, messageId: row.id, turns, content: row.content });
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="w-full opacity-75" onClick={(event) => { if (isOnRow(event)) setOpen(!isOpen); }}><Message row={row} chat={chat} /></div>
      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} className="relative text-caption text-quiet after:absolute after:-inset-x-2 after:-inset-y-3">
        {isRemoving ? "Removing…" : "Not taken yet"}
      </button>
      {isOpen && (
        <div className="flex flex-wrap justify-end">
          {row.content && <CopyButton text={row.content} label="Copy" />}
          <Button variant="text" disabled={isLocked} onClick={startEdit}>Edit</Button>
          <Button variant="text" className="text-ui-danger" disabled={isLocked} onClick={() => act(turns.flatMap((turn) => stopTurn(chat.id, turn)))}>Remove from queue</Button>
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

const WAITS = "While you edit it, this message and those sent after it wait: they go in the same order once you save or cancel.";

/** The same message while she rewrites it, in its place. What she typed stays, also when the member has taken it meanwhile. */
export const QueueEditor = ({ edit, chat }: { edit: QueueEdit; chat: Chat }): JSX.Element => {
  const phone = usePhone();
  const { setEdit } = useQueueEdit(edit.messageId);
  const { act } = useAct();
  const field = useRef<HTMLTextAreaElement>(null);
  const { text: words, elements } = splitPickedElements(edit.content);
  const [text, setText] = useState(words);
  const [isEmpty, setEmpty] = useState(false);
  const isOpenChat = useStore(phone.data.openId) === chat.id;
  const stands = editState(edit, useStore(phone.rows), useStore(phone.queue.state).entries);
  const isRefused = typeof stands === "object";
  const isSaving = edit.saved !== undefined && !isRefused;

  // Held until she saves, or until this is gone for whatever reason: the message goes on as it was.
  const isHeld = useRef(true);
  const release = useRef(() => {
    if (!isHeld.current) return;
    isHeld.current = false;
    act(editQueued(chat.id, edit.turns, { editId: edit.editId, action: "cancel" }));
  });
  useEffect(() => () => release.current(), []);
  useEffect(() => { if (isRefused) release.current(); }, [isRefused]);
  useEffect(() => { if (stands === "done" || !isOpenChat) setEdit(undefined); }, [stands, isOpenChat, setEdit]);
  useLayoutEffect(() => field.current?.setSelectionRange(words.length, words.length), [words.length]);

  const save = (): void => {
    const content = withPickedElements(text.trim(), elements);
    if (!content) {
      setEmpty(true);
      return;
    }
    isHeld.current = false;
    act(editQueued(chat.id, edit.turns, { editId: edit.editId, action: "save", content }));
    setEdit({ ...edit, saved: content });
  };
  const remove = (): void => {
    act(edit.turns.flatMap((turn) => stopTurn(chat.id, turn)));
    setEdit(undefined);
  };
  return (
    <div className="flex flex-col gap-2">
      <Field ref={field} label="Edit your message" hideLabel kind="lines" autoFocus value={text} disabled={isSaving}
        onChange={(next) => { setText(next); setEmpty(false); }}
        help={WAITS} error={isRefused ? stands.refused : isEmpty ? "There is nothing to send: write something, or remove it from the queue." : undefined} />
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
            <Button variant="outline" onClick={() => setEdit(undefined)}>Close</Button>
          </>
        ) : (
          <>
            {isEmpty && <Button variant="danger" onClick={remove}>Remove from queue</Button>}
            <Button variant="text" disabled={isSaving} onClick={() => setEdit(undefined)}>Cancel</Button>
            <Button variant="primary" disabled={isSaving} onClick={save}>{isSaving ? "Saving…" : "Save"}</Button>
          </>
        )}
      </div>
    </div>
  );
};
