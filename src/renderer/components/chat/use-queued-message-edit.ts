import { useCallback, useEffect, useRef, useState } from "react";

interface Editing {
  messageId: string;
  stash: string;
  restore: (value: string) => void;
}

/**
 * The queue's pencil (the User, 2026-12-18): her message goes into the
 * composer to edit, held where it waits, with what was sent after it, until
 * she saves (Enter) or cancels (Esc); the order never changes
 * (chat/turns/queueEdits.ts). What she was typing comes back after; an edit
 * that came too late stays in the composer. Leaving the chat mid-edit cancels it.
 */
export function useQueuedMessageEdit(conversationId: string, draft: string, onDraftChange: (value: string) => void) {
  const [editing, setEditing] = useState<Editing>();
  const [refusal, setRefusal] = useState<string>();
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const latestRef = useRef({ conversationId, draft, onDraftChange });
  latestRef.current = { conversationId, draft, onDraftChange };

  const start = useCallback(async (messageId: string): Promise<void> => {
    if (editingRef.current) return;
    const result = await window.consensus.editQueuedMessage({ conversationId, messageId, action: "hold" });
    const latest = latestRef.current;
    if (result.ok && (latest.conversationId !== conversationId || editingRef.current)) {
      void window.consensus.editQueuedMessage({ conversationId, messageId, action: "cancel" });
      return;
    }
    setRefusal(result.ok ? undefined : result.reason);
    if (!result.ok) return;
    const next = { messageId, stash: latest.draft, restore: latest.onDraftChange };
    editingRef.current = next;
    setEditing(next);
    next.restore(result.content ?? "");
  }, [conversationId]);

  const end = useCallback(async (content?: string, attachments = 0): Promise<boolean> => {
    const current = editingRef.current;
    if (!current || (content !== undefined && !content.trim())) return false;
    if (attachments > 0) {
      setRefusal(ONLY_TEXT);
      return false;
    }
    editingRef.current = undefined;
    setEditing(undefined);
    const result = await window.consensus.editQueuedMessage({ conversationId, messageId: current.messageId, action: content === undefined ? "cancel" : "save", content });
    setRefusal(result.ok ? undefined : result.reason);
    if (result.ok || content === undefined) current.restore(current.stash);
    return result.ok;
  }, [conversationId]);

  useEffect(() => () => {
    const current = editingRef.current;
    setRefusal(undefined);
    if (!current) return;
    editingRef.current = undefined;
    setEditing(undefined);
    current.restore(current.stash);
    void window.consensus.editQueuedMessage({ conversationId, messageId: current.messageId, action: "cancel" });
  }, [conversationId]);

  useEffect(() => {
    if (!refusal) return undefined;
    const timer = setTimeout(() => setRefusal(undefined), REFUSAL_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [refusal]);

  useEffect(() => {
    if (!editing) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) void end();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing, end]);

  return {
    editing: editing?.messageId,
    refusal,
    start,
    save: (content: string, attachments?: number) => end(content, attachments),
    cancel: () => void end()
  };
}

const REFUSAL_SHOWN_MS = 10_000;
const ONLY_TEXT ="Only the text of a queued message can be changed: send files and pictures in a new message.";
