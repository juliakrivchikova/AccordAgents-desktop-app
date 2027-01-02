import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import type { AttachedInputs, EditQueuedMessageRequest } from "../../../shared/types";
import type { QueueEditState } from "./chat-queue";

/** Her edit of one queued message, as its row shows it. */
export interface QueueEdit {
  messageId: string;
  /** holding: asked to hold it where it waits; editing: hers to change;
   *  saving: saved, a member on another device has not answered yet;
   *  refused: it could not be held or saved (`reason`), her text kept to copy. */
  phase: "holding" | "editing" | "saving" | "refused";
  content: string;
  reason?: string;
  /** Asked of a member on another device: its answer comes on her message (QueueEditState). */
  editId?: string;
}

/**
 * The queue's pencil (the User, 2026-12-18: «сделай все как в клоде, но с
 * возможностью редактировать еще не отправленное», the edit «как на скриншоте
 * клода»): her message is edited where it stands in the timeline, held where
 * it waits, with what was sent after it, until she saves (Enter) or cancels
 * (Esc); the order never changes (chat/turns/queueEdits.ts). One edit at a
 * time in a chat, the same in the main timeline and a member's session;
 * leaving the chat cancels it. A member on another device answers later, on
 * her message: a refusal says why and keeps her text to copy.
 */
export class QueueEditor {
  private current?: QueueEdit;
  private states: readonly QueueEditState[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly conversationId: string) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly of = (messageId: string): QueueEdit | undefined => (this.current?.messageId === messageId ? this.current : undefined);

  readonly start = async (messageId: string): Promise<void> => {
    if (this.current?.messageId === messageId && this.current.phase !== "refused") return;
    this.cancel();
    const holding: QueueEdit = { messageId, phase: "holding", content: "" };
    this.set(holding);
    const result = await this.ask(messageId, "hold");
    if (this.current !== holding) {
      if (result.ok) void this.ask(messageId, "cancel", result.editId);
      return;
    }
    this.set(result.ok
      ? { messageId, phase: "editing", content: result.content ?? "", ...(result.editId ? { editId: result.editId } : {}) }
      : { messageId, phase: "refused", content: "", reason: result.reason });
    this.watch(this.states);
  };

  readonly save = async (content: string, inputs?: AttachedInputs): Promise<void> => {
    const editing = this.current;
    if (editing?.phase !== "editing" || !content.trim()) return;
    const saving: QueueEdit = { ...editing, phase: "saving", content };
    this.set(saving);
    const result = await this.ask(editing.messageId, "save", editing.editId, content, inputs);
    if (this.current !== saving) return;
    if (!result.ok) this.set({ ...saving, phase: "refused", reason: result.reason });
    else if (!editing.editId) this.set(undefined);
  };

  /** Cancel (Esc), or close a refused one. */
  readonly cancel = (): void => {
    const edit = this.current;
    if (!edit) return;
    this.set(undefined);
    if (edit.phase === "editing") void this.ask(edit.messageId, "cancel", edit.editId);
  };

  /** What a member on another device answered on her message, or that it left the queue meanwhile. */
  readonly watch = (states: readonly QueueEditState[]): void => {
    this.states = states;
    const edit = this.current;
    if (!edit?.editId || (edit.phase !== "editing" && edit.phase !== "saving")) return;
    const state = states.find((item) => item.id === edit.messageId);
    const answer = state?.answer?.editId === edit.editId ? state.answer : undefined;
    const said = Object.values(answer?.states ?? {});
    if (said.includes("refused") || (edit.phase === "editing" && !state?.queued)) {
      this.set({ ...edit, phase: "refused", reason: answer?.reason && answer.reason !== TAKEN ? answer.reason : TOO_LATE });
      if (edit.phase === "editing") void this.ask(edit.messageId, "cancel", edit.editId);
    } else if (edit.phase === "saving" && said.includes("saved")) {
      this.set(undefined);
    }
  };

  private set(next: QueueEdit | undefined): void {
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }

  private ask(messageId: string, action: EditQueuedMessageRequest["action"], editId?: string, content?: string, inputs?: AttachedInputs) {
    return window.consensus.editQueuedMessage({
      conversationId: this.conversationId, messageId, action, ...(content !== undefined ? { content } : {}), ...(editId ? { editId } : {}), ...(inputs ? { inputs } : {})
    });
  }
}

export const ChatQueueEditContext = createContext<QueueEditor | undefined>(undefined);

/** A chat's queue editor for its timelines (ChatQueueEditContext), watching
 *  `states` (queueEditStates) for answers from a member on another device. */
export function useQueueEditor(conversationId: string, states: readonly QueueEditState[]): QueueEditor {
  const editor = useMemo(() => new QueueEditor(conversationId), [conversationId]);
  useEffect(() => () => editor.cancel(), [editor]);
  useEffect(() => editor.watch(states), [editor, states]);

  return editor;
}

/** Her edit of this message, if she is editing it. */
export function useQueueEditOf(messageId: string): QueueEdit | undefined {
  const editor = useContext(ChatQueueEditContext);

  return useSyncExternalStore(editor?.subscribe ?? NO_SUBSCRIPTION, () => editor?.of(messageId));
}

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const TAKEN = "This message was already taken.";
const TOO_LATE = "It was already taken as it was: copy your edit to send it again.";
