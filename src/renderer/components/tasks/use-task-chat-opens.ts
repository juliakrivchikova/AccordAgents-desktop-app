import { useEffect, useRef, useSyncExternalStore } from "react";

import type { TaskChatTarget } from "../../../shared/tasks";

/** A request card the board's Open in chat asked the main window to show:
 *  it belongs to no message, so the chat's own view focuses it once that
 *  chat is shown (useTaskApprovalFocus). */
let pendingApproval: { conversationId: string; approvalId: string } | undefined;
const listeners = new Set<() => void>();

function setPendingApproval(next: typeof pendingApproval): void {
  pendingApproval = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The main window shows a chat the board's Open in chat asked for: at its
 *  message when one is named (a choice waiting for the User), at its request
 *  card when one is named, else at its end, where its pending cards are. */
export function useTaskChatOpens(navigation: {
  openChat: (conversationId: string) => void;
  openChatMessage: (target: { conversationId: string; messageId: string; threadRootId?: string }) => void;
}): void {
  const latest = useRef(navigation);
  latest.current = navigation;
  useEffect(() => window.consensus?.onTaskChatOpen?.((target: TaskChatTarget) => {
    if (target.messageId) {
      setPendingApproval(undefined);
      latest.current.openChatMessage({ conversationId: target.conversationId, messageId: target.messageId });
      return;
    }
    setPendingApproval(target.approvalId ? { conversationId: target.conversationId, approvalId: target.approvalId } : undefined);
    latest.current.openChat(target.conversationId);
  }), []);
}

/** In a chat's view: the request card the board asked for, focused once this
 *  chat is the one shown. */
export function useTaskApprovalFocus(conversationId: string, focusApproval: (approvalId: string) => void): void {
  const pending = useSyncExternalStore(subscribe, () => pendingApproval);
  const focus = useRef(focusApproval);
  focus.current = focusApproval;
  useEffect(() => {
    if (!pending || pending.conversationId !== conversationId) return;
    setPendingApproval(undefined);
    focus.current(pending.approvalId);
  }, [pending, conversationId]);
}
