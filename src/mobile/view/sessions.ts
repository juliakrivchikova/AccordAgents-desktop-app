import type { ChatMessage, ChatParticipantRequestItem } from "../../shared/types";

/**
 * Tasks as they stand now. A message above the newest page is not read again,
 * so the task it gave would run for ever: the member's own answer to it is
 * newer and says how it ended. Not while the member waits for her, nor while
 * that answer waits for requests of its own: a later one ends the task.
 */
export const withTaskEnds = (messages: readonly ChatMessage[], waiting: ReadonlySet<string>): ChatMessage[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const answers = new Map(messages.filter((message) => message.role === "participant" && !message.metadata?.participantRequest)
    .map((message) => [`${message.metadata?.sourceMessageId} ${message.participantId}`, message]));
  const asItStands = (item: ChatParticipantRequestItem, requestId: string): ChatParticipantRequestItem => {
    if (item.status !== "running" || waiting.has(item.targetParticipantId)) return item;
    const answer = byId.get(item.replyMessageId ?? "") ?? answers.get(`${requestId} ${item.targetParticipantId}`);
    if (!answer || answer.status === "pending" || answer.metadata?.requestAnswer?.state === "interim") return item;
    if (answer.status === "error") return { ...item, status: answer.metadata?.terminalReason === "user-stopped" ? "interrupted" : "failed" };
    return { ...item, status: "answered", replyMessageId: answer.id };
  };
  return messages.map((message) => {
    const batch = message.metadata?.participantRequest;
    return batch ? { ...message, metadata: { ...message.metadata, participantRequest: { ...batch, items: batch.items.map((item) => asItStands(item, message.id)) } } } : message;
  });
};
