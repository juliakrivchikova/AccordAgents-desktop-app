import type { ChatMessage } from "./types";

/**
 * A message of the User's its member has not taken yet, in the sessions view
 * (the User, 2026-11-25: "as Claude does: send it, force it, or just wait
 * until the agent takes it itself", no "Queued" rows): the reply it will get
 * has no row, and the message itself says what can be done with it.
 */
export interface WaitingMessage {
  participantId: string;
  /** The run it waits as: taking the message back stops it. */
  runId: string;
  /** The member's reply being written now. Sending the message now stops it,
   *  as the CLI's own send-now interrupts the step it is in, and the member
   *  takes what waits next. Undefined when the member waits for something
   *  else (a compaction). */
  behind?: { runId: string; messageId?: string };
}

type WaitingSource = Pick<ChatMessage, "id" | "role" | "status" | "participantId" | "metadata">;

/** A reply that has not started: its member still answers something else. */
export function isWaitingReply(message: WaitingSource): boolean {
  return message.role === "participant" && message.status === "pending" &&
    Boolean(message.metadata?.queuedBehind || message.metadata?.turnQueued);
}

/** A reply that ended before its turn began because the User took its
 *  message back while it waited (endQueuedReply): the message left the queue,
 *  nothing was stopped (the User, 2026-12-07: "просто убрать его из очереди",
 *  never "Stopped by user"); no timeline shows it (hiddenFromTimeline). A
 *  reply stopped otherwise before it began keeps its "stopped" and may carry
 *  the takenBack mark only (its message is not given to later turns). */
export function isTakenBackReply(message: Pick<ChatMessage, "role" | "metadata">): boolean {
  return message.role === "participant" && Boolean(message.metadata?.takenBack) && message.metadata?.hiddenFromTimeline === true;
}

/** Whether some member is writing a reply now. One only waiting in the queue
 *  is not (the composer's status line stays then: a compaction it waits
 *  behind says "Compacting.", as the CLI's spinner does). */
export function hasReplyBeingWritten(messages: readonly WaitingSource[]): boolean {
  return messages.some((message) => message.role === "participant" && message.status === "pending" && !isWaitingReply(message));
}

/** The reply a member is writing now (its first one started). */
export function runningReplyOf<T extends WaitingSource>(messages: readonly T[], participantId: string): T | undefined {
  return messages.find((message) => message.role === "participant" && message.status === "pending" && message.participantId === participantId &&
    Boolean(message.metadata?.runId) && !isWaitingReply(message));
}

/** A message the User can take back from a member while it waits (its ×):
 *  hers, a scheduled task's post, or a task's notice to that member. A task's
 *  notice (a comment, a move) waits as the User's message does: a member that
 *  cannot take it mid-turn takes it after its running turn, unless she sends
 *  it now. What another member asked waits without a line: its task says so. */
export function isTakeableMessage(message: Pick<ChatMessage, "role" | "metadata">, participantId: string): boolean {
  return message.role === "user" || message.role === "script" ||
    (message.role === "system" && message.metadata?.taskNotice?.participantId === participantId);
}

/** The User's messages (and a scheduled task's posts, a task's notices) one member has not
 *  taken yet, by the message's id (a message to several members waits in each
 *  one's session on its own; isTakeableMessage). */
export function waitingMessages(messages: readonly WaitingSource[], participantId: string): ReadonlyMap<string, WaitingMessage> {
  const waiting = new Map<string, WaitingMessage>();
  const replies = messages.filter((message) => message.participantId === participantId && isWaitingReply(message));
  if (replies.length === 0) return waiting;
  const asked = new Set(messages.filter((message) => isTakeableMessage(message, participantId)).map((message) => message.id));
  const running = runningReplyOf(messages, participantId);
  for (const { metadata } of replies) {
    if (!metadata?.runId || !metadata.sourceMessageId || !asked.has(metadata.sourceMessageId)) continue;
    waiting.set(metadata.sourceMessageId, {
      participantId,
      runId: metadata.runId,
      ...(running ? { behind: { runId: running.metadata!.runId!, ...(running.metadata!.sourceMessageId ? { messageId: running.metadata!.sourceMessageId } : {}) } } : {})
    });
  }
  return waiting;
}

/** Every member's waiting messages, by the message's id, in the order of the
 *  members' waiting replies: a message to several members waits in each one's
 *  session on its own, and the main timeline keeps under the message what can
 *  be done for each one that has not taken it yet, wherever the message
 *  stands (the User via @main, 2026-12-13: no row of its own for a waiting
 *  reply, the controls stay with the message, with who has not taken it). */
export function waitingMessagesOfAll(messages: readonly WaitingSource[]): ReadonlyMap<string, readonly WaitingMessage[]> {
  const all = new Map<string, WaitingMessage[]>();
  const members: string[] = [];
  for (const message of messages) {
    if (message.participantId && isWaitingReply(message) && !members.includes(message.participantId)) members.push(message.participantId);
  }
  for (const participantId of members) {
    for (const [messageId, waiting] of waitingMessages(messages, participantId)) {
      all.set(messageId, [...(all.get(messageId) ?? []), waiting]);
    }
  }
  return all;
}
