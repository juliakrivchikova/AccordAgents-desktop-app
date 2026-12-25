import { createContext, useContext, useMemo, type ReactNode } from "react";
import { usePhone } from "../app/nav";
import type { Phone } from "../data/phone";
import { createStore, derive, useStore, type ReadableStore, type Store } from "../data/store";
import { notesOf, type QueueEdit, type RowNote } from "../view/timeline";

interface Notes {
  rows: ReadableStore<Record<string, RowNote>>;
  /** One at a time: another one ends it. */
  edit: Store<QueueEdit | undefined>;
}

const NotesContext = createContext<Notes>({ rows: createStore({}), edit: createStore<QueueEdit | undefined>(undefined) });

interface ChatNotesProps {
  chatId: string;
  /** The member whose session this is: only what waits for it stands in the queue. */
  memberId?: string;
  inThread?: boolean;
  children: ReactNode;
}

/**
 * What stands under the rows of a chat, a thread or a session: her queue, what
 * waits, her Stops, the replies. Around every list of `ChatRow`s, so that a row
 * is drawn again only when something about it changed.
 */
export const ChatNotes = ({ chatId, memberId, inThread, children }: ChatNotesProps): JSX.Element => {
  const phone = usePhone();
  const notes = useMemo(() => ({ rows: openNotes(phone, { chatId, memberId, inThread }), edit: createStore<QueueEdit | undefined>(undefined) }), [phone, chatId, memberId, inThread]);
  return <NotesContext.Provider value={notes}>{children}</NotesContext.Provider>;
};

/** While another chat stands over this one, its rows keep what they said. */
const openNotes = ({ chat, rows, queue }: Phone, { chatId, ...shown }: Omit<ChatNotesProps, "children">): Notes["rows"] => {
  let last: Record<string, RowNote> = {};
  return derive([chat, rows, queue.state], () => {
    const open = chat.get();
    if (open?.id === chatId) last = notesOf({ chat: open, rows: rows.get(), entries: queue.state.get().entries, now: Date.now(), ...shown });
    return last;
  });
};

export const useNote = (messageId: string): RowNote | undefined => useStore(useContext(NotesContext).rows, (notes) => notes[messageId]);

/** Her edit of this message, if it is the one she edits. */
export const useQueueEdit = (messageId: string): { edit: QueueEdit | undefined; setEdit: (edit: QueueEdit | undefined) => void } => {
  const { edit } = useContext(NotesContext);
  return { edit: useStore(edit, (open) => open?.messageId === messageId ? open : undefined), setEdit: edit.set };
};
