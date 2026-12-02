import type { ChatMessage, ChatParticipant, ChatParticipantRequestStatus, Conversation } from "../../../../shared/types";
import { hasPendingPermissionApprovalForParticipantTurn } from "../approvals/approvalRecords";
import { PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION, PARTICIPANT_REQUEST_STOPPED_BY_USER } from "../constants";
import { rollupParticipantRequestStatus, updateParticipantRequestBatch } from "./requestRecords";
import type { ChatModules } from "../modules";

const JOINED_TURN_LOOK_AGAIN_MS = 2_000;

/** The replies that may go on from a member's reply of run `runId` (one
 *  that ended as a turn that goes on, turnContinues): those of messages
 *  delivered while that run's turn ran (ChatMessageMetadata.continuesRunIds),
 *  in the order they were asked. */
function turnContinuationsOf(conversation: Conversation, participantId: string, runId: string): ChatMessage[] {
  return conversation.messages.filter((message) => message.role === "participant" && message.participantId === participantId &&
    message.metadata?.continuesRunIds?.includes(runId) === true);
}

/** The reply a member's turn went on in after its reply of run `runId`: the
 *  first that did not fail (one that failed before its message reached the
 *  CLI never joined the turn); the first, when every one failed. */
export function turnContinuationOf(conversation: Conversation, participantId: string, runId: string): ChatMessage | undefined {
  const candidates = turnContinuationsOf(conversation, participantId, runId);
  return candidates.find((message) => message.status !== "error") ?? candidates[0];
}

/** Whether a reply ended its part of a turn that goes on in another reply. */
export function continuesTurn(reply: ChatMessage | undefined): boolean {
  return reply?.status === "done" && reply.metadata?.turnContinues === true;
}

function settled(message: ChatMessage): boolean {
  return message.status !== "pending" && !message.metadata?.serverPlaceholder;
}

/**
 * A request's answer when its member's turn went on in the reply of a message
 * delivered now (the User's Send now, a request delivered now). In the CLI a
 * message typed mid-turn stops nothing and the turn ends with one answer, so
 * the request follows the turn through each reply it went on in to the one
 * that ended it, waiting while that runs. It stops following when the
 * request is stopped (`stopped`), or when no reply goes on from a part and
 * the member runs nothing else (`ownRunId`, the request's own run, aside):
 * the reply it returns then still goes on, and the request ends interrupted.
 */
export async function answerThroughJoinedTurn(
  chat: Pick<ChatModules, "activeRuns" | "serverTurns" | "store">,
  conversationId: string,
  participantId: string,
  first: ChatMessage,
  ownRunId: string,
  signal: AbortSignal | undefined
): Promise<{ reply: ChatMessage; earlier: ChatMessage[]; stopped?: true }> {
  const earlier: ChatMessage[] = [];
  // The last part known to go on; its continuation is decided anew on every
  // look, since one of several candidates may fail before it starts.
  let base = first;
  let conversation = await chat.store.requireChat(conversationId);
  // Nothing claims a part yet and the member runs nothing: looked at once
  // more, since the reply that goes on from it may still be on its way from
  // the device that ran it.
  let lookedAgain = false;
  for (;;) {
    const current = conversation.messages.find((message) => message.id === base.id) ?? base;
    if (signal?.aborted) return { reply: current, earlier, stopped: true };
    if (settled(current) && !continuesTurn(current)) return { reply: current, earlier };
    if (settled(current) && current.metadata?.runId) {
      const next = turnContinuationOf(conversation, participantId, current.metadata.runId);
      if (next && settled(next)) {
        earlier.push(current);
        base = next;
        continue;
      }
      if (!next) {
        const memberRuns = chat.activeRuns.activeParticipantRuns()
          .some((run) => run.conversationId === conversationId && run.participantId === participantId && run.runId !== ownRunId) ||
          [...chat.serverTurns.serverTurnStates.values()].some((turn) => turn.conversationId === conversationId && turn.participantId === participantId &&
            (turn.state === "requested" || turn.state === "claimed"));
        if (!memberRuns && lookedAgain) return { reply: current, earlier };
        lookedAgain = !memberRuns;
      }
    }
    const saved = await chat.store.nextChatSave(conversationId, JOINED_TURN_LOOK_AGAIN_MS, signal);
    conversation = saved ?? chat.store.lastSavedSnapshots.get(conversationId)?.snapshot ?? await chat.store.requireChat(conversationId);
  }
}

/** How a request's target ended once the turn it was joined in ended: as
 *  that turn's last reply did (answered, failed, stopped), or interrupted
 *  when nothing went on from it. A permission card raised in the turn it
 *  went on in holds the item as one raised in its own turn does. */
export async function settleJoinedTurnItem(
  chat: Pick<ChatModules, "appQuit" | "store">,
  conversation: Conversation,
  requestMessageId: string,
  batchId: string,
  target: ChatParticipant,
  { reply, earlier, stopped: requestStopped }: { reply: ChatMessage; earlier: readonly ChatMessage[]; stopped?: true }
): Promise<void> {
  await chat.store.withChatMutation(conversation, async () => {
    const now = new Date().toISOString();
    // A card raised in the turn it went on in belongs to that turn's own
    // message and request batch.
    const askedAs = reply.metadata?.sourceMessageId;
    const onPermissionCard = !requestStopped && Boolean(askedAs) &&
      hasPendingPermissionApprovalForParticipantTurn(conversation, target, askedAs!, reply.metadata?.participantRequestBatchId);
    const cut = !requestStopped && continuesTurn(reply);
    const stopped = requestStopped === true || reply.metadata?.terminalReason === "user-stopped";
    const interrupted = stopped && chat.appQuit.endsByQuit(reply.metadata?.runId);
    const marked = conversation.messages.find((message) => message.id === reply.id)?.metadata?.requestAnswer ?? reply.metadata?.requestAnswer;
    // Only a mark for this very request holds it: one the turn left for the
    // message it went on in settles that message's request, not this one.
    const waitsOnOwnQuestions = !cut && !stopped && reply.status !== "error" && marked?.state === "interim" && marked.requestMessageId === requestMessageId;
    const status: ChatParticipantRequestStatus = onPermissionCard || waitsOnOwnQuestions ? "running"
      : cut || stopped ? "interrupted" : reply.status === "error" ? "failed" : "answered";
    const error = status === "interrupted"
      ? cut ? PARTICIPANT_REQUEST_CUT_BY_SEND_NOW : interrupted ? PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION : PARTICIPANT_REQUEST_STOPPED_BY_USER
      : status === "failed" ? reply.content : undefined;
    updateParticipantRequestBatch(conversation, requestMessageId, (current) => {
      if (current.id !== batchId) return current;
      const items = current.items.map((candidate) => candidate.targetParticipantId === target.id
        ? {
            ...candidate,
            status,
            replyMessageId: reply.id,
            ...(earlier.length > 0 ? { earlierReplyMessageIds: earlier.map((message) => message.id) } : {}),
            error,
            updatedAt: now
          }
        : candidate);
      return { ...current, items, status: rollupParticipantRequestStatus(items), updatedAt: now };
    });
    chat.store.queueSnapshot(conversation);
  });
}
