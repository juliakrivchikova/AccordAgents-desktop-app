import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { emitChatRunFailure } from "./replyMessages";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** A turn of the main session the app starts on its own (a task's grace
 *  ended, a member waits on a card): its next turn in line, its replies
 *  posted and the requests they make started; a failure is said unless it
 *  was stopped or the app quits. */
export async function runMainSessionWake(
  chat: Pick<ChatModules, "activeRuns" | "appQuit" | "participantRequests" | "pendingReplies" | "store" | "turnQueue">,
  deps: Pick<ChatDependencies, "onReviewProgress">,
  conversation: Conversation,
  main: ChatParticipant,
  trigger: ChatMessage
): Promise<void> {
  const runId = randomUUID();
  const controller = new AbortController();
  chat.activeRuns.registerTargetRun(runId, controller, { conversationId: conversation.id, participantId: main.id, participantHandle: main.handle });
  let begun = false;
  try {
    await chat.activeRuns.beginChatRun(conversation, runId, [main.id]);
    begun = true;
    const replies = await chat.turnQueue.runParticipantTurnSerialized(conversation, main, trigger, runId, controller.signal, deps.onReviewProgress, {
      continuation: true,
      warnings: []
    });
    if (replies.length === 0) return;
    const toRun = await chat.store.withChatMutation(conversation, async () => {
      const deferred = await chat.pendingReplies.appendParticipantTurnMessages(conversation, main, replies);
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
