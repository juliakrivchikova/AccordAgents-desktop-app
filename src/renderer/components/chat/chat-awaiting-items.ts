import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { urgentAlertAwaitsGotIt, urgentAlertOfMessage, type UrgentAlertView } from "../../../shared/urgentAlerts";
import type { ChatAppToolApproval, ChatMessage, ChatPendingChoice } from "../../../shared/types";

/**
 * Everything that waits for the User's answer, pinned above the composer in
 * the order it was asked (the User, 2026-12-13: «карточка с вопросом должна
 * быть закреплена внизу, а не теряться в таймлайне», «Всё, что ждёт
 * ответа»): a member's question or permission card, a choice card, and an
 * urgent alert whose Got it is not pressed yet. While a card is pinned
 * nothing stands at its place in the timeline; once answered it is back
 * there, answered.
 */
export type ChatAwaitingItem =
  | { kind: "approval"; id: string; askedAt: string; approval: ChatAppToolApproval }
  | { kind: "choice"; id: string; askedAt: string; message: ChatMessage; choice: ChatPendingChoice }
  | { kind: "alert"; id: string; askedAt: string; message: ChatMessage; alert: UrgentAlertView };

export function chatAwaitingItems(messages: readonly ChatMessage[], pendingApprovals: readonly ChatAppToolApproval[]): ChatAwaitingItem[] {
  const items: ChatAwaitingItem[] = pendingApprovals.map((approval) => ({ kind: "approval", id: approval.id, askedAt: approval.createdAt, approval }));
  for (const message of messages) {
    const choice = message.metadata?.pendingChoice;
    if (choice && isWaitingChoice(message)) {
      items.push({ kind: "choice", id: `choice:${message.id}`, askedAt: choice.askedAt ?? message.createdAt, message, choice });
      continue;
    }
    const alert = urgentAlertOfMessage(message);
    if (alert && urgentAlertAwaitsGotIt(alert)) {
      items.push({ kind: "alert", id: `alert:${message.id}`, askedAt: message.createdAt, message, alert });
    }
  }
  return items.sort((left, right) => left.askedAt.localeCompare(right.askedAt));
}

/** Messages that are nothing but a pinned card, so no row of theirs stands in
 *  the timeline while it is pinned: a waiting urgent alert, and in the
 *  sessions view a member's waiting choice lifted onto the main timeline
 *  (`liftedCardIds`). The main session's own choice keeps its message there;
 *  only its card is pinned. */
export function chatPinnedRowIds(items: readonly ChatAwaitingItem[], liftedCardIds: ReadonlySet<string> | undefined): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind === "alert") ids.add(item.message.id);
    if (item.kind === "choice" && liftedCardIds?.has(item.message.id)) ids.add(item.message.id);
  }
  return ids;
}
