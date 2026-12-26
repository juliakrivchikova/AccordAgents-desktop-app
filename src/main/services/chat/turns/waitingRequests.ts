import { isRequestTo } from "../../../../shared/waitingMessages";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { updateParticipantRequestBatch } from "../requests/requestRecords";
import { takenBackLine } from "./takenBackMessages";
import type { ChatModules } from "../modules";

/**
 * A request that waits here for its member's turn (TurnQueue) says so on its
 * item (ChatParticipantRequestItem.waitsAsRunId): there is no reply to it
 * yet, and by the item every device shows it waiting in the member's session,
 * with Send now and × (shared waitingRequests), wherever the member runs.
 */

/** Whether a turn's trigger is a request made of its member (not a member's
 *  own turn going on, which a request's message can trigger too). */
export function mayWaitAsRequest(trigger: ChatMessage, participant: ChatParticipant, continuation: boolean | undefined): boolean {
  return !continuation && isRequestTo(trigger, participant.id);
}

/** The request waits from now, as the run given. */
export async function showWaitingRequest(
  chat: Pick<ChatModules, "store">, conversation: Conversation, participantId: string, requestMessageId: string, runId: string
): Promise<void> {
  await chat.store.withChatMutation(conversation, async () => {
    if (setWaitsAs(conversation, participantId, requestMessageId, runId)) chat.store.queueSnapshot(conversation);
  });
}

/** Within a mutation: these requests are in their member's turn now. */
export function requestsTaken(conversation: Conversation, participantId: string, requestMessageIds: readonly string[]): boolean {
  return requestMessageIds.map((id) => setWaitsAs(conversation, participantId, id, undefined)).some(Boolean);
}

function setWaitsAs(conversation: Conversation, participantId: string, requestMessageId: string, runId: string | undefined): boolean {
  const waitsAs = conversation.messages.find((message) => message.id === requestMessageId)?.metadata?.participantRequest?.items
    .find((item) => item.targetParticipantId === participantId);
  if (!waitsAs || waitsAs.waitsAsRunId === runId) return false;
  const updatedAt = new Date().toISOString();
  updateParticipantRequestBatch(conversation, requestMessageId, (batch) => ({
    ...batch,
    items: batch.items.map((item) => item.targetParticipantId === participantId ? { ...item, waitsAsRunId: runId, updatedAt } : item),
    updatedAt
  }));
  return true;
}

/** Taken back by the User (its ×) before its member took it: the member is
 *  given the request no more, and nothing says it was stopped (takenBackLine). */
export async function noteRequestTakenBack(
  chat: Pick<ChatModules, "store">, conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage
): Promise<void> {
  await chat.store.withChatMutation(conversation, async () => {
    conversation.messages.push(takenBackLine(participant.handle, { participantId: participant.id, messageId: trigger.id },
      { threadId: trigger.metadata?.threadId ?? trigger.id, chatThreadRootId: trigger.metadata?.chatThreadRootId }));
    conversation.updatedAt = new Date().toISOString();
    chat.store.queueSnapshot(conversation);
  });
}
