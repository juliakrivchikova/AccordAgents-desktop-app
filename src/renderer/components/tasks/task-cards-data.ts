import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { isWaitingMentionApproval } from "../../../shared/mainSessionView";
import type { ChatAppToolApproval, ChatMessage, Conversation } from "../../../shared/types";
import { chatAppToolApprovals } from "../chat/chat-app-tool-data";

/** A card the assignee of a task waits on the User for. */
export type TaskCard =
  | { kind: "message"; at: string; message: ChatMessage }
  | { kind: "approval"; at: string; approval: ChatAppToolApproval };

/** The assignee's cards that wait for the User, oldest first: its choices
 *  and mention questions, and its pending requests (questions, permissions). */
export function taskCards(conversation: Pick<Conversation, "messages" | "metadata">, assigneeId: string): TaskCard[] {
  const messages: TaskCard[] = conversation.messages
    .filter((message) => message.participantId === assigneeId && (isWaitingChoice(message) || isWaitingMentionApproval(message)))
    .map((message) => ({ kind: "message", at: message.createdAt, message }));
  const approvals: TaskCard[] = chatAppToolApprovals(conversation as Conversation)
    .filter((approval) => approval.status === "pending" && approval.requesterParticipantId === assigneeId)
    .map((approval) => ({ kind: "approval", at: approval.createdAt, approval }));
  return [...messages, ...approvals].sort((left, right) => left.at.localeCompare(right.at));
}

export function taskCardKey(card: TaskCard): string {
  return card.kind === "message" ? card.message.id : card.approval.id;
}
