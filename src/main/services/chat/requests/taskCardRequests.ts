import { decisionKey, isDecisionComment } from "../../../../shared/chatComments";
import { chatMessageAddressees } from "../../../../shared/mainSession";
import type { ChatAppToolApproval, ChatMessage, Conversation } from "../../../../shared/types";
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

/** The answer to a card of `participantId` that the server's `message` brings to it. */
export function taskCardAnswerTo(message: ChatMessage | undefined, participantId: string): CardOrigin & { cardId: string } | undefined {
  const notice = message && taskCardNoticeOf(message);
  return notice?.kind === "answer" && notice.participantId === participantId ? notice : undefined;
}

/** Whether the User's `message` answers in a paper the very question a card asks, asked by then. */
function answersInPaper(message: ChatMessage, card: ChatAppToolApproval): boolean {
  const paper = taskBlockOf(card)?.paper;
  return message.role === "user" && paper !== undefined && message.createdAt >= card.createdAt && (message.metadata?.comments ?? []).filter(isDecisionComment)
    .some(({ place }) => decisionKey(place) === decisionKey(paper) && place.question === paper.question && place.wording === paper.wording);
}

/** The cards `message` answers: a notice of the server names them; the User's
 *  own message to the member answers them in their papers, and the server
 *  closes them a moment later. With a later message she only changes an answer. */
function cardsAnsweredBy(conversation: Pick<Conversation, "messages">, message: ChatMessage, participantId: string, cards: readonly ChatAppToolApproval[]): ChatAppToolApproval[] {
  const notice = taskCardNoticeOf(message);
  if (notice) return notice.kind === "answer" && notice.participantId === participantId ? cards.filter(({ id }) => (notice.cardIds ?? [notice.cardId]).includes(id)) : [];
  if (message.role !== "user" || !message.metadata?.comments?.length || !chatMessageAddressees(message).includes(participantId)) return [];
  return cards.filter((card) => answersInPaper(message, card) && conversation.messages.find((first) => answersInPaper(first, card))?.id === message.id);
}

/** The cards of `participantId`, or those of them that hold one request (`servedBy`). */
function cardsOf(conversation: Pick<Conversation, "metadata">, participantId: string, servedBy: (card: CardOrigin) => boolean = () => true): ChatAppToolApproval[] {
  return chatAppToolApprovals(conversation).filter((approval) => {
    const block = taskBlockOf(approval);
    return block?.participantId === participantId && servedBy(block);
  });
}

/** A card of `participantId` that `message` brings the answer to, whoever
 *  wrote it: the server, or the User, who answered in the paper a question
 *  its task asks with that card (shared/taskPapers.ts). */
export function taskCardAnsweredBy(conversation: Pick<Conversation, "messages" | "metadata">, message: ChatMessage | undefined, participantId: string): CardOrigin | undefined {
  if (!message) return undefined;
  return taskCardAnswerTo(message, participantId) ?? taskBlockOf(cardsAnsweredBy(conversation, message, participantId, cardsOf(conversation, participantId)).at(-1));
}

/** The reply that took an answer to a card of one request (`servedBy`), the
 *  last after `waiting`: her one message can answer cards of several requests
 *  of the member, and the reply to it is marked for one of them. */
export function replyToCardAnswer(conversation: Conversation, participantId: string, servedBy: (card: CardOrigin) => boolean, waiting: ChatMessage): ChatMessage | undefined {
  const cards = cardsOf(conversation, participantId, servedBy);
  const answers = new Set(conversation.messages.filter((message) => cardsAnsweredBy(conversation, message, participantId, cards).length > 0).map(({ id }) => id));
  return conversation.messages.slice(conversation.messages.indexOf(waiting) + 1).filter((message) => message.role === "participant" && message.participantId === participantId &&
    message.status !== "pending" && turnSourceIds(message).some((id) => answers.has(id))).at(-1);
}

/**
 * Whether a member's work on a request goes on with an answer to a card: one
 * waits, or one was answered and the member has not finished a turn with it.
 * `servedBy`: the request a card leads back to (requestAnswers).
 * `ending`: the reply being marked as its turn ends, saved as unfinished yet.
 */
export function goesOnWithTaskCards(conversation: Conversation, participantId: string, servedBy: (card: CardOrigin) => boolean, since: string, ending?: ChatMessage): boolean {
  const cards = cardsOf(conversation, participantId, servedBy);
  if (cards.length === 0) return false;
  const answers = conversation.messages.flatMap((message) => {
    const answered = cardsAnsweredBy(conversation, message, participantId, cards);
    return answered.length > 0 ? [{ id: message.id, answered }] : [];
  });
  // One waits, or is answered with its message a moment behind (the server writes it next).
  const waits = (card: ChatAppToolApproval): boolean => card.status === "pending" || (card.status === "approved" && card.updatedAt > since);
  if (cards.some((card) => waits(card) && !answers.some(({ answered }) => answered.includes(card)))) return true;
  const taken = new Set([
    ...(ending ? turnSourceIds(ending) : []),
    ...conversation.messages.filter((message) => message.role === "participant" && message.participantId === participantId && message.status !== "pending").flatMap(turnSourceIds)
  ]);
  return answers.some((answer) => !taken.has(answer.id));
}
