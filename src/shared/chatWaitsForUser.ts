import { activeRunSummaryForConversation, isPendingReply } from "./chatActiveRuns";
import { sessionsMembersWaitingSince, type SessionsWaitingApproval } from "./mainSessionView";
import type { Conversation } from "./types";

/** Whether the work going on in a chat is all held up by the User (the User,
 *  2026-12-03: «работа встала на вопросе, а на чате индикатор будто он
 *  работает»): some member's work is live (a run here, or a reply not ended,
 *  as a machine member's turn is), and every member doing it waits for her
 *  answer on a card that stops its turn: its CLI's question, permission or
 *  plan approval, a sign-in, app_chat_ask_user, as the members panel says
 *  "Waiting for you" (sessionsMembersWaitingSince). The chat list then marks
 *  the chat as waiting for her answer instead of working, until she answers.
 *  A member that works on beside one that waits keeps the chat working, the
 *  spinner first (the User, 2026-11-15); so does a run nobody is named for.
 *  `approvals`: the cards to read, the chat's own pending approvals unless
 *  given (the phone's list reads her server's cards for them). */
export function chatWorkWaitsForUser(
  conversation: Pick<Conversation, "metadata" | "messages">,
  approvals?: readonly SessionsWaitingApproval[]
): boolean {
  const runs = activeRunSummaryForConversation(conversation);
  if (runs.unresolvedRunIds.length > 0) return false;
  const working = new Set(runs.participantIds);
  for (const message of conversation.messages) {
    if (isPendingReply(message) && message.participantId) working.add(message.participantId);
  }
  if (working.size === 0) return false;
  const own = conversation.metadata.pendingAppToolApprovals;
  const waiting = sessionsMembersWaitingSince(
    conversation.messages,
    approvals ?? (Array.isArray(own) ? own : undefined),
    new Set(runs.runIds)
  );
  for (const participantId of working) {
    if (!waiting.has(participantId)) return false;
  }
  return true;
}
