import { useCallback, type MutableRefObject, type SetStateAction } from "react";

import { chatDraftKey, draftKey, setStoredDraft, storedDraft, type DraftPart } from "./composer-draft-store";

export interface PerChatDraftAccessor<T> {
  read: () => T;
  setForOpenChat: React.Dispatch<SetStateAction<T>>;
  setForChat: (conversationId: string, next: SetStateAction<T>) => void;
  clear: (conversationId: string) => void;
}

/**
 * Non-subscribing per-chat draft accessor backed by composer-draft-store.ts.
 * Keeps App from re-rendering on every keystroke while composers subscribe
 * directly via useStoredDraft / useStoredPicks.
 */
export function usePerChatDraftAccessor<T>(
  part: DraftPart,
  openConversationIdRef: MutableRefObject<string | undefined>,
  empty: T,
  isEmpty: (value: T) => boolean
): PerChatDraftAccessor<T> {
  const read = useCallback((): T => {
    const id = openConversationIdRef.current;
    return id === undefined ? empty : storedDraft(draftKey(part, chatDraftKey(id)), empty);
  }, [part, openConversationIdRef, empty]);
  const setForOpenChat = useCallback((next: SetStateAction<T>) => {
    const id = openConversationIdRef.current;
    if (id !== undefined) setStoredDraft(draftKey(part, chatDraftKey(id)), next, empty, isEmpty);
  }, [part, openConversationIdRef, empty, isEmpty]);
  const setForChat = useCallback((conversationId: string, next: SetStateAction<T>) => {
    setStoredDraft(draftKey(part, chatDraftKey(conversationId)), next, empty, isEmpty);
  }, [part, empty, isEmpty]);
  const clear = useCallback((conversationId: string) => {
    setStoredDraft(draftKey(part, chatDraftKey(conversationId)), empty, empty, isEmpty);
  }, [part, empty, isEmpty]);
  return { read, setForOpenChat, setForChat, clear };
}
