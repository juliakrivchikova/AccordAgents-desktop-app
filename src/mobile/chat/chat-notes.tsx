import { createContext, useContext, useMemo, type ReactNode } from "react";
import { usePhone } from "../app/nav";
import type { Phone } from "../data/phone";
import { createStore, derive, useStore, type ReadableStore } from "../data/store";
import { notesOf, type RowNote } from "../view/timeline";

type Notes = Readonly<Record<string, RowNote>>;

const NotesContext = createContext<ReadableStore<Notes>>(createStore({}));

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
  const notes = useMemo(() => openNotes(phone, { chatId, memberId, inThread }), [phone, chatId, memberId, inThread]);
  return <NotesContext.Provider value={notes}>{children}</NotesContext.Provider>;
};

/** While another chat stands over this one, its rows keep what they said. */
const openNotes = ({ chat, rows, documents, queue }: Phone, { chatId, ...shown }: Omit<ChatNotesProps, "children">): ReadableStore<Notes> => {
  let last: Notes = {};
  return derive([chat, rows, documents, queue.state], () => {
    const open = chat.get();
    if (open?.id === chatId) last = notesOf({ chat: open, rows: rows.get(), apart: documents.get().apart, entries: queue.state.get().entries, now: Date.now(), ...shown });
    return last;
  });
};

export const useNote = (messageId: string): RowNote | undefined => useStore(useContext(NotesContext), (notes) => notes[messageId]);
