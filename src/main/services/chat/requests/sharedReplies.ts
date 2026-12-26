import type { ChatMessage, ChatParticipantRequestBatch, Conversation } from "../../../../shared/types";
import { delegationTurnGroup } from "./delegationGroups";
import { continuesTurn, turnContinuationOf } from "./joinedTurns";
import { isOpenParticipantRequestStatus, participantRequestBatchRequesterDepth, participantRequestHasUnfinishedItems } from "./requestRecords";

/**
 * One reply of a member may answer several requests of the same requester:
 * they waited for it and went out in one turn (answeredWith), or one was
 * delivered into the turn that worked on another (joinedTurns). They come
 * back to the requester together, in one turn, not in a turn for each with
 * the reply it has read already.
 */

export interface AnsweredRequest { message: ChatMessage; batch: ChatParticipantRequestBatch }

export interface SharedReplies {
  /** The requests to resume with these, in chat order. */
  group: AnsweredRequest[];
  /** Another request with the same reply is about to be written ended (its
   *  run follows the turn to that reply, answerThroughJoinedTurn), and comes
   *  back with these. */
  ending?: true;
  /** The requester's turn still running that asked another request with the
   *  same reply: these wait for its end, and come back with that one. */
  askedIn?: string;
}

/** `resumable` leaves out the requests this device does not resume (another
 *  device's, one being resumed); `askingTurn`: the running turn that asked it. */
export function requestsOfTheSameReply(
  conversation: Conversation,
  own: AnsweredRequest[],
  resumable: (entry: AnsweredRequest) => boolean,
  askingTurn: (entry: AnsweredRequest) => string | undefined
): SharedReplies {
  const { requesterParticipantId, servesRequestId } = own[0]!.batch;
  const ownIds = new Set(own.map((entry) => entry.message.id));
  const replies = new Map(own.flatMap((entry) => entry.batch.items.flatMap((item) => {
    const reply = item.replyMessageId ? conversation.messages.find((message) => message.id === item.replyMessageId) : undefined;
    return reply ? [[reply.id, reply] as const] : [];
  })));
  if (replies.size === 0) return { group: own };
  const joined = new Map<string, AnsweredRequest>();
  let ending: true | undefined;
  let askedIn: string | undefined;
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch || ownIds.has(message.id) || joined.has(message.id) || batch.requesterParticipantId !== requesterParticipantId ||
      batch.servesRequestId !== servesRequestId || batch.source !== own[0]!.batch.source || !batch.resumeRequester ||
      batch.completedInToolCall || batch.requesterResumeEnded || batch.autoResumeMessageId || !resumable({ message, batch })) continue;
    if (batch.items.some((item) => isOpenParticipantRequestStatus(item.status) && [...replies.values()].some((reply) =>
      reply.participantId === item.targetParticipantId && endsRequestWith(conversation, message, item.replyMessageId, reply)))) {
      ending = true;
      continue;
    }
    if (!batch.items.some((item) => item.replyMessageId && replies.has(item.replyMessageId))) continue;
    const turnThatAsks = askingTurn({ message, batch });
    if (turnThatAsks) {
      askedIn = turnThatAsks;
      continue;
    }
    // The tasks of one turn come back together: with this one once all have ended.
    const turn = delegationTurnGroup(conversation, message, batch);
    if (turn.some((entry) => participantRequestHasUnfinishedItems(entry.batch))) continue;
    for (const entry of turn) if (!ownIds.has(entry.message.id)) joined.set(entry.message.id, entry);
  }
  if (joined.size === 0) return { group: own, ending, askedIn };
  const all = new Set([...ownIds, ...joined.keys()]);
  return {
    group: conversation.messages.flatMap((message) => all.has(message.id) && message.metadata?.participantRequest ? [{ message, batch: message.metadata.participantRequest }] : []),
    ending,
    askedIn
  };
}

/** Whether the member's turn on an open request ended with this reply: its
 *  own, or the one that turn went on in. Not one whose turn is still to go
 *  on (its own requests, a compaction of its context). */
function endsRequestWith(conversation: Conversation, request: ChatMessage, partId: string | undefined, reply: ChatMessage): boolean {
  if (reply.metadata?.requestAnswer?.state === "interim" || reply.metadata?.selfCompaction) return false;
  if (reply.metadata?.sourceMessageId === request.id) return true;
  let part = conversation.messages.find((message) => message.id === partId);
  for (let hops = 0; part && continuesTurn(part) && part.metadata?.runId && hops < 32; hops += 1) {
    part = turnContinuationOf(conversation, reply.participantId!, part.metadata.runId);
    if (part?.id === reply.id) return true;
  }
  return false;
}

/** The request whose chain goes on in the resume of several: the deepest,
 *  so asking on from it stays within its limit. */
export function deepestRequest(group: readonly AnsweredRequest[]): ChatParticipantRequestBatch {
  return group.reduce((deepest, entry) =>
    participantRequestBatchRequesterDepth(entry.batch) > participantRequestBatchRequesterDepth(deepest) ? entry.batch : deepest, group[0]!.batch);
}
