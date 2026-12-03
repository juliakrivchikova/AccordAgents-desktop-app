import { useEffect, useRef, useSyncExternalStore } from "react";

import { mainSessionParticipantId } from "../../../shared/mainSession";
import type { TaskChatTarget } from "../../../shared/tasks";

/** What the board's Open in chat asked the main window to show that belongs
 *  to no message: a request card, or a member's session (a member of a
 *  split task). The chat's own view takes it once that chat is shown
 *  (useTaskChatFocus). */
type PendingFocus = { conversationId: string; approvalId?: string; participantId?: string };

let pendingFocus: PendingFocus | undefined;
const listeners = new Set<() => void>();

function setPendingFocus(next: PendingFocus | undefined): void {
  pendingFocus = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The main window shows a chat the board's Open in chat asked for: at its
 *  message when one is named (a choice waiting for the User), at its request
 *  card or a member's session when one is named, else at its end, where its
 *  pending cards are. */
export function useTaskChatOpens(navigation: {
  openChat: (conversationId: string) => void;
  openChatMessage: (target: { conversationId: string; messageId: string; threadRootId?: string }) => void;
}): void {
  const latest = useRef(navigation);
  latest.current = navigation;
  useEffect(() => window.consensus?.onTaskChatOpen?.((target: TaskChatTarget) => {
    if (target.messageId) {
      setPendingFocus(undefined);
      latest.current.openChatMessage({ conversationId: target.conversationId, messageId: target.messageId });
      return;
    }
    setPendingFocus(target.approvalId || target.participantId
      ? { conversationId: target.conversationId, ...(target.approvalId ? { approvalId: target.approvalId } : {}), ...(target.participantId ? { participantId: target.participantId } : {}) }
      : undefined);
    latest.current.openChat(target.conversationId);
  }), []);
}

/** In a chat's view: the request card or the member's session the board
 *  asked for, opened once this chat is the one shown. The main session's
 *  session is the chat itself: nothing opens beside it. */
export function useTaskChatFocus(
  conversation: { id: string; metadata?: Parameters<typeof mainSessionParticipantId>[0] },
  focus: { approval: (approvalId: string) => void; member: (participantId: string) => void }
): void {
  const pending = useSyncExternalStore(subscribe, () => pendingFocus);
  const latest = useRef(focus);
  latest.current = focus;
  const conversationId = conversation.id;
  const mainId = mainSessionParticipantId(conversation.metadata);
  useEffect(() => {
    if (!pending || pending.conversationId !== conversationId) return;
    setPendingFocus(undefined);
    if (pending.approvalId) latest.current.approval(pending.approvalId);
    else if (pending.participantId && pending.participantId !== mainId) latest.current.member(pending.participantId);
  }, [pending, conversationId, mainId]);
}
