import { activeRunSummaryForConversation, isPendingReply } from "./chatActiveRuns";
import { sessionsMembersWaitingSince, type SessionsWaitingApproval } from "./mainSessionView";
import type { ChatMessage, Conversation } from "./types";

/** Whether the work going on in a chat is all held up by the User (the User,
 *  2026-12-03: «работа встала на вопросе, а на чате индикатор будто он
 *  работает»): some member's work is live (a run here, or a reply not ended,
 *  as a machine member's turn is), and every member doing it waits for her
 *  answer on a card that stops its turn: its CLI's question, permission or
 *  plan approval, a sign-in, app_chat_ask_user, as the members panel says
 *  "Waiting for you" (sessionsMembersWaitingSince). A member whose turn waits
 *  in its call for members it asked is held as long as they are (the User,
 *  2026-12-07: a member waited for the main session's answer while the main
 *  session asked her, and the chat showed as working). The chat list then
 *  marks the chat as waiting for her answer instead of working, until she
 *  answers. A member that works on beside one that waits keeps the chat
 *  working, the spinner first (the User, 2026-11-15); so does a run nobody is
 *  named for. `approvals`: the cards to read, the chat's own pending
 *  approvals unless given (the phone's list reads her server's cards for
 *  them). */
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
  const held = new Set(sessionsMembersWaitingSince(
    conversation.messages,
    approvals ?? (Array.isArray(own) ? own : undefined),
    new Set(runs.runIds)
  ).keys());
  // Its live runs count the run of a reply not ended (a machine member's
  // turn, a copy of the chat that keeps no runs) too.
  const inCall = membersWaitingInCall(conversation.messages, runs.runIdsByParticipantId);
  for (let grew = true; grew;) {
    grew = false;
    for (const [participantId, on] of inCall) {
      if (held.has(participantId) || ![...on].every((id) => held.has(id))) continue;
      held.add(participantId);
      grew = true;
    }
  }
  for (const participantId of working) {
    if (!held.has(participantId)) return false;
  }
  return true;
}

/** Whom each member's live turn waits for inside its own call: the members
 *  still at its requests asked to answer within that call
 *  (app_chat_request_participants with resumeRequester false) while the call
 *  waits. A member asked but waiting for her approval to start does not hold
 *  the call (it returns at once), so it is not listed. */
export function membersWaitingInCall(
  messages: readonly Pick<ChatMessage, "metadata">[],
  liveRunIdsByParticipant: ReadonlyMap<string, readonly string[]>
): Map<string, Set<string>> {
  const waits = new Map<string, Set<string>>();
  for (const message of messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch || batch.resumeRequester !== false || batch.completedInToolCall || batch.inlineWaitEndedAt || batch.requesterResumeEnded) continue;
    const requester = batch.requesterParticipantId;
    if (!batch.requesterRunId || !liveRunIdsByParticipant.get(requester)?.includes(batch.requesterRunId)) continue;
    for (const item of batch.items ?? []) {
      if (item.status !== "running") continue;
      const on = waits.get(requester) ?? new Set<string>();
      on.add(item.targetParticipantId);
      waits.set(requester, on);
    }
  }
  return waits;
}
