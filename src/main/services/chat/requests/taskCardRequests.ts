import type { ChatMessage, Conversation } from "../../../../shared/types";
import { taskBlockOf, taskCardNoticeOf, turnSourceIds } from "../../../../shared/taskCards";
import { chatAppToolApprovals } from "../approvals/approvalRecords";
import { runIdBase } from "../compaction/selfCompactionMarks";

/**
 * Which request a card that blocks a task holds (shared/taskCards.ts). A
 * member that blocks its task ends its turn; each answer starts it again on
 * the server, and the reply of the last of those turns is its answer to the
 * request, not the one that asked (requestAnswers: that one is interim).
 */

/** What says which request a card holds. */
interface CardOrigin {
  participantId: string;
  taskId: string;
  /** The run that raised it, when its own member did. */
  runId?: string;
}

/** The last request that gave the card's member that task; else what the run
 *  that raised it started from (a request that is no task of the board, whose
 *  member put its own task there). */
export function startOfTaskCard(conversation: Pick<Conversation, "messages">, card: CardOrigin): ChatMessage | undefined {
  const { messages } = conversation;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.metadata?.participantRequest?.items.some((item) => item.targetParticipantId === card.participantId && item.taskId === card.taskId)) return message;
  }
  if (!card.runId) return undefined;
  const run = runIdBase(card.runId);
  const reply = messages.find((message) => message.role === "participant" && message.participantId === card.participantId &&
    typeof message.metadata?.runId === "string" && runIdBase(message.metadata.runId) === run);
  return reply?.metadata?.sourceMessageId ? messages.find((message) => message.id === reply.metadata!.sourceMessageId) : undefined;
}

/** The answer to a card of `participantId` that `message` brings to it. */
export function taskCardAnswerTo(message: ChatMessage | undefined, participantId: string): CardOrigin & { cardId: string } | undefined {
  const notice = message && taskCardNoticeOf(message);
  return notice?.kind === "answer" && notice.participantId === participantId ? notice : undefined;
}

/**
 * Whether a member's work on a request goes on with an answer to a card: one
 * waits, or one was answered and the member has not finished a turn with it.
 * `servedBy`: the request a card leads back to (requestAnswers).
 * `ending`: the reply being marked as its turn ends, saved as unfinished yet.
 */
export function goesOnWithTaskCards(conversation: Conversation, participantId: string, servedBy: (card: CardOrigin) => boolean, since: string, ending?: ChatMessage): boolean {
  const cards = chatAppToolApprovals(conversation).flatMap((approval) => {
    const block = taskBlockOf(approval);
    return block?.participantId === participantId && servedBy(block) ? [approval] : [];
  });
  if (cards.length === 0) return false;
  if (cards.some((card) => card.status === "pending")) return true;
  const answers = conversation.messages.flatMap((message) => {
    const answer = taskCardAnswerTo(message, participantId);
    return answer && cards.some((card) => card.id === answer.cardId) ? [{ id: message.id, cardId: answer.cardId }] : [];
  });
  // Answered, its message a moment behind (the server writes it next).
  if (cards.some((card) => card.status === "approved" && card.updatedAt > since && !answers.some((answer) => answer.cardId === card.id))) return true;
  const taken = new Set([
    ...(ending ? turnSourceIds(ending) : []),
    ...conversation.messages.filter((message) => message.role === "participant" && message.participantId === participantId && message.status !== "pending").flatMap(turnSourceIds)
  ]);
  return answers.some((answer) => !taken.has(answer.id));
}
