import { isPendingReply } from "./chatActiveRuns";
import { isReplyTo, overRunningReplies, timelinePlacedAt } from "./timelineBottom";
import type { ChatMessage, ChatParticipantRequestItem } from "./types";
import { isTakenBackReply, isWaitingReply } from "./waitingMessages";

const OPEN_REQUEST: ReadonlySet<ChatParticipantRequestItem["status"]> = new Set(["pending_approval", "running", "resuming_requester"]);

/** A reply that ended for its member's own compaction, after which its member goes on. */
export function isGoingOnCompacted({ metadata }: Pick<ChatMessage, "metadata">): boolean {
  return metadata?.selfCompaction?.state === "card" || metadata?.selfCompaction?.state === "waiting";
}

/**
 * Whether a request of a member's calls it again with the answers: while one
 * is open, and once they are in, until the turn they start is in the chat. A
 * later reply of the member's (`wrote`) says that no such turn came.
 */
function willResumeRequester({ metadata }: ChatMessage, wrote: boolean): boolean {
  const batch = metadata?.participantRequest;
  if (!batch?.resumeRequester || batch.requesterResumeEnded || batch.autoResumeMessageId) return false;
  return batch.items.some(({ status }) => OPEN_REQUEST.has(status) || (!wrote && (status === "answered" || status === "failed")));
}

/** Whether a reply's turn goes on in the next one: her message joined it, also while the reply is not marked so yet. */
function goesOnInNext({ status, metadata }: ChatMessage, next: ChatMessage): boolean {
  return Boolean(metadata?.turnContinues || (status === "pending" && metadata?.runId && next.metadata?.continuesRunIds?.includes(metadata.runId)));
}

/**
 * Whether an Accord that has no document yet still goes on: its facilitator
 * works on the launch or has it in its queue, or is to be called on it again
 * (its request's answers, a card for the User, its own compaction). Its
 * replies to the launch are in the launch's thread, on every device; what it
 * does after a message joined that turn is in that message's thread. Once
 * none of that holds (its turn ended, failed or was stopped, it left the
 * chat) or it never replied (a copied or imported chat, a turn that never
 * began) the launch is over, or it would be listed as running for ever.
 * `waitingForUser`: the members her cards hold up, and since when
 * (sessionsMembersWaitingSince).
 */
export function accordLaunchGoesOn(
  launchId: string,
  messages: readonly ChatMessage[],
  members: ReadonlyArray<{ id: string }>,
  waitingForUser: Pick<ReadonlyMap<string, string>, "get">
): boolean {
  const first = messages.findIndex(({ role, metadata }) => role === "participant" && metadata?.sourceMessageId === launchId);
  const lead = messages[first]?.participantId;
  if (!lead || !members.some(({ id }) => id === lead)) return false;
  const all = messages.slice(first).filter(({ role, participantId }) => role === "participant" && participantId === lead);
  // Its answers alone. One that waits in its queue has no turn yet.
  const answers = all.filter((message) => isReplyTo(message) && !isWaitingReply(message) && !isTakenBackReply(message));
  const newest = all.indexOf(answers.at(-1)!);
  // As its turns took them: one made first can have waited longer.
  const replies = [...answers].sort((left, right) => timelinePlacedAt(left).localeCompare(timelinePlacedAt(right)));
  const threads = new Set<string | undefined>([launchId]);
  const isOfLaunch = ({ metadata }: ChatMessage): boolean => threads.has(metadata?.threadId);
  replies.slice(1).forEach((next, index) => {
    if (isOfLaunch(replies[index]!) && goesOnInNext(replies[index]!, next)) threads.add(next.metadata?.threadId);
  });
  const own = all.filter(isOfLaunch);
  const over = overRunningReplies(messages);
  const last = replies.filter(isOfLaunch).at(-1);
  const waitsSince = waitingForUser.get(lead);
  return own.some((message) => (isPendingReply(message) && !over.has(message.id)) || willResumeRequester(message, all.indexOf(message) < newest)) ||
    (last !== undefined && (isGoingOnCompacted(last) ||
      // Asked in this turn, not before the launch or in a later turn of other work. Its card outlives a Stop of hers, the turn does not.
      (waitsSince !== undefined && !(waitsSince && waitsSince < messages[first]!.createdAt) && last === replies.at(-1) && last.metadata?.terminalReason !== "user-stopped")));
}
