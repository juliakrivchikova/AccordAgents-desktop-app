import { isWaitingChoice } from "../../../shared/chatActiveRuns";
import { isWaitingMentionApproval } from "../../../shared/mainSessionView";
import { cardTaskFilter } from "../../../shared/taskLive";
import type { ChatAppToolApproval, ChatMessage, Conversation } from "../../../shared/types";
import { chatAppToolApprovals } from "../chat/chat-app-tool-data";

/** A card the assignee of a task waits on the User for. */
export type TaskCard =
  | { kind: "message"; at: string; message: ChatMessage }
  | { kind: "approval"; at: string; approval: ChatAppToolApproval };

/** The assignee's cards that wait for the User, oldest first: its choices
 *  and mention questions, and its pending requests (questions, permissions).
 *  A card raised in its work on another of its tasks is that task's. */
export function taskCards(conversation: Pick<Conversation, "messages" | "metadata">, assigneeId: string, taskId: string): TaskCard[] {
  const ofTask = cardTaskFilter(conversation);
  const messages: TaskCard[] = conversation.messages
    .filter((message) => message.participantId === assigneeId && (isWaitingChoice(message) || isWaitingMentionApproval(message)) && ofTask.message(message, taskId))
    .map((message) => ({ kind: "message", at: message.createdAt, message }));
  const approvals: TaskCard[] = chatAppToolApprovals(conversation as Conversation)
    .filter((approval) => approval.status === "pending" && approval.requesterParticipantId === assigneeId && ofTask.approval(approval, taskId))
    .map((approval) => ({ kind: "approval", at: approval.createdAt, approval }));
  return [...messages, ...approvals].sort((left, right) => left.at.localeCompare(right.at));
}

export function taskCardKey(card: TaskCard): string {
  return card.kind === "message" ? card.message.id : card.approval.id;
}
