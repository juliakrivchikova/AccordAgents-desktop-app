import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, Conversation, StopWaitingTaskRequest } from "../../../../shared/types";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { newOpId } from "../../chatServerOps";
import { chatParticipants } from "../members/identity";
import { createChatMessage } from "../store/messages";
import { emitChatRunFailure } from "../turns/replyMessages";
import { participantRequestBatchRequesterDepth } from "./requestRecords";
import {
  ARCHIVE_STOP, closeEndedQuestions, closeQuestion, type FollowUp, followUpsNotWoken, markFollowUpUnwoken, type QuestionCloseReason, requestAnswerFor, requestView,
  addedAnswerFor, addsToAnswer, servedRequestId, settleWaitingItems, stopWaitingItem, waitingItems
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
  /** Follow-ups whose requester this run of the app woke, or tried to: once
   *  each (a later start wakes one a quit or a crash cut, followUpsNotWoken).
   *  Not trimmed: follow-ups are few, and one forgotten while its line's turn
   *  waits would be woken twice. */
  private readonly wakingFollowUps = new Set<string>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      "activeRuns" | "appQuit" | "chatHistory" | "choiceExpiry" | "host" | "participantRequests" | "pendingReplies" | "questionMessages" | "requestRecovery" | "runCancel" | "serverLink" | "store" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "onReviewProgress" | "storage">
  ) {}

  private writtenHere(conversation: Conversation): (message: ChatMessage) => boolean {
    return (message) => !this.chat.host.writtenElsewhere(conversation, message);
  }

  /** A save of the chat here: looks whether something is to end or close,
   *  on a shallow copy (the functions only replace what they change). */
  chatSaved(conversation: Conversation): void {
    if (this.chat.appQuit.quitting || conversation.kind !== "chat") return;
    const probe: Conversation = { ...conversation };
    // One pass over its messages for all the looks below; a chat without a
    // request has nothing to end, close or wake.
    const view = requestView(probe);
    if (view.requests.length === 0) {
      this.waitingCounts.delete(conversation.id);
      return;
    }
    const writtenHere = this.writtenHere(probe);
    const waiting = waitingItems(probe, view).filter((item) => writtenHere(view.message(item.requestMessageId)!)).length;
    if (waiting > 0) this.waitingCounts.set(conversation.id, waiting); else this.waitingCounts.delete(conversation.id);
    const toWake = followUpsNotWoken(probe, writtenHere, view).some((followUp) => !this.wakingFollowUps.has(followUp.replyMessageId));
    // A settle that changed the probe leaves the view behind: nothing reads
    // it after (the chat is settled for real by settle()).
    if (toWake || settleWaitingItems(probe, writtenHere, view).changed || closeEndedQuestions(probe, writtenHere, view).length > 0) this.schedule(conversation.id);
  }

  /** A chat deleted (here or on another device): nothing of it waits. */
  forgetChat(conversationId: string): void {
    this.waitingCounts.delete(conversationId);
  }

  /** After a start: reads the chats whose tasks waited when the program
   *  ended, so that what waits is counted, and what ended meanwhile ends. */
  async lookAtWaitingTasks(): Promise<void> {
    for (const id of await this.deps.storage.conversationIdsWithRunningRequests()) {
      await this.chat.store.requireChat(id).then((conversation) => this.chatSaved(conversation)).catch((error) => this.deps.debugLogs.write("chat.request-settling.look.error", { conversationId: id, message: error instanceof Error ? error.message : String(error) }));
    }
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
    let wakes: FollowUp[] = [];
    let closed: Array<{ requestMessageId: string; reason: QuestionCloseReason }> = [];
    try {
      await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
        if (!conversation || conversation.kind !== "chat") return;
        const writtenHere = this.writtenHere(conversation);
        const outcome = settleWaitingItems(conversation, writtenHere);
        closed = closeEndedQuestions(conversation, writtenHere);
        // The follow-ups recorded now, and any recorded before whose wake a
        // quit or a crash cut: each wakes its requester once in this run.
        wakes = followUpsNotWoken(conversation, writtenHere).filter((followUp) => !this.wakingFollowUps.has(followUp.replyMessageId));
        for (const followUp of wakes) this.wakingFollowUps.add(followUp.replyMessageId);
        if (!outcome.changed && closed.length === 0) return;
        ended = outcome.ended.filter((id) => !this.chat.requestRecovery.endedTooLongAgo(conversation, id));
        followUps = outcome.followUps;
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
      });
    } catch (error) {
      // Not saved: the next save of the chat tries them again.
      for (const followUp of wakes) this.wakingFollowUps.delete(followUp.replyMessageId);
      throw error;
    }
    if (ended.length > 0 || closed.length > 0 || followUps.length > 0 || wakes.length > 0) {
      void this.deps.debugLogs.write("chat.request-settling.settled", { conversationId, ended, closed, followUps: followUps.map((item) => item.replyMessageId),
        wakes: wakes.map((item) => item.replyMessageId) });
    }
    if (ended.length > 0) this.chat.participantRequests.queueParticipantRequestAutoResumes(conversationId, ended);
    for (const question of closed) this.stopQuestionTargets(question.requestMessageId, question.reason);
    for (const followUp of wakes) {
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
    await this.markRequestAnswer(conversation, participant, trigger, reply, this.chat.appQuit.endsByQuit(runId));
    if (signal?.aborted && !this.chat.activeRuns.sentNowRunIds.has(runId) && !this.chat.appQuit.endsByQuit(runId)) {
      void this.stopQuestionsOfRun(conversation.id, runId, signal.reason === ARCHIVE_STOP).catch(() => undefined);
    } else {
      this.askingRuns.delete(runId);
    }
  }

  /** How the reply stands to the request its turn answers (requestAnswers),
   *  read on the chat as saved now: the requests the member made in this
   *  turn were saved on another copy. */
  private async markRequestAnswer(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage, reply: ChatMessage, endedByQuit: boolean): Promise<void> {
    const served = servedRequestId(conversation, trigger, participant.id);
    if (!served) {
      if (!addsToAnswer(conversation, trigger, participant.id)) return;
      // It adds to a request's answer (its own scheduled task woke it): a
      // follow-up of that request, as a background command's result is.
      // Read on the chat as saved now: what it asked in this turn was saved
      // on another copy, so this copy could mark its waiting line.
      try {
        const stored = (await this.chat.store.readStoredChatStateForRefresh(conversation.id)).stored;
        const followUp = addedAnswerFor(stored?.kind === "chat" ? stored : conversation, participant.id, trigger, reply);
        if (followUp) reply.metadata = { ...reply.metadata, requestAnswer: followUp };
      } catch (error) {
        void this.deps.debugLogs.write("chat.request-answer.mark-failed", { conversationId: conversation.id, messageId: reply.id, message: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    try {
      const stored = (await this.chat.store.readStoredChatStateForRefresh(conversation.id)).stored;
      const view = stored?.kind === "chat" ? stored : conversation;
      const marked = requestAnswerFor(view, participant.id, trigger, reply);
      // A turn the User's quit cut (markStoppedByQuit says "user-stopped"
      // too) was interrupted, not stopped by her: its task says so.
      const requestAnswer = marked?.state === "ended" && marked.reason === "stopped" && endedByQuit ? { ...marked, reason: "interrupted" as const } : marked;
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
   *  task, every such task of the member, or (Stop all) of the chat. Every
   *  one is tried; those that could not be stopped are named after. */
  async stopWaitingTasks(request: StopWaitingTaskRequest): Promise<void> {
    if (request.requestMessageId && request.participantId) return this.stopWaitingTask(request.conversationId, request.requestMessageId, request.participantId);
    const conversation = await this.chat.store.requireChat(request.conversationId);
    const items = waitingItems(conversation).filter((item) => !request.participantId || item.participantId === request.participantId);
    const results = await Promise.allSettled(items.map((item) => this.stopWaitingTask(request.conversationId, item.requestMessageId, item.participantId)));
    const failed = results.flatMap((result) => result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []);
    if (failed.length === 0) return;
    if (items.length === 1) throw new Error(failed[0]);
    const reasons = [...new Set(failed)].join(" ");
    throw new Error(`${failed.length} of ${items.length} waiting tasks could not be stopped: ${reasons}`);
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
    // Its members' waiting cards close too, as their request cards do.
    this.chat.choiceExpiry.chatArchived(conversationId);
    void this.chat.questionMessages.closeOnArchive(conversationId);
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
    // Quitting: no line is written, so the next start wakes it.
    if (this.chat.appQuit.quitting) return;
    const conversation = await this.chat.store.requireChat(conversationId);
    const request = conversation.messages.find((message) => message.id === followUp.requestMessageId);
    const batch = request?.metadata?.participantRequest;
    if (!request || !batch) return;
    const members = chatParticipants(conversation);
    const requester = members.find((member) => member.id === batch.requesterParticipantId);
    const target = members.find((member) => member.id === followUp.participantId);
    // Nobody to wake (the chat archived, its requester gone): its request
    // keeps it, so no later start (after an unarchive) wakes it. Nothing in
    // the chat says so, and the chat keeps its time. A requester on another
    // device is woken there: its turn is asked of that device through the
    // User's server (runParticipantTurnSerialized), as every turn of it is.
    if (conversation.metadata.archived === true || !requester) {
      await this.chat.store.withChatMutation(conversation, async () => {
        if (markFollowUpUnwoken(conversation, followUp)) await this.chat.store.saveConversation(conversation);
      });
      return;
    }
    // Its line, written once and marked with the follow-up it wakes for: a
    // line whose turn did not run to its end is taken again.
    const trigger = await this.chat.store.withChatMutation(conversation, async () => {
      const written = conversation.messages.find((message) => message.role === "system" && message.metadata?.followUpWake?.replyMessageId === followUp.replyMessageId);
      if (written) return written;
      const who = `@${target?.handle ?? batch.items.find((item) => item.targetParticipantId === followUp.participantId)?.targetHandle ?? "member"}`;
      // It went on after a restart of the app and ended without an answer.
      const { state, reason } = conversation.messages.find((message) => message.id === followUp.replyMessageId)?.metadata?.requestAnswer ?? {};
      const said = state === "ended"
        ? [`${who} went on with your request after the app's restart, and its turn ${reason === "stopped" ? "was stopped by User" : "failed"}: no answer to it comes.`, "What it wrote is in the transcript above."]
        : [`${who} added to its answer to your request.`, "Its follow-up is in the transcript above. Continue from it if it changes anything."];
      const line = createChatMessage("system", said.join("\n"), undefined, {
        threadId: request.metadata?.threadId ?? request.id,
        parentMessageId: request.id,
        chatThreadRootId: participantRequestVisibleRootId(conversation.messages, request),
        sourceMessageId: request.id,
        fromMemberIds: [followUp.participantId],
        followUpWake: { requestMessageId: followUp.requestMessageId, replyMessageId: followUp.replyMessageId }
      });
      conversation.messages.push(line);
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      return line;
    });
    const runId = randomUUID();
    // Its Stop control exists before the run is announced, as a request's
    // target run has (participantRequests): a Stop before the turn began is
    // told apart from a turn that could not start.
    const controller = new AbortController();
    this.chat.activeRuns.registerTargetRun(runId, controller, { conversationId, participantId: requester.id, participantHandle: requester.handle });
    const cutByQuit = (): boolean => this.chat.appQuit.quitting || this.chat.appQuit.endsByQuit(runId);
    let begun = false;
    let messages: ChatMessage[] | undefined;
    try {
      await this.chat.activeRuns.beginChatRun(conversation, runId, [requester.id]);
      begun = true;
      messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, requester, trigger, runId, controller.signal, this.deps.onReviewProgress, {
        continuation: true,
        warnings: [],
        participantRequestDepth: participantRequestBatchRequesterDepth(batch),
        participantRequestBatchId: batch.id,
        chainRootId: batch.chainRootId,
        extraPromptContextMessageIds: [followUp.replyMessageId]
      });
      const replies = messages;
      // Stopped on the User's server before it began (or taken by another
      // device): no later start wakes it. A quit leaves it to the next start.
      if (replies.length === 0) {
        if (!cutByQuit()) await this.markWake(conversationId, trigger.id, "notRun").catch(() => undefined);
        return;
      }
      // Its replies and its line's `ran` are written together: a turn a quit
      // cut is woken again at the next start, whatever it wrote.
      const toRun = await this.chat.store.withChatMutation(conversation, async () => {
        const deferred = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, requester, replies);
        if (!cutByQuit()) markWakeLine(conversation, trigger.id, "ran");
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        return deferred;
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, toRun);
      await this.chat.chatHistory.ensureHistoryFiles(conversation);
    } catch (error) {
      if (!cutByQuit()) {
        // It ran, and only writing what it wrote failed: its member has the
        // follow-up already, so it is not woken with it again. Stopped before
        // it began (the chat archived or the requester removed meanwhile): no
        // later start wakes it. Otherwise (its CLI did not start) the run
        // fails as any does, and the next start wakes it again.
        const latest = messages ? undefined : await this.chat.store.requireChat(conversationId).catch(() => undefined);
        const notRun = !messages && (controller.signal.aborted || latest?.metadata.archived === true ||
          (latest !== undefined && !chatParticipants(latest).some((member) => member.id === requester.id)));
        if (messages || notRun) await this.markWake(conversationId, trigger.id, messages ? "ran" : "notRun").catch(() => undefined);
        if (!notRun) emitChatRunFailure(runId, this.deps.onReviewProgress, error);
      }
      throw error;
    } finally {
      if (begun) await this.chat.activeRuns.endChatRun(conversation, runId);
      this.chat.activeRuns.unregisterTargetRun(runId, controller);
    }
  }

  private async markWake(conversationId: string, lineId: string, how: "ran" | "notRun"): Promise<void> {
    const latest = await this.chat.store.requireChat(conversationId);
    await this.chat.store.saveChatChange(latest, () => markWakeLine(latest, lineId, how));
  }
}

/** Says on a follow-up's wake line how its turn ended (followUpsNotWoken). */
function markWakeLine(conversation: Conversation, lineId: string, how: "ran" | "notRun"): void {
  const line = conversation.messages.find((message) => message.id === lineId);
  const wake = line?.metadata?.followUpWake;
  if (line && wake && !wake[how]) line.metadata = { ...line.metadata, followUpWake: { ...wake, [how]: true } };
}
