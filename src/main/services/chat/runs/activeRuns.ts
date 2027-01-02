import type { AgentContextUsage, ChatMessage, Conversation } from "../../../../shared/types";
import {
  readActiveRunIds, readActiveRunParticipants, withParticipantCompactionStarted, withParticipantCompactionsForRunRemoved
} from "../../../../shared/chatRunState";
import { canTakeBack, isAnsweredAlone, isSaidAgain } from "../../../../shared/paperStatus";
import { hasReplyPending } from "../../../../shared/waitingMessages";
import { agentContextUsageByParticipant } from "../compaction/contextUsage";
import { ARCHIVE_STOP, isRequestWithdrawal, MEMBER_STOP } from "../requests/requestAnswers";
import { ACTIVE_RUN_OWNERS_KEY } from "./constants";
import { chatRunId, chatRunOwners, clearedChatRunMetadata } from "./runOwnerRecords";
import type { ChatRunOwner } from "./types";
import type { ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

const ACTIVE_RUN_PARTICIPANTS_KEY = "activeRunParticipantIdsByRunId";

export interface ChatParticipantRun {
  runId: string;
  conversationId: string;
  participantId: string;
  participantHandle: string;
  aborted?: boolean;
}

/** Runs alive in this process: their chats, controllers, ends and waiters. */
export class ActiveRuns {
  private readonly participantRunSettledListeners = new Set<(run: ChatParticipantRun) => Promise<void> | void>();
  private readonly participantRunCompletionWaiters = new Map<string, Set<() => void>>();
  private readonly runQueues = new Map<string, Promise<void>>();
  readonly activeRunIds = new Set<string>();
  readonly activeConversationRunIds = new Map<string, Set<string>>();
  private readonly activeRunRefCounts = new Map<string, number>();
  private readonly activeConversationRunRefCounts = new Map<string, Map<string, number>>();
  private readonly backgroundRunnerCounts = new Map<string, number>();
  readonly chatRunControllers = new Map<string, Set<AbortController>>();
  readonly chatRunMeta = new Map<string, { conversationId: string; participantId: string; participantHandle: string; pendingMessageId?: string; /** Her answers to requests about locked text it was asked with. */ answers?: ChatMessage }>();
  readonly runProgressCallbacks = new Map<string, ProgressCallback>();
  /** Runs stopped by Send now for the message waiting behind them (RunCancel.sendNow):
   *  their reply ends with what it wrote and the turn goes on in that
   *  message's reply, never as "stopped by user". Until the run unregisters. */
  readonly sentNowRunIds = new Set<string>();
  /** Runs whose CLI has answered (its reply is in, the turn only settles):
   *  a request delivered now cuts none of them (RunCancel.deliverNow). */
  readonly cliReturnedRunIds = new Set<string>();
  /** Runs whose prompt went to their CLI: a cut from then on keeps it in
   *  the member's session, as an interrupt in its own CLI does. Until the run
   *  unregisters. */
  readonly promptSentRunIds = new Set<string>();
  /** Runs whose prompt was only written, for the CLI to take in its turn
   *  (ACP, Claude Code), and whether it has: cliHas. */
  private readonly writtenPromptTaken = new Map<string, boolean>();
  /** Runs of a message the User can take back (canLeaveQueue) that
   *  waits: in the queue here, its reply shown queued, until its turn begins
   *  (ParticipantBatch, TurnQueue), or in the member's live CLI until the CLI
   *  starts its reply (participantTurn onReplyStarted). With
   *  TurnQueue.waitsForPlace: messageWaits. Until the run unregisters. */
  readonly waitingRunIds = new Set<string>();
  /** Runs stopped while their message waited (messageWaits, as they stopped,
   *  not by the archive or a member Stop): the message was taken back, which
   *  stops nothing (RunCancel.cancelRun) and leaves no "stopped" line
   *  (takenBackLine, endQueuedReply). Until the run unregisters. */
  readonly takenBackRunIds = new Set<string>();
  /** Waiting runs cancelled by a Stop of their member (MEMBER_STOP), or whose message cannot be taken back: dropped
   *  from the queue without a "stopped" line and without marking the User's
   *  message taken back, so later turns still see it. Until the run unregisters. */
  readonly memberStoppedWaitingRunIds = new Set<string>();
  /** Messages of hers whose replies are not in the chat yet, so they stand in no queue: until their turns are given by her server. */
  readonly comingMessageIds = new Set<string>();
  /** Messages of hers whose answers her next one has taken along, while they leave the queue for it (ChatComments.answerAlone). */
  readonly takenAlongMessageIds = new Set<string>();
  /** Cuts asked for a message the member takes now while the run's prompt
   *  had not gone to its CLI yet: made as it goes (RunCancel.cutForMessageTakenNow),
   *  so the member is never cut out of a prompt it was not given; or, if it
   *  never goes (a start that hangs), once their time limit is up. */
  private readonly cutsWhenSent = new Map<string, { cut: () => void; limit: ReturnType<typeof setTimeout> }>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "autoWatch" | "chatPostTools" | "members" | "participantRequests" | "runOwners" | "store" | "titles" | "turnQueue" | "workingMembers"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "storage">
  ) {}

  activeParticipantRuns(): ChatParticipantRun[] {
    return [...this.chatRunMeta.entries()].map(([runId, meta]) => ({ runId, ...meta }));
  }

  /** Every run alive here: members' turns and the runs that carry no member
   *  bubble, such as a compaction. Restarting the app kills all of them. */
  liveRunIds(): string[] {
    // A member request still collecting answers counts too: its requester
    // waits for them in the background, and a restart would lose that wait.
    const requestRunners = [...this.chat.participantRequests.participantRequestRunners.keys()].map((id) => `participant-request:${id}`);
    return [...new Set([...this.activeRunIds, ...this.chatRunMeta.keys(), ...requestRunners])];
  }

  onParticipantRunSettled(listener: (run: ChatParticipantRun) => Promise<void> | void): () => void {
    this.participantRunSettledListeners.add(listener);
    return () => { this.participantRunSettledListeners.delete(listener); };
  }

  async settledParticipantRunResult(run: ChatParticipantRun): Promise<{ messages: ChatMessage[]; warnings: string[]; contextUsage?: AgentContextUsage }> {
    // A native resume releases its provider controller before its caller
    // appends the returned messages. endChatRun is the end of that lifecycle.
    if (this.activeRunIds.has(run.runId)) {
      await new Promise<void>((resolve) => {
        const waiters = this.participantRunCompletionWaiters.get(run.runId) ?? new Set<() => void>();
        waiters.add(resolve);
        this.participantRunCompletionWaiters.set(run.runId, waiters);
      });
    }
    if (!(await this.chat.store.waitForQueuedSaveResult(run.conversationId))) {
      throw new Error("The run's final messages could not be stored.");
    }
    const conversation = await this.deps.storage.getConversation(run.conversationId);
    if (!conversation || conversation.kind !== "chat") {
      throw new Error("The run's chat is unavailable.");
    }
    const contextUsage = agentContextUsageByParticipant(conversation)[run.participantId];
    return {
      messages: conversation.messages.filter((message) => message.metadata?.runId === run.runId),
      warnings: Array.isArray(conversation.metadata.warnings) ? conversation.metadata.warnings.filter((warning): warning is string => typeof warning === "string") : [],
      ...(contextUsage ? { contextUsage } : {})
    };
  }

  forgetAllActiveChatRunRefs(conversationId: string, runId: string): void {
    while ((this.activeConversationRunRefCount(conversationId, runId) > 0) || this.activeRunIds.has(runId)) {
      this.forgetActiveChatRun(conversationId, runId);
    }
  }

  firstChatRunController(runId: string): AbortController | undefined {
    const controllers = this.chatRunControllers.get(runId);
    return controllers?.values().next().value;
  }

  /** Which conversation a run belongs to. Live progress carries no conversation
   *  of its own, so whoever forwards it — the phone relay in particular — has to
   *  ask rather than assume: attributing a run to the wrong chat puts one
   *  chat's content inside another. Undefined means "not known here", and the
   *  caller must drop the frame rather than pick a chat. */
  conversationIdForRun(runId: string): string | undefined {
    const targetRunId = runId.trim();
    if (!targetRunId) {
      return undefined;
    }
    const fromMeta = this.chatRunMeta.get(targetRunId)?.conversationId;
    if (fromMeta) {
      return fromMeta;
    }
    for (const [conversationId, runIds] of this.activeConversationRunIds) {
      if (runIds.has(targetRunId)) {
        return conversationId;
      }
    }
    return undefined;
  }

  hasActiveRunForConversation(conversationId: string, runId: string): boolean {
    const targetConversationId = conversationId.trim();
    const targetRunId = runId.trim();
    if (!targetConversationId || !targetRunId) {
      return false;
    }
    if (this.activeConversationRunIds.get(targetConversationId)?.has(targetRunId)) {
      return true;
    }
    if (this.chatRunMeta.get(targetRunId)?.conversationId === targetConversationId) {
      return true;
    }
    return false;
  }

  registerTargetRun(runId: string, controller: AbortController, { message, ...meta }: { conversationId: string; participantId: string; participantHandle: string; message?: ChatMessage }): void {
    this.registerRunController(runId, controller);
    this.chatRunMeta.set(runId, { ...meta, ...(message && isAnsweredAlone(message) ? { answers: message } : {}) });
    this.chat.workingMembers.changed();
    // Decided as it stops (its × takes a waiting message back; a member Stop
    // removes it from the queue without taking it back), from where its turn
    // is then: the reply's queue marks may still show for a moment after its
    // turn began.
    if (!controller.signal.aborted) {
      controller.signal.addEventListener("abort", () => {
        const reason = controller.signal.reason;
        if (reason === ARCHIVE_STOP || isRequestWithdrawal(reason) || this.sentNowRunIds.has(runId) || !this.messageWaits(runId)) return;
        // What its message did to a paper is done, so it stays (an older phone app still shows its ×), unless her next one tells it too.
        if (reason === MEMBER_STOP || (message && !canTakeBack(message) && !this.takenAlongMessageIds.has(message.id) && !isSaidAgain(message, this.answersAsked(meta.conversationId)))) this.memberStoppedWaitingRunIds.add(runId);
        else this.takenBackRunIds.add(runId);
      }, { once: true });
    }
  }

  /** Her answers sent alone that runs of this chat were asked with, or that are saved in it. */
  private answersAsked(conversationId: string): ChatMessage[] {
    return [
      ...[...this.chatRunMeta.values()].flatMap((meta) => (meta.conversationId === conversationId && meta.answers ? [meta.answers] : [])),
      ...this.chat.store.lastSavedSnapshots.get(conversationId)?.snapshot.messages ?? []
    ];
  }

  /** Whether a member has a reply to write, started or not, a turn that is only being got ready here too: what is sent to it now waits. */
  isAtWork({ id, messages }: Pick<Conversation, "id" | "messages">, participantId: string): boolean {
    return hasReplyPending(messages, participantId) ||
      [...this.chatRunMeta.values()].some((meta) => meta.conversationId === id && meta.participantId === participantId);
  }

  /** Whether a run's message waits (for its place here, or in the member's
   *  live CLI) and can be taken back: stopped now, it stops nothing. */
  messageWaits(runId: string): boolean {
    return this.waitingRunIds.has(runId) || this.chat.turnQueue.waitsForPlace(runId);
  }

  registerRunController(runId: string, controller: AbortController): void {
    const controllers = this.chatRunControllers.get(runId) ?? new Set<AbortController>();
    controllers.add(controller);
    this.chatRunControllers.set(runId, controllers);
  }

  setTargetRunPendingMessageId(runId: string, messageId: string): void {
    const meta = this.chatRunMeta.get(runId);
    if (meta) {
      this.chatRunMeta.set(runId, { ...meta, pendingMessageId: messageId });
    }
  }

  /** The run's prompt went to its CLI: a cut asked before is made now.
   *  `takenLater`: only written, promptTaken says when the CLI took it. */
  promptSent(runId: string, takenLater = false): void {
    if (!this.chatRunControllers.has(runId)) return;
    if (takenLater && !this.writtenPromptTaken.has(runId)) this.writtenPromptTaken.set(runId, false);
    if (this.promptSentRunIds.has(runId)) return;
    this.promptSentRunIds.add(runId);
    this.chat.workingMembers.changed();
    this.makeCutWhenSent(runId);
  }

  /** The CLI began on a prompt that was only written to it. */
  promptTaken(runId: string): void {
    if (!this.chatRunControllers.has(runId)) return;
    this.writtenPromptTaken.set(runId, true);
    this.chat.workingMembers.changed();
  }

  /** Whether the CLI has the run's message, and with it the member's
   *  session: one that waits in a live CLI is gone with its process. */
  cliHas(runId: string): boolean {
    return this.promptSentRunIds.has(runId) && this.writtenPromptTaken.get(runId) !== false;
  }

  /** The run calls its CLI again (a retry): its prompt has to go again, and
   *  its CLI has not answered this call yet. */
  cliRunsAgain(runId: string): void {
    this.promptSentRunIds.delete(runId);
    this.writtenPromptTaken.delete(runId);
    this.cliReturnedRunIds.delete(runId);
  }

  /** A cut asked while the run's prompt had not gone to its CLI: made when it
   *  goes (promptSent), or after `limitMs` if it has not gone by then. Each
   *  message that asks adds its own; the first still wanted cuts. */
  cutWhenSent(runId: string, cut: () => void, limitMs: number): void {
    const earlier = this.cutsWhenSent.get(runId);
    const limit = earlier?.limit ?? setTimeout(() => this.makeCutWhenSent(runId), limitMs);
    limit.unref?.();
    this.cutsWhenSent.set(runId, { cut: earlier ? () => { earlier.cut(); cut(); } : cut, limit });
  }

  private makeCutWhenSent(runId: string): void {
    const waiting = this.cutsWhenSent.get(runId);
    if (!waiting) return;
    this.cutsWhenSent.delete(runId);
    clearTimeout(waiting.limit);
    waiting.cut();
  }

  unregisterTargetRun(runId: string, controller?: AbortController): void {
    const meta = this.chatRunMeta.get(runId);
    const aborted = controller?.signal.aborted ?? this.firstChatRunController(runId)?.signal.aborted;
    if (!this.unregisterRunController(runId, controller)) {
      return;
    }
    this.chatRunMeta.delete(runId);
    this.chat.workingMembers.changed();
    this.sentNowRunIds.delete(runId);
    this.cliReturnedRunIds.delete(runId);
    this.promptSentRunIds.delete(runId);
    this.writtenPromptTaken.delete(runId);
    this.waitingRunIds.delete(runId);
    this.takenBackRunIds.delete(runId);
    this.memberStoppedWaitingRunIds.delete(runId);
    clearTimeout(this.cutsWhenSent.get(runId)?.limit);
    this.cutsWhenSent.delete(runId);
    this.chat.chatPostTools.appSendMessageCountsByRun.delete(runId);
    this.chat.chatPostTools.appSendMessageImageBytesByRun.delete(runId);
    if (meta) {
      for (const listener of this.participantRunSettledListeners) {
        try {
          void Promise.resolve(listener({ runId, ...meta, aborted })).catch((error) => {
            void this.deps.debugLogs.write("chat.run.settled-listener.error", { runId, message: error instanceof Error ? error.message : String(error) });
          });
        } catch (error) {
          void this.deps.debugLogs.write("chat.run.settled-listener.error", { runId, message: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  unregisterRunController(runId: string, controller?: AbortController): boolean {
    if (controller) {
      const controllers = this.chatRunControllers.get(runId);
      controllers?.delete(controller);
      if (controllers && controllers.size > 0) {
        return false;
      }
    }
    this.chatRunControllers.delete(runId);
    return true;
  }

  async withChatRunLock<T>(
    conversationId: string,
    run: () => Promise<T>,
    options: { rejectIfQueued?: boolean; queuedMessage?: string } = {}
  ): Promise<T> {
    const previous = this.runQueues.get(conversationId);
    if (previous && options.rejectIfQueued) {
      throw new Error(options.queuedMessage ?? "Chat is busy.");
    }
    const previousRun = previous ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previousRun.catch(() => undefined).then(() => current);
    this.runQueues.set(conversationId, chained);
    await previousRun.catch(() => undefined);
    try {
      return await run();
    } finally {
      release();
      if (this.runQueues.get(conversationId) === chained) {
        this.runQueues.delete(conversationId);
      }
    }
  }

  /** `memberIds`: members this run will start or resume later than its own
   *  start (claimMembersForRun), so they cannot be removed meanwhile. */
  async beginChatRun(conversation: Conversation, runId: string, memberIds?: readonly string[]): Promise<void> {
    this.rememberActiveChatRun(conversation.id, runId);
    this.chat.members.claimMembersForRun(conversation.id, runId, memberIds);
    try {
      await this.chat.store.withChatMutation(conversation, async () => {
        if (conversation.metadata.archived === true) throw new Error("Unarchive the chat before starting a member.");
        conversation.metadata = this.metadataWithLiveRunState(conversation.id, {
          ...conversation.metadata,
          runId
        }, undefined, runId);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
      });
    } catch (error) {
      this.forgetActiveChatRun(conversation.id, runId);
      throw error;
    }
  }

  async beginChatParticipantCompactionRun(conversation: Conversation, runId: string, participantId: string): Promise<void> {
    this.rememberActiveChatRun(conversation.id, runId);
    // Busy until the run ends here, whatever another flow's copy of the
    // compaction map says meanwhile.
    this.chat.members.claimMembersForRun(conversation.id, runId, [participantId]);
    try {
      await this.chat.store.withChatMutation(conversation, async () => {
        const now = new Date().toISOString();
        const liveMetadata = this.metadataWithLiveRunState(conversation.id, {
          ...conversation.metadata,
          runId
        }, undefined, runId);
        conversation.metadata = withParticipantCompactionStarted(liveMetadata, participantId, runId, now);
        conversation.updatedAt = now;
        this.chat.store.queueSnapshot(conversation);
      });
    } catch (error) {
      this.forgetActiveChatRun(conversation.id, runId);
      throw error;
    }
  }

  async endChatRun(conversation: Conversation, runId: string): Promise<void> {
    try {
      await this.chat.store.withChatMutation(conversation, async () => {
        conversation.metadata = withParticipantCompactionsForRunRemoved(conversation.metadata, runId);
        if (this.activeConversationRunRefCount(conversation.id, runId) <= 1) {
          const activeRunIds = readActiveRunIds(conversation.metadata);
          const ownsStoredRunState = activeRunIds.includes(runId) || chatRunId(conversation) === runId;
          const ownsLiveRunState = this.activeConversationRunIds.get(conversation.id)?.has(runId) === true;
          if (ownsStoredRunState || ownsLiveRunState) {
            conversation.metadata = this.metadataWithLiveRunState(conversation.id, conversation.metadata, runId);
          }
        }
        conversation.metadata = this.chat.titles.metadataAfterAutoTitleRunTerminal(conversation.id, conversation.metadata, runId);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
      });
    } finally {
      {
        this.forgetActiveChatRun(conversation.id, runId);
        if (!this.activeRunIds.has(runId)) {
          const waiters = this.participantRunCompletionWaiters.get(runId);
          this.participantRunCompletionWaiters.delete(runId);
          for (const resolve of waiters ?? []) {
            resolve();
          }
        }
        if (!this.chatHasLiveWork(conversation.id)) {
          this.chat.autoWatch.scheduleAutoWatchEvaluation(conversation.id, "run-idle");
        }
      }
    }
  }

  private hasOtherLiveWork(conversationId: string, excludingRunId: string): boolean {
    const runIds = this.activeConversationRunIds.get(conversationId);
    if (runIds) {
      for (const id of runIds) {
        if (id !== excludingRunId) {
          return true;
        }
      }
    }
    return (this.backgroundRunnerCounts.get(conversationId) ?? 0) > 0;
  }

  metadataWithLiveRunState(
    conversationId: string,
    metadata: Record<string, unknown>,
    excludingRunId?: string,
    preferredRunId?: string
  ): Record<string, unknown> {
    const currentActiveRunIds = Array.from(this.activeConversationRunIds.get(conversationId) ?? [])
      .filter((runId) => runId !== excludingRunId);
    const protectedStoredRunIds = readActiveRunIds(metadata).filter((runId) =>
      runId !== excludingRunId && this.chat.runOwners.localRunOwnerState(metadata, runId) === "external-live"
    );
    const activeRunIds = Array.from(new Set([...protectedStoredRunIds, ...currentActiveRunIds]));
    const baseMetadata = clearedChatRunMetadata(metadata);
    if (activeRunIds.length > 0) {
      const metadataRunId = metadata.runId;
      const currentRunId = typeof metadataRunId === "string" && metadataRunId.trim()
        ? metadataRunId
        : undefined;
      const runId = preferredRunId && activeRunIds.includes(preferredRunId)
        ? preferredRunId
        : currentRunId && activeRunIds.includes(currentRunId)
          ? currentRunId
          : activeRunIds[0];
      let next: Record<string, unknown> = {
        ...baseMetadata,
        running: true,
        runId,
        activeRunIds
      };
      const existingOwners = chatRunOwners(metadata);
      const existingRunParticipants = readActiveRunParticipants(metadata);
      const currentActiveRunIdSet = new Set(currentActiveRunIds);
      const owners: Record<string, ChatRunOwner> = {};
      const runParticipants: Record<string, string> = {};
      for (const activeRunId of activeRunIds) {
        if (currentActiveRunIdSet.has(activeRunId)) {
          owners[activeRunId] = this.chat.runOwners.currentRunOwner(existingOwners[activeRunId], new Date().toISOString());
          const participantId = this.chatRunMeta.get(activeRunId)?.participantId ?? existingRunParticipants.get(activeRunId);
          if (participantId) {
            runParticipants[activeRunId] = participantId;
          }
          continue;
        }
        if (this.chat.runOwners.localRunOwnerState(metadata, activeRunId) === "external-live" && existingOwners[activeRunId]) {
          owners[activeRunId] = existingOwners[activeRunId];
          const participantId = existingRunParticipants.get(activeRunId);
          if (participantId) {
            runParticipants[activeRunId] = participantId;
          }
        }
      }
      if (Object.keys(owners).length > 0) {
        next[ACTIVE_RUN_OWNERS_KEY] = owners;
      }
      if (Object.keys(runParticipants).length > 0) {
        next[ACTIVE_RUN_PARTICIPANTS_KEY] = runParticipants;
      }
      return next;
    }
    if ((this.backgroundRunnerCounts.get(conversationId) ?? 0) > 0) {
      return {
        ...baseMetadata,
        running: true
      };
    }
    return baseMetadata;
  }

  /**
   * The run state of a flow's copy of the chat merged with the saved chat
   * (ChatStore.refreshStoredChatState), as this process's runs stand now: a
   * copy held while a run here ended does not bring that run back, and one
   * taken before a run here began does not drop it. A member's turn holds
   * its copy from its start; saving its CLI session id half a minute in
   * brought back the run of a member whose turn had ended meanwhile, which
   * read "Running" until the next heartbeat (2026-11-29). Runs of other
   * processes, and runs no owner record names, stay as the merge has them.
   */
  liveRunStateOfMerge(conversationId: string, stored: Record<string, unknown>, merged: Record<string, unknown>): Record<string, unknown> {
    const liveHere = (runId: string): boolean => this.activeRunIds.has(runId) || this.chatRunControllers.has(runId) || this.chatRunMeta.has(runId);
    const owners = { ...chatRunOwners(stored), ...chatRunOwners(merged) };
    const endedHere = (runId: string): boolean => !liveHere(runId) && this.chat.runOwners.ownedHere(owners[runId]);
    const mergedIds = readActiveRunIds(merged);
    const mergedRunId = typeof merged.runId === "string" ? merged.runId : undefined;
    const ended = new Set([...mergedIds, ...(mergedRunId ? [mergedRunId] : [])].filter(endedHere));
    const missing = readActiveRunIds(stored).filter((runId) => liveHere(runId) && !mergedIds.includes(runId));
    if (ended.size === 0 && missing.length === 0) return merged;
    const activeRunIds = [...mergedIds.filter((runId) => !ended.has(runId)), ...missing];
    if (activeRunIds.length === 0) {
      const cleared = clearedChatRunMetadata(merged);
      return (this.backgroundRunnerCounts.get(conversationId) ?? 0) > 0 ? { ...cleared, running: true } : cleared;
    }
    const mergedParticipants = readActiveRunParticipants(merged);
    const storedParticipants = readActiveRunParticipants(stored);
    const runOwners: Record<string, ChatRunOwner> = {};
    const runParticipants: Record<string, string> = {};
    for (const runId of activeRunIds) {
      if (owners[runId]) runOwners[runId] = owners[runId];
      const participantId = mergedParticipants.get(runId) ?? storedParticipants.get(runId);
      if (participantId) runParticipants[runId] = participantId;
    }
    const next: Record<string, unknown> = {
      ...clearedChatRunMetadata(merged),
      running: true,
      runId: mergedRunId && activeRunIds.includes(mergedRunId) ? mergedRunId : activeRunIds[0],
      activeRunIds
    };
    if (Object.keys(runOwners).length > 0) next[ACTIVE_RUN_OWNERS_KEY] = runOwners;
    if (Object.keys(runParticipants).length > 0) next[ACTIVE_RUN_PARTICIPANTS_KEY] = runParticipants;
    return next;
  }

  rememberActiveChatRun(conversationId: string, runId: string): void {
    this.chat.runOwners.ensureRunOwnerHeartbeatTimer();
    this.activeRunRefCounts.set(runId, (this.activeRunRefCounts.get(runId) ?? 0) + 1);
    this.activeRunIds.add(runId);
    const runIds = this.activeConversationRunIds.get(conversationId) ?? new Set<string>();
    runIds.add(runId);
    this.activeConversationRunIds.set(conversationId, runIds);
    const runCounts = this.activeConversationRunRefCounts.get(conversationId) ?? new Map<string, number>();
    runCounts.set(runId, (runCounts.get(runId) ?? 0) + 1);
    this.activeConversationRunRefCounts.set(conversationId, runCounts);
  }

  forgetActiveChatRun(conversationId: string, runId: string): void {
    const nextGlobalCount = (this.activeRunRefCounts.get(runId) ?? 0) - 1;
    if (nextGlobalCount > 0) {
      this.activeRunRefCounts.set(runId, nextGlobalCount);
    } else {
      this.activeRunRefCounts.delete(runId);
      this.activeRunIds.delete(runId);
    }
    const runCounts = this.activeConversationRunRefCounts.get(conversationId);
    const nextConversationCount = (runCounts?.get(runId) ?? 0) - 1;
    if (runCounts && nextConversationCount > 0) {
      runCounts.set(runId, nextConversationCount);
      return;
    }
    runCounts?.delete(runId);
    if (runCounts && runCounts.size === 0) {
      this.activeConversationRunRefCounts.delete(conversationId);
    }
    if (this.chat.members.memberWorkClaims.get(runId)?.conversationId === conversationId) {
      this.chat.members.memberWorkClaims.delete(runId);
    }
    const runIds = this.activeConversationRunIds.get(conversationId);
    if (!runIds) {
      if (this.activeRunIds.size === 0) {
        this.chat.runOwners.clearRunOwnerHeartbeatTimer();
      }
      return;
    }
    runIds.delete(runId);
    if (runIds.size === 0) {
      this.activeConversationRunIds.delete(conversationId);
    }
    if (this.activeRunIds.size === 0) {
      this.chat.runOwners.clearRunOwnerHeartbeatTimer();
    }
  }

  private activeConversationRunRefCount(conversationId: string, runId: string): number {
    return this.activeConversationRunRefCounts.get(conversationId)?.get(runId) ?? 0;
  }

  chatHasLiveWork(conversationId: string): boolean {
    return (
      (this.activeConversationRunIds.get(conversationId)?.size ?? 0) > 0 ||
      (this.backgroundRunnerCounts.get(conversationId) ?? 0) > 0
    );
  }

  incrementBackgroundRunner(conversationId: string): void {
    this.backgroundRunnerCounts.set(conversationId, (this.backgroundRunnerCounts.get(conversationId) ?? 0) + 1);
  }

  decrementBackgroundRunner(conversationId: string): void {
    const nextCount = (this.backgroundRunnerCounts.get(conversationId) ?? 0) - 1;
    if (nextCount > 0) {
      this.backgroundRunnerCounts.set(conversationId, nextCount);
      return;
    }
    this.backgroundRunnerCounts.delete(conversationId);
    void this.tryClearRunningIfIdle(conversationId).catch((error) => {
      void this.deps.debugLogs.write("chat.background-runner.clear-idle.error", {
        conversationId,
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }

  private async tryClearRunningIfIdle(conversationId: string): Promise<void> {
    if (this.chatHasLiveWork(conversationId)) {
      return;
    }
    await this.withChatRunLock(conversationId, async () => {
      if (this.chatHasLiveWork(conversationId)) {
        return;
      }
      await this.chat.store.waitForQueuedSave(conversationId);
      const read = (await this.chat.store.readStoredChatStateForRefresh(conversationId)).stored;
      if (!read || read.kind !== "chat" || read.metadata.running !== true) {
        return;
      }
      // On the chat as saved when its turn in the queue comes: a member the
      // User changed since the read above is not written back.
      const conversation: Conversation = { ...read, messages: [], metadata: {} };
      const cleared = await this.chat.store.withSavedChat(conversation, async () => {
        if (this.chatHasLiveWork(conversationId) || conversation.metadata.running !== true) {
          return false;
        }
        conversation.metadata = this.metadataWithLiveRunState(conversation.id, conversation.metadata);
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
        return true;
      });
      if (cleared && !this.chatHasLiveWork(conversationId) && !this.chat.runOwners.storedMetadataHasProtectedLiveRuns(conversation.metadata)) {
        this.chat.autoWatch.scheduleAutoWatchEvaluation(conversationId, "background-runner-idle");
      }
    });
  }

  registerRunProgressCallback(runId: string, progress: ProgressCallback | undefined): () => void {
    if (!progress) {
      return () => undefined;
    }
    this.runProgressCallbacks.set(runId, progress);
    return () => {
      if (this.runProgressCallbacks.get(runId) === progress) {
        this.runProgressCallbacks.delete(runId);
      }
    };
  }
}
