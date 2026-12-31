import type { ChatMessage, Conversation } from "../../../../shared/types";
import type { ChatAppMcpActor } from "../types";

/** The reply an actor's turn is writing in this chat (`pendingMessageId`: the
 *  one its run is known by); none once the turn has ended. */
export function runningReplyOf(
  conversation: Pick<Conversation, "messages">,
  actor: Pick<ChatAppMcpActor, "participantId" | "runId">,
  pendingMessageId: string | undefined
): { message: ChatMessage; sequence: number } | undefined {
  if (!actor.runId) return undefined;
  let sequence = -1;
  for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
    const message = conversation.messages[index];
    if (message.role !== "participant" || message.status !== "pending" || message.participantId !== actor.participantId ||
      message.metadata?.runId !== actor.runId || message.metadata?.serverPlaceholder) {
      continue;
    }
    if (sequence < 0) sequence = index;
    if (!pendingMessageId || message.id === pendingMessageId) {
      sequence = index;
      break;
    }
  }
  return sequence < 0 ? undefined : { message: conversation.messages[sequence], sequence };
}
