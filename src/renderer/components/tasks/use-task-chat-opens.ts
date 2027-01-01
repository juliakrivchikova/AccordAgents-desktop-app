import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { askedPaperOf, askedSignatureOf, signItemId, type AskedPaper } from "../../../shared/awaitingItems";
import { mainSessionParticipantId } from "../../../shared/mainSession";
import type { TaskChatTarget } from "../../../shared/tasks";
import type { ChatAppToolApproval, Conversation } from "../../../shared/types";
import { openCardFold } from "../chat/chat-card-folds";
import type { OpenChatCard } from "./task-card-links";

/** What the board's Open in chat asked the main window to show that belongs
 *  to no message: a request card, a member's session (a member of a
 *  split task), or a paper. The chat's own view takes it once that chat is shown
 *  (useTaskChatFocus). */
type PendingFocus = Omit<TaskChatTarget, "messageId">;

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
 *  card, a member's session or a paper when one is named, else at its end, where its
 *  pending cards are. */
export function useTaskChatOpens(navigation: {
  openChat: (conversationId: string) => void;
  openChatMessage: (target: { conversationId: string; messageId: string; threadRootId?: string }) => void;
}): void {
  const latest = useRef(navigation);
  latest.current = navigation;
  useEffect(() => window.consensus?.onTaskChatOpen?.((target: TaskChatTarget) => {
    const { messageId, ...place } = target;
    if (messageId) {
      setPendingFocus(undefined);
      latest.current.openChatMessage({ conversationId: target.conversationId, messageId });
      return;
    }
    setPendingFocus(place.approvalId || place.participantId || place.artifactId ? place : undefined);
    latest.current.openChat(target.conversationId);
  }), []);
}

/** In a chat's view: opens a waiting card where it was asked (unfolded, in
 *  its member's session when one is named, which opens; a paper's question
 *  stands in its paper), and does so for the
 *  request card, the member's session or the paper the board asked for, once this chat
 *  is the one shown. The main session's session is the chat itself: nothing
 *  opens beside it. */
export function useTaskChatFocus(
  conversation: Pick<Conversation, "id" | "messages"> & { metadata?: Parameters<typeof mainSessionParticipantId>[0] & { pendingAppToolApprovals?: ChatAppToolApproval[] } },
  focus: { approval: OpenChatCard; member: (participantId: string) => void; paper: (artifactId: string) => void; askedPaper: (paper: AskedPaper) => void }
): OpenChatCard {
  const pending = useSyncExternalStore(subscribe, () => pendingFocus);
  const latest = useRef(focus);
  latest.current = focus;
  const conversationId = conversation.id;
  const mainId = mainSessionParticipantId(conversation.metadata);
  const shown = useRef(conversation);
  shown.current = conversation;
  const openCard = useCallback<OpenChatCard>((approvalId, participantId) => {
    const { messages, metadata } = shown.current;
    const card = metadata?.pendingAppToolApprovals?.find(({ id }) => id === approvalId);
    const paper = askedPaperOf(card);
    if (paper) return latest.current.askedPaper(paper);
    const sign = askedSignatureOf(card);
    openCardFold(sign ? signItemId(sign) : approvalId, messages);
    const memberId = participantId === mainId ? undefined : participantId;
    if (memberId) latest.current.member(memberId);
    latest.current.approval(approvalId, memberId);
  }, [mainId]);
  useEffect(() => {
    if (!pending || pending.conversationId !== conversationId) return;
    setPendingFocus(undefined);
    if (pending.artifactId) latest.current.paper(pending.artifactId);
    else if (pending.approvalId) openCard(pending.approvalId, pending.participantId);
    else if (pending.participantId && pending.participantId !== mainId) latest.current.member(pending.participantId);
  }, [pending, conversationId, mainId, openCard]);
  return openCard;
}
