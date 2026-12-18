import { useCallback, useEffect, useRef, useState } from "react";

import type { QueueEditState } from "./chat-composer-queue";

interface Editing {
  messageId: string;
  stash: string;
  restore: (value: string) => void;
  /** Asked of a member on another device: its answer comes on her message (QueueEditState). */
  editId?: string;
  /** Saved: the text, kept until that device answers. */
  content?: string;
}

/**
 * The queue's pencil (the User, 2026-12-18): her message goes into the
 * composer to edit, held where it waits, with what was sent after it, until
 * she saves (Enter) or cancels (Esc); the order never changes
 * (chat/turns/queueEdits.ts). What she was typing comes back after; an edit
 * that came too late stays in the composer. Leaving the chat mid-edit cancels it.
 * A member on another device answers later, on her message (`states`): a refusal
 * ends the edit with why, her text kept in the composer.
 */
export function useQueuedMessageEdit(conversationId: string, draft: string, onDraftChange: (value: string) => void, states: readonly QueueEditState[]) {
  const [editing, setEditing] = useState<Editing>();
  const [refusal, setRefusal] = useState<string>();
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [saved, setSaved] = useState<Editing>();
  const savedRef = useRef(saved);
  savedRef.current = saved;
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
    const next = { messageId, stash: latest.draft, restore: latest.onDraftChange, ...(result.editId ? { editId: result.editId } : {}) };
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
    const result = await window.consensus.editQueuedMessage({ conversationId, messageId: current.messageId, action: content === undefined ? "cancel" : "save", content,
      ...(current.editId ? { editId: current.editId } : {}) });
    setRefusal(result.ok ? undefined : result.reason);
    if (result.ok || content === undefined) current.restore(current.stash);
    if (result.ok && content !== undefined && current.editId) setSaved({ ...current, content: content.trim() });
    return result.ok;
  }, [conversationId]);

  // A member elsewhere answered on her message (read also as the edit starts or is saved: it may have come meanwhile).
  useEffect(() => {
    for (const watched of [editingRef.current, savedRef.current]) {
      if (!watched?.editId) continue;
      const state = states.find((item) => item.id === watched.messageId);
      const answer = state?.answer?.editId === watched.editId ? state.answer : undefined;
      const said = Object.values(answer?.states ?? {});
      if (watched === savedRef.current && !said.includes("refused")) {
        if (said.includes("saved")) setSaved(undefined);
        continue;
      }
      if (!said.includes("refused") && state?.queued) continue;
      setRefusal(answer?.reason && answer.reason !== TAKEN ? answer.reason : TOO_LATE);
      if (watched === savedRef.current) {
        savedRef.current = undefined;
        setSaved(undefined);
        if (!latestRef.current.draft.trim()) watched.restore(watched.content ?? "");
        continue;
      }
      editingRef.current = undefined;
      setEditing(undefined);
      void window.consensus.editQueuedMessage({ conversationId, messageId: watched.messageId, action: "cancel", editId: watched.editId });
    }
  }, [conversationId, states, editing, saved]);

  useEffect(() => () => {
    const current = editingRef.current;
    setSaved(undefined);
    setRefusal(undefined);
    if (!current) return;
    editingRef.current = undefined;
    setEditing(undefined);
    current.restore(current.stash);
    void window.consensus.editQueuedMessage({ conversationId, messageId: current.messageId, action: "cancel", ...(current.editId ? { editId: current.editId } : {}) });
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
const TAKEN = "This message was already taken.";
const TOO_LATE = "It was already taken as it was: your edit stays in the composer.";
const ONLY_TEXT = "Only the text of a queued message can be changed: send files and pictures in a new message.";
