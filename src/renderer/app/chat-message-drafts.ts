import { useCallback, type SetStateAction } from "react";

import { chatDraftKey, draftKey, setStoredDraft, useStoredDraft, type DraftPart } from "./composer-draft-store";

export interface PerChatState<T> {
  /** The open chat's value; the empty value when no chat is open. */
  value: T;
  /** Changes the open chat's value; does nothing when no chat is open. */
  setForOpenChat: React.Dispatch<SetStateAction<T>>;
  /** Changes one chat's value, whichever chat is open by then. */
  setForChat: (conversationId: string, value: SetStateAction<T>) => void;
  /** Forgets one chat's value. */
  clear: (conversationId: string) => void;
}

/**
 * One value per chat for its own composer, such as its unsent text, kept
 * across chat switches and app restarts (composer-draft-store.ts). A chat
 * with no entry has the empty value. `empty` and `isEmpty` must be stable
 * (module constants): an emptied value leaves no entry behind, and the open
 * chat's value keeps its identity between renders.
 */
export function usePerChatState<T>(
  part: DraftPart,
  openConversationId: string | undefined,
  empty: T,
  isEmpty: (value: T) => boolean
): PerChatState<T> {
  const keyOf = (conversationId: string): string => draftKey(part, chatDraftKey(conversationId));
  const [value, setForOpenChat] = useStoredDraft(openConversationId === undefined ? undefined : keyOf(openConversationId), empty, isEmpty);
  const setForChat = useCallback((conversationId: string, next: SetStateAction<T>) => {
    setStoredDraft(draftKey(part, chatDraftKey(conversationId)), next, empty, isEmpty);
  }, [part, empty, isEmpty]);
  const clear = useCallback((conversationId: string) => {
    setStoredDraft(draftKey(part, chatDraftKey(conversationId)), empty, empty, isEmpty);
  }, [part, empty, isEmpty]);
  return { value, setForOpenChat, setForChat, clear };
}
