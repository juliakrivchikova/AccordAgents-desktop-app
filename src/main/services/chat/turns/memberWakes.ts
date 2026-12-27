import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { emitChatRunFailure } from "./replyMessages";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

type SerializedTurn = Parameters<ChatModules["turnQueue"]["runParticipantTurnSerialized"]>[6];

export interface MemberWakeTurn extends Pick<SerializedTurn,
  "chainRootId" | "continuation" | "extraPromptContextMessageIds" | "onPlaced" | "ownServerTurn" | "participantRequestBatchId" | "participantRequestDepth" | "writeGate"> {
  runId?: string;
}

/** A turn of a member the app starts on its own (the main session's when a
 *  task's grace ended or a member waits on a card; any member's that goes on
 *  after a restart): its next turn in line, its replies posted and the
 *  requests they make started; a failure is said unless it was stopped or the
 *  app quits. `turn`: the run's id, and how the turn differs from a wake's. */
export async function runMemberWake(
  chat: Pick<ChatModules, "activeRuns" | "appQuit" | "participantRequests" | "pendingReplies" | "store" | "turnQueue">,
  deps: Pick<ChatDependencies, "onReviewProgress">,
  conversation: Conversation,
  member: ChatParticipant,
  trigger: ChatMessage,
  turn: MemberWakeTurn = {}
): Promise<void> {
  const { runId = randomUUID(), ...options } = turn;
  const controller = new AbortController();
  chat.activeRuns.registerTargetRun(runId, controller, { conversationId: conversation.id, participantId: member.id, participantHandle: member.handle });
  let begun = false;
  try {
    await chat.activeRuns.beginChatRun(conversation, runId, [member.id]);
    begun = true;
    const replies = await chat.turnQueue.runParticipantTurnSerialized(conversation, member, trigger, runId, controller.signal, deps.onReviewProgress, {
      continuation: true,
      ...options,
      warnings: []
    });
    if (replies.length === 0) return;
    const toRun = await chat.store.withChatMutation(conversation, async () => {
      const deferred = await chat.pendingReplies.appendParticipantTurnMessages(conversation, member, replies);
      conversation.updatedAt = new Date().toISOString();
      chat.store.queueSnapshot(conversation);
      return deferred;
    });
    chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, toRun);
  } catch (error) {
    if (!controller.signal.aborted && !chat.appQuit.quitting) emitChatRunFailure(runId, deps.onReviewProgress, error);
    throw error;
  } finally {
    if (begun) await chat.activeRuns.endChatRun(conversation, runId);
    chat.activeRuns.unregisterTargetRun(runId, controller);
  }
}
