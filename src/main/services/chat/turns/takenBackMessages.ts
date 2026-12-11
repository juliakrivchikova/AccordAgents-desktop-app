import type { ChatMessage, ChatMessageMetadata } from "../../../../shared/types";
import { createChatMessage } from "../store/messages";

/**
 * The User takes a message back while it waits behind its member's turn (the
 * × on it, desktop and phone): as in the member's own CLI, where a message
 * taken out of the queue is never read, no turn after it is given that
 * message as chat it has not seen. It stays in the chat as she wrote it.
 * Stopping the member itself (composer Stop, member Stop, Stop all,
 * app_chat_stop_participant) cancels waiting runs without taking their
 * messages back, so later turns still see them.
 */

/** The mark of a reply that is ending before its turn began. */
export function takenBackMark(reply: ChatMessage): Pick<ChatMessageMetadata, "takenBack"> | undefined {
  const { queuedBehind, turnQueued, sourceMessageId } = reply.metadata ?? {};
  return (queuedBehind || turnQueued) && reply.participantId && sourceMessageId
    ? { takenBack: { participantId: reply.participantId, messageId: sourceMessageId } }
    : undefined;
}

/** The line a message taken back before its member took it leaves: hidden
 *  (it left the queue and nothing else, the User, 2026-12-07: "просто убрать
 *  его из очереди", never "Stopped by user"), kept for its mark
 *  (takenBackMessageIds). */
export function takenBackLine(
  handle: string,
  takenBack: NonNullable<ChatMessageMetadata["takenBack"]>,
  thread: Pick<ChatMessageMetadata, "threadId" | "parentMessageId" | "chatThreadRootId">
): ChatMessage {
  return createChatMessage("system", `A message to @${handle} was taken back before @${handle} took it.`, undefined,
    { ...thread, takenBack, hiddenFromTimeline: true });
}

/** Whether a message's taken-back line is in the chat already. */
export function hasTakenBackLine(messages: readonly ChatMessage[], participantId: string, messageId: string): boolean {
  return messages.some((item) => item.role === "system" && item.metadata?.takenBack?.participantId === participantId && item.metadata.takenBack.messageId === messageId);
}

/** A reply ending before its CLI started it is not left queued. `how`:
 *  "taken-back", the User took its message back while it waited (its ×:
 *  ActiveRuns.takenBackRunIds), so it shows nowhere (isTakenBackReply);
 *  "stopped", its run was stopped otherwise (not by a member Stop, the
 *  archive or a quit): its "stopped" shows, and its message is not given to
 *  later turns either (takenBackMark); "ended", it only ends (member Stop,
 *  archive, quit, or Send now) without marking its message taken back.
 *  Applied before the reply is stored: a finished reply's queue marks are
 *  dropped as it is merged. */
export function endQueuedReply(reply: ChatMessage, how: "taken-back" | "stopped" | "ended"): void {
  if (!reply.metadata?.queuedBehind && !reply.metadata?.turnQueued) return;
  const mark = how === "ended" ? undefined : takenBackMark(reply);
  const { queuedBehind: _queuedBehind, turnQueued: _turnQueued, ...metadata } = reply.metadata;
  reply.metadata = { ...metadata, ...mark, ...(mark && how === "taken-back" ? { hiddenFromTimeline: true } : {}) };
}

/** The messages this member is not given: taken back from it, or from
 *  everyone they were for. */
export function takenBackMessageIds(messages: readonly ChatMessage[], participantId: string): ReadonlySet<string> {
  const takenBack = new Set<string>();
  const mine = new Set<string>();
  const taken = new Set<string>();
  for (const message of messages) {
    const mark = message.metadata?.takenBack;
    if (mark) {
      takenBack.add(mark.messageId);
      if (mark.participantId === participantId) mine.add(mark.messageId);
    }
  }
  if (takenBack.size === 0) return takenBack;
  for (const message of messages) {
    const source = message.metadata?.sourceMessageId;
    if (message.role === "participant" && source && !message.metadata?.takenBack) taken.add(source);
  }
  return new Set([...takenBack].filter((id) => mine.has(id) || !taken.has(id)));
}
