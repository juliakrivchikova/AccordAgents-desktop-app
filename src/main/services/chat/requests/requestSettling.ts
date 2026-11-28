import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { newOpId } from "../../chatServerOps";
import { chatParticipants } from "../members/identity";
import { createChatMessage } from "../store/messages";
import { participantRequestBatchRequesterDepth } from "./requestRecords";
import {
  ARCHIVE_STOP, closeEndedQuestions, closeQuestion, type FollowUp, type QuestionCloseReason, requestAnswerFor, servedRequestId, settleWaitingItems,
  stopWaitingItem, waitingItems
} from "./requestAnswers";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How long the archiving of a chat waits for its runs here to end before
 *  it closes its members' processes anyway. */
const ARCHIVE_CLOSE_WAIT_MS = 30_000;
/** How often, and how far apart, closing them is tried. */
const ARCHIVE_CLOSE_ATTEMPTS = 5;
const ARCHIVE_CLOSE_RETRY_MS = 200;

/**
 * Acts on the records of requestAnswers on this device: after every save of
 * a chat here (its own or what the User's server brought) and at its first
 * read since the app started, it ends what waited, closes its members' own
 * requests that are not to resume them, stops what an archive stopped, and
 * wakes requesters. Holds nothing between saves.
 */
export class RequestSettling {
  private readonly scheduled = new Set<string>();
  private readonly lookedAt = new Set<string>();
  private readonly archiveClosing = new Set<string>();
  /** Per chat, as its last save here read: its tasks this device wrote whose
   *  members wait on their own requests (a machine stays awake for them). */
  private readonly waitingCounts = new Map<string, number>();
  /** Runs here that made a request with a resume of their own (a Stop of
   *  one closes those requests, stopQuestionsOfRun). */
  private readonly askingRuns = new Set<string>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      "activeRuns" | "appQuit" | "chatHistory" | "host" | "participantRequests" | "pendingReplies" | "runCancel" | "serverLink" | "store" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "onReviewProgress">
  ) {}

  private writtenHere(conversation: Conversation): (message: ChatMessage) => boolean {
    return (message) => !this.chat.host.writtenElsewhere(conversation, message);
  }

  /** A save of the chat here: looks whether something is to end or close,
   *  on a shallow copy (the functions only replace what they change). */
  chatSaved(conversation: Conversation): void {
    if (this.chat.appQuit.quitting || conversation.kind !== "chat") return;
    const probe: Conversation = { ...conversation };
    const writtenHere = this.writtenHere(probe);
    const waiting = waitingItems(probe).filter((item) => writtenHere(probe.messages.find((message) => message.id === item.requestMessageId)!)).length;
    if (waiting > 0) this.waitingCounts.set(conversation.id, waiting); else this.waitingCounts.delete(conversation.id);
    if (settleWaitingItems(probe, writtenHere).changed || closeEndedQuestions(probe, writtenHere).length > 0) this.schedule(conversation.id);
  }

  /** A chat deleted (here or on another device): nothing of it waits. */
  forgetChat(conversationId: string): void {
    this.waitingCounts.delete(conversationId);
  }

  waitingTaskCount(): number {
    let count = 0;
    for (const waiting of this.waitingCounts.values()) count += waiting;
    return count;
  }

  /** A chat read here: looked at once since the app started (a restart
   *  meanwhile may have left something to end). */
  chatRead(conversation: Conversation): void {
    if (this.lookedAt.has(conversation.id)) return;
    this.lookedAt.add(conversation.id);
    this.chatSaved(conversation);
  }

  private schedule(conversationId: string): void {
    if (this.scheduled.has(conversationId)) return;
    this.scheduled.add(conversationId);
    setTimeout(() => {
      this.scheduled.delete(conversationId);
      void this.settle(conversationId).catch((error) => {
        void this.deps.debugLogs.write("chat.request-settling.error", { conversationId, message: error instanceof Error ? error.message : String(error) });
      });
    }, 0);
  }

  private async settle(conversationId: string): Promise<void> {
    let ended: string[] = [];
    let followUps: FollowUp[] = [];
    let closed: Array<{ requestMessageId: string; reason: QuestionCloseReason }> = [];
    await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      if (!conversation || conversation.kind !== "chat") return;
      const writtenHere = this.writtenHere(conversation);
      const outcome = settleWaitingItems(conversation, writtenHere);
      closed = closeEndedQuestions(conversation, writtenHere);
      if (!outcome.changed && closed.length === 0) return;
      ended = outcome.ended;
      followUps = outcome.followUps;
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    if (ended.length > 0 || closed.length > 0 || followUps.length > 0) {
      void this.deps.debugLogs.write("chat.request-settling.settled", { conversationId, ended, closed, followUps: followUps.map((item) => item.replyMessageId) });
    }
    if (ended.length > 0) this.chat.participantRequests.queueParticipantRequestAutoResumes(conversationId, ended);
    for (const question of closed) this.stopQuestionTargets(question.requestMessageId, question.reason);
    for (const followUp of followUps) {
      void this.resumeWithFollowUp(conversationId, followUp).catch((error) => {
        void this.deps.debugLogs.write("chat.request-settling.follow-up.error", { conversationId, ...followUp, message: error instanceof Error ? error.message : String(error) });
      });
    }
  }

  /** The targets of a member's own request that is closed: their runs stop,
   *  as the CLI's Esc stops its subagents. */
  private stopQuestionTargets(requestMessageId: string, reason: QuestionCloseReason): void {
    for (const runId of this.chat.participantRequests.targetRunsOf(requestMessageId)) {
      this.chat.runCancel.cancelRun(runId, reason === "archived" ? ARCHIVE_STOP : undefined);
    }
  }

  /** A run here made a request that resumes it with the answers. */
  noteAskingRun(runId: string): void {
    this.askingRuns.add(runId);
    while (this.askingRuns.size > 1_000) this.askingRuns.delete(this.askingRuns.values().next().value as string);
  }

  /**
   * A member's turn here ended (ParticipantTurn, before its reply is saved):
   * the reply is marked with how it stands to the request the turn answers,
   * and when the User stopped it (or archived the chat), the requests it made
   * in this run do not resume it and their targets stop.
   */
  async turnEnded(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage, reply: ChatMessage, runId: string, signal?: AbortSignal): Promise<void> {
    await this.markRequestAnswer(conversation, participant, trigger, reply);
    if (signal?.aborted && !this.chat.activeRuns.sentNowRunIds.has(runId) && !this.chat.appQuit.endsByQuit(runId)) {
      void this.stopQuestionsOfRun(conversation.id, runId, signal.reason === ARCHIVE_STOP).catch(() => undefined);
    } else {
      this.askingRuns.delete(runId);
    }
  }

  /** How the reply stands to the request its turn answers (requestAnswers),
   *  read on the chat as saved now: the requests the member made in this
   *  turn were saved on another copy. */
  private async markRequestAnswer(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage, reply: ChatMessage): Promise<void> {
    if (!servedRequestId(conversation, trigger, participant.id)) return;
    try {
      const stored = (await this.chat.store.readStoredChatStateForRefresh(conversation.id)).stored;
      const view = stored?.kind === "chat" ? stored : conversation;
      const requestAnswer = requestAnswerFor(view, participant.id, trigger, reply);
      if (requestAnswer) reply.metadata = { ...reply.metadata, requestAnswer };
    } catch (error) {
      void this.deps.debugLogs.write("chat.request-answer.mark-failed", { conversationId: conversation.id, messageId: reply.id, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The User stopped a member's run here: its own requests asked in that run
   *  do not resume it, and their targets stop. Nothing is read or written for
   *  a run that asked none. */
  async stopQuestionsOfRun(conversationId: string, runId: string, archived: boolean): Promise<void> {
    if (!this.askingRuns.delete(runId)) return;
    const reason: QuestionCloseReason = archived ? "archived" : "stopped";
    const closed: string[] = [];
    await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      if (!conversation) return;
      const writtenHere = this.writtenHere(conversation);
      for (const message of [...conversation.messages]) {
        if (message.metadata?.participantRequest?.requesterRunId === runId && writtenHere(message) && closeQuestion(conversation, message.id, reason)) {
          closed.push(message.id);
        }
      }
      if (closed.length === 0) return;
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    for (const requestMessageId of closed) this.stopQuestionTargets(requestMessageId, reason);
  }

  /**
   * The User's Stop of a member that waits on its own requests in a task:
   * ends the task as she stopped it, on the device that wrote the task (its
   * requester is resumed with that); from another device it is asked through
   * her server (request.stop). The member's device then closes the requests
   * it made for it (closeEndedQuestions).
   */
  async stopWaitingTask(conversationId: string, requestMessageId: string, participantId: string, fromServer = false): Promise<void> {
    let stopped = false;
    let elsewhere = false;
    await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      const request = conversation?.messages.find((message) => message.id === requestMessageId);
      if (!conversation || !request) return;
      if (this.chat.host.writtenElsewhere(conversation, request)) {
        elsewhere = true;
        return;
      }
      stopped = stopWaitingItem(conversation, requestMessageId, participantId);
      if (!stopped) return;
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    void this.deps.debugLogs.write("chat.request-settling.stop-waiting", { conversationId, requestMessageId, participantId, stopped, elsewhere, fromServer });
    if (stopped) this.chat.participantRequests.queueParticipantRequestAutoResumes(conversationId, [requestMessageId]);
    if (elsewhere && !fromServer) {
      // Only the device that wrote the task ends it: without the server it
      // cannot be told, and the Stop says so rather than doing nothing.
      const link = this.chat.serverLink.current;
      if (!link) throw new Error("This task was given on another device, and the server cannot be reached to stop it.");
      await link.enqueue([{ opId: newOpId(), kind: "request.stop", conversationId, requestMessageId, participantId }]);
    }
  }

  /** The User's Stop of a member that waits on its own requests: in one
   *  task, every such task of the member, or (Stop all) of the chat. */
  async stopWaitingTasks(request: { conversationId: string; requestMessageId?: string; participantId?: string }): Promise<void> {
    if (request.requestMessageId && request.participantId) return this.stopWaitingTask(request.conversationId, request.requestMessageId, request.participantId);
    const conversation = await this.chat.store.requireChat(request.conversationId);
    await Promise.all(waitingItems(conversation).filter((item) => !request.participantId || item.participantId === request.participantId)
      .map((item) => this.stopWaitingTask(request.conversationId, item.requestMessageId, item.participantId)));
  }

  /** The chat was archived, here or on another device: this device's runs in
   *  it stop as Stop all stops them, saying the archive stopped them, and its
   *  members' processes close once they have (or after a while anyway). */
  chatArchived(conversationId: string): void {
    const runIds = new Set([
      ...(this.chat.activeRuns.activeConversationRunIds.get(conversationId) ?? []),
      ...[...this.chat.activeRuns.chatRunMeta].filter(([, meta]) => meta.conversationId === conversationId).map(([runId]) => runId)
    ]);
    for (const runId of runIds) {
      if (this.chat.activeRuns.chatRunControllers.has(runId)) this.chat.runCancel.cancelRun(runId, ARCHIVE_STOP);
    }
    void this.deps.debugLogs.write("chat.archive.stopped-runs", { conversationId, runIds: [...runIds] });
    void this.closeSessionsOnceStopped(conversationId).catch(() => undefined);
  }

  private async closeSessionsOnceStopped(conversationId: string): Promise<void> {
    if (this.archiveClosing.has(conversationId)) return;
    this.archiveClosing.add(conversationId);
    try {
      const deadline = Date.now() + ARCHIVE_CLOSE_WAIT_MS;
      while (Date.now() < deadline && this.chat.activeRuns.chatHasLiveWork(conversationId)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      for (let attempt = 1; ; attempt += 1) {
        // Taken back out of the archive meanwhile: its members stay.
        const saved = this.chat.store.lastSavedSnapshots.get(conversationId)?.snapshot;
        if (saved && saved.metadata.archived !== true) return;
        try {
          await this.deps.cliRunner.closeConversationSessions(conversationId);
          return;
        } catch (error) {
          void this.deps.debugLogs.write("chat.archive.close-sessions.error", { conversationId, attempt, message: error instanceof Error ? error.message : String(error) });
          if (attempt >= ARCHIVE_CLOSE_ATTEMPTS) return;
          await new Promise((resolve) => setTimeout(resolve, ARCHIVE_CLOSE_RETRY_MS));
        }
      }
    } finally {
      this.archiveClosing.delete(conversationId);
    }
  }

  /**
   * A member wrote on a request again after it answered it (a background
   * command it left running finished, or its own requests' answers came
   * after its call returned): its requester is woken
   * with it once, as Claude Code notifies the parent of a background task
   * again (the User, 2026-11-28), whether it had waited in its call or not.
   */
  private async resumeWithFollowUp(conversationId: string, followUp: FollowUp): Promise<void> {
    if (this.chat.appQuit.quitting) return;
    const conversation = await this.chat.store.requireChat(conversationId);
    if (conversation.metadata.archived === true) return;
    const request = conversation.messages.find((message) => message.id === followUp.requestMessageId);
    const batch = request?.metadata?.participantRequest;
    const members = chatParticipants(conversation);
    const requester = members.find((member) => member.id === batch?.requesterParticipantId);
    const target = members.find((member) => member.id === followUp.participantId);
    if (!request || !batch || !requester || !this.chat.host.ownsParticipant(requester)) return;
    const runId = randomUUID();
    const trigger = createChatMessage("system", [
      `@${target?.handle ?? batch.items.find((item) => item.targetParticipantId === followUp.participantId)?.targetHandle ?? "member"} added to its answer to your request.`,
      "Its follow-up is in the transcript above. Continue from it if it changes anything."
    ].join("\n"), undefined, {
      threadId: request.metadata?.threadId ?? request.id,
      parentMessageId: request.id,
      chatThreadRootId: participantRequestVisibleRootId(conversation.messages, request),
      sourceMessageId: request.id
    });
    await this.chat.store.withChatMutation(conversation, async () => {
      conversation.messages.push(trigger);
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    await this.chat.activeRuns.beginChatRun(conversation, runId, [requester.id]);
    try {
      const messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, requester, trigger, runId, undefined, this.deps.onReviewProgress, {
        continuation: true,
        warnings: [],
        participantRequestDepth: participantRequestBatchRequesterDepth(batch),
        participantRequestBatchId: batch.id,
        chainRootId: batch.chainRootId,
        extraPromptContextMessageIds: [followUp.replyMessageId]
      });
      const toRun = await this.chat.store.withChatMutation(conversation, async () => {
        const deferred = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, requester, messages);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        return deferred;
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, toRun);
      await this.chat.chatHistory.ensureHistoryFiles(conversation);
    } finally {
      await this.chat.activeRuns.endChatRun(conversation, runId);
    }
  }
}
