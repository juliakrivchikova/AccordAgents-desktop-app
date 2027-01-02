import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, Conversation } from "../../../../shared/types";
import { formatHandleList } from "../members/identity";
import { handledMembers } from "./nothingNewTurns";
import { ARCHIVE_STOP, isRequestWithdrawal, MEMBER_STOP } from "../requests/requestAnswers";
import { turnShown } from "../runs/runOwnerRecords";
import { PapersFirst } from "../server/paperOutcomes";
import { RemoteTurnNotStartedError } from "../server/remoteTurnErrors";
import { recordLastMessageByParticipant } from "../store/lastMessages";
import { removePendingBubble } from "../store/mergeStoredChat";
import { clone, createChatMessage } from "../store/messages";
import { promptContextScopeForTrigger } from "./promptContextRecords";
import { emitProgress } from "./replyMessages";
import { memberStoppedText } from "../../machineTurnOutcome";
import { removeTakenBackMessage, takenBackLine, takenBackMark } from "./takenBackMessages";
import { canLeaveQueue } from "../../../../shared/waitingMessages";
import { remotePlaceholderMarks } from "../../../../shared/remotePlaceholders";
import type { ProgressCallback, ServerTurnOpen } from "../types";
import type { ChatModules } from "../modules";

/** Runs the turns of one message's members together. */
export class ParticipantBatch {
  private readonly papersFirst = new PapersFirst();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "agentEnvironment" | "appQuit" | "approvalDecisions" | "chatHistory" | "comments" | "members" | "messageSending"
      | "participantRequests" | "pendingReplies" | "promptContext" | "queueEdits" | "remoteTurns" | "serverLink" | "serverPlaceholders"
      | "serverTurns" | "store" | "titles" | "turnQueue" | "workingMembers"
    >
  ) {}

  async runParticipantBatch(
    conversation: Conversation,
    participants: ChatParticipant[],
    triggerMessage: ChatMessage,
    runId: string,
    signal: AbortSignal | undefined,
    progress: ProgressCallback | undefined,
    warnings: string[],
    options: {
      targetRunIds?: ReadonlyMap<string, string>;
      /** Machines transport: a machine hosting a turn reuses the pending
       *  message id the desktop created, so both copies name the same bubble. */
      pendingMessageIds?: ReadonlyMap<string, string>;
      onTargetRunBegun?: (participantId: string, runId: string) => Promise<void> | void;
      /** Each member's turn has its place in the member's queue. */
      onTurnPlaced?: () => void;
      /** Requests that go out with the trigger, put together by the device
       *  that asked for this turn (TurnQueue takeCombinableTurns). */
      combinedTriggers?: ChatMessage[];
      /** The message's own turn on the server ended: this is one more. */
      ownServerTurn?: boolean;
    } = {}
  ): Promise<void> {
    if (conversation.metadata.archived === true) throw new Error("Unarchive the chat before starting a member.");
    // Taken before anything awaits, in the order the User sent the messages:
    // a Claude Code member gets them in that order even when they overlap.
    const writeGates = new Map(participants
      .filter((participant) => this.chat.turnQueue.cardAnswers.mode(conversation, participant, triggerMessage) === "shared")
      .map((participant) => [participant.id, this.chat.promptContext.openMessageWriteGate(conversation.id, participant.id)] as const));
    // Each member cannot be removed from here until its turn is registered
    // below (chatRunMeta), before that turn's first await.
    const memberClaims = new Map<string, () => void>();
    for (const participant of participants) {
      if (!memberClaims.has(participant.id)) memberClaims.set(participant.id, this.chat.members.claimMemberWork(conversation.id, [participant.id]));
    }
    let completed = 0;
    const asSent = { ...conversation, metadata: { ...conversation.metadata }, messages: conversation.messages.map((message) => ({ ...message, ...(message.metadata ? { metadata: { ...message.metadata } } : {}) })) };
    const prepare = async (): Promise<{ promptConversation: Conversation; workspacePath: string }> => {
      const promptConversation = clone(asSent);
      return { promptConversation, workspacePath: await this.chat.chatHistory.ensureHistoryFiles(promptConversation) };
    };
    // The members' runs are known meanwhile, and a Stop of any ends the wait.
    const stopped = new AbortController();
    const { papers, turn } = this.papersFirst.wait(conversation.id, triggerMessage, this.chat.serverLink.current, stopped.signal,
      participants.every(({ id }) => this.chat.activeRuns.isAtWork(conversation, id)));
    let prepared = papers ? undefined : prepare();
    await prepared?.catch((error: unknown) => {
      for (const release of memberClaims.values()) release();
      throw error;
    });
    const labels = participants.map((participant) => `@${participant.handle}`);
    emitProgress(runId, progress, "debate", `${formatHandleList(labels)} ${participants.length === 1 ? "is" : "are"} responding in parallel.`, {
      completed,
      total: participants.length
    });
    const appendCompletedTurn = async (participant: ChatParticipant, messages: ChatMessage[]): Promise<void> => {
      let participantRequestsToRun: Array<{ requestMessageId: string; depth: number; source: ChatParticipantRequestBatch["source"] }> = [];
      await this.chat.store.withChatMutation(conversation, async () => {
        participantRequestsToRun = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, participant, messages);
        await this.chat.agentEnvironment.recordSuccessfulAssistantProviderForMessages(conversation, participant, messages);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, participantRequestsToRun);
    };
    await Promise.all(
      participants.map(async (participant) => {
        const targetRunId = options.targetRunIds?.get(participant.id) ?? randomUUID();
        const targetController = new AbortController();
        targetController.signal.addEventListener("abort", () => stopped.abort(), { once: true });
        // Why it stops goes with it (a request withdrawn before the member
        // took it leaves no "stopped" line, discardStoppedTargetRun).
        const onParentAbort = (): void => {
          if (!targetController.signal.aborted) {
            targetController.abort(signal?.reason);
          }
        };
        if (signal?.aborted) {
          targetController.abort(signal.reason);
        } else {
          signal?.addEventListener("abort", onParentAbort, { once: true });
        }
        this.chat.activeRuns.registerTargetRun(targetRunId, targetController, {
          conversationId: conversation.id,
          participantId: participant.id,
          participantHandle: participant.handle,
          message: triggerMessage
        });
        memberClaims.get(participant.id)?.();
        if (turn) await turn;
        const skillBlock = await this.chat.messageSending.skillRunBlockForParticipant(conversation, participant, triggerMessage);
        if (skillBlock) {
          await this.chat.store.withChatMutation(conversation, async () => {
            conversation.messages.push(createChatMessage("system", skillBlock, undefined, {
              threadId: triggerMessage.metadata?.threadId ?? triggerMessage.id,
              parentMessageId: triggerMessage.id,
              chatThreadRootId: triggerMessage.metadata?.chatThreadRootId
            }));
            conversation.updatedAt = new Date().toISOString();
            this.chat.store.queueSnapshot(conversation);
          });
          this.chat.activeRuns.unregisterTargetRun(targetRunId, targetController);
          writeGates.get(participant.id)?.markWritten();
          await this.chat.titles.clearAutoTitleEligibilityForTerminalRun(conversation, targetRunId);
          signal?.removeEventListener("abort", onParentAbort);
          completed += 1;
          emitProgress(runId, progress, "debate", `@${participant.handle} skipped.`, {
            participantLabel: `@${participant.handle}`,
            completed,
            total: participants.length
          });
          return;
        }
        // The User's server first (Д4, Д13): the message this turn answers is
        // on it, and the turn is taken here or asked of the member's device.
        let serverTurn: ServerTurnOpen = { kind: "none" };
        if (this.chat.serverLink.current) {
          try {
            serverTurn = await this.chat.serverTurns.openServerTurn(conversation, participant, triggerMessage, targetRunId, targetController.signal, options.ownServerTurn);
          } catch (error) {
            serverTurn = { kind: "skip", serverRunId: "", reason: error instanceof Error ? error.message : String(error) };
            if (!targetController.signal.aborted) warnings.push(`@${participant.handle} could not start: ${serverTurn.reason}`);
            else serverTurn = { kind: "stopped", serverRunId: "" };
          }
          if (serverTurn.kind === "stopped" || serverTurn.kind === "skip") {
            if (serverTurn.kind === "stopped" && !serverTurn.withdrawn && !isRequestWithdrawal(targetController.signal.reason) &&
              !turnShown(conversation, triggerMessage, participant, serverTurn.serverRunId)) {
              await this.chat.serverTurns.noteTurnStoppedBeforeStart(conversation, triggerMessage, participant);
            }
            this.chat.serverTurns.serverTurnOpens.delete(targetRunId);
            this.chat.activeRuns.unregisterTargetRun(targetRunId, targetController);
            writeGates.get(participant.id)?.markWritten();
            await this.chat.titles.clearAutoTitleEligibilityForTerminalRun(conversation, targetRunId);
            signal?.removeEventListener("abort", onParentAbort);
            completed += 1;
            emitProgress(runId, progress, "debate", `@${participant.handle} ${serverTurn.kind === "stopped" ? "stopped" : "skipped"}.`, {
              participantLabel: `@${participant.handle}`,
              completed,
              total: participants.length
            });
            return;
          }
        }
        // A scheduled task's post, a message from another chat, or an answer to
        // a card of the task it works on goes into the member's running turn at
        // once, as Send now takes it (CardAnswerTurns.joins).
        const turnReservation = this.chat.turnQueue.reserveTurnFor(conversation, participant, triggerMessage,
          this.chat.turnQueue.cardAnswers.joins(conversation, participant, triggerMessage));
        // Its CLI holds a message sent while the member works (behindMemberTurn)
        // where the CLI runs: a member on a machine says so on its own bubble
        // (turnQueued), which replaces this one; a local mark here would stay.
        // So does one to a member whose messages wait for her edit (QueueEdits.keepsOrder).
        const queuedHere = turnReservation.queued || (serverTurn.kind !== "remote" && (Boolean(turnReservation.behindMemberTurn) || this.chat.queueEdits.keepsOrder(conversation.id, participant.id)));
        // Its reply shows queued from now: taken back, it stops nothing (ActiveRuns.messageWaits).
        if (queuedHere && canLeaveQueue(triggerMessage, participant.id)) this.chat.activeRuns.waitingRunIds.add(targetRunId);
        // Pre-create the pending message inside the shared mutation queue, before
        // the per-participant turn queue wait, so the queued/streaming bubble is
        // visible immediately even if a prior same-participant turn is still running.
        const pendingMessage = createChatMessage(
          "participant",
          "",
          { id: participant.id, kind: participant.kind, label: `@${participant.handle}`, model: participant.model },
          {
            threadId: triggerMessage.metadata?.threadId ?? triggerMessage.id,
            parentMessageId: triggerMessage.id,
            chatThreadRootId: triggerMessage.metadata?.chatThreadRootId,
            sourceMessageId: triggerMessage.id,
            ...handledMembers(participant, triggerMessage),
            runId: targetRunId,
            queuedBehind: queuedHere ? { handle: participant.handle } : undefined,
            turnQueued: queuedHere ? true : undefined
          },
          "pending"
        );
        const pendingMessageIdOverride = options.pendingMessageIds?.get(participant.id);
        if (pendingMessageIdOverride) {
          pendingMessage.id = pendingMessageIdOverride;
        }
        if (serverTurn.kind === "remote") {
          // Shown here until the member's own device writes the real bubble.
          pendingMessage.metadata = { ...pendingMessage.metadata, serverPlaceholder: true, runId: serverTurn.serverRunId };
        }
        this.chat.activeRuns.setTargetRunPendingMessageId(targetRunId, pendingMessage.id);
        // Register the run as active before persisting the pending bubble, and keep the
        // persist inside the try so endChatRun always balances beginChatRun. Otherwise a
        // crash/refresh in the gap can observe a saved "pending" participant message
        // whose run id is not yet in activeRunIds and sweep it as "Interrupted".
        let reservationHandedOff = false;
        let runBegun = false;
        try {
          await this.chat.activeRuns.beginChatRun(conversation, targetRunId);
          runBegun = true;
          await options.onTargetRunBegun?.(participant.id, targetRunId);
          await this.chat.store.withChatMutation(conversation, async () => {
            // A machine-hosted turn reuses the desktop's bubble id, and that
            // bubble may already be in this copy through replication.
            const existingIndex = conversation.messages.findIndex((message) => message.id === pendingMessage.id);
            if (existingIndex >= 0) {
              conversation.messages[existingIndex] = pendingMessage;
            } else {
              // What the member's device will say of its reply, from the first frame.
              if (serverTurn.kind === "remote" && !queuedHere) Object.assign(pendingMessage.metadata ??= {}, remotePlaceholderMarks(conversation.messages, participant, triggerMessage, () => this.chat.remoteTurns.machinePendingOf(participant.homeMachineId)));
              conversation.messages.push(pendingMessage);
            }
            recordLastMessageByParticipant(conversation, pendingMessage);
            conversation.updatedAt = new Date().toISOString();
            this.chat.store.queueSnapshot(conversation);
          });
          void this.chat.store.waitForQueuedSave(conversation.id).finally(() => this.chat.activeRuns.comingMessageIds.delete(triggerMessage.id));
          if (papers) await papers;
          // One that is stopped by now, as an answer her next one took along, is not got ready: it only leaves the queue.
          const prompt = targetController.signal.aborted ? {} : await (prepared ??= prepare());
          reservationHandedOff = true;
          const messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, participant, triggerMessage, targetRunId, targetController.signal, progress, {
            warnings,
            ...prompt,
            promptContextScope: promptContextScopeForTrigger(triggerMessage),
            existingPendingMessage: pendingMessage,
            turnReservation,
            writeGate: writeGates.get(participant.id),
            ...(options.combinedTriggers ? { combinedTriggers: options.combinedTriggers } : {}),
            onPlaced: options.onTurnPlaced
          });
          if (this.chat.turnQueue.takeAnsweredTogether(targetRunId)) {
            // Another turn took its message in and answered it: that reply is the only one.
          } else if (serverTurn.kind === "remote") {
            // The member's own device wrote its reply and ran what follows it.
            await this.chat.serverPlaceholders.dropServerPlaceholder(conversation, pendingMessage.id);
          } else if (targetController.signal.aborted && !this.chat.activeRuns.sentNowRunIds.has(targetRunId)) {
            await this.discardStoppedTargetRun(conversation, targetRunId, participant, pendingMessage.id, targetController.signal.reason);
          } else {
            // A reply Send now cut short is a finished reply whose turn goes on.
            await appendCompletedTurn(participant, messages);
          }
        } catch (error) {
          if (this.chat.turnQueue.isJoinedRun(targetRunId)) {
            // Stopped with, or after, the turn that took its message in: what that turn says of the Stop stands for both.
          } else if (serverTurn.kind === "remote" && error instanceof RemoteTurnNotStartedError && !targetController.signal.aborted) {
            await this.chat.pendingReplies.finalizeFailedPrecreatedPendingMessage(conversation, pendingMessage.id, participant, new Error(error.message));
          } else if (serverTurn.kind === "remote") {
            await this.chat.serverPlaceholders.dropServerPlaceholder(conversation, pendingMessage.id);
            if (!targetController.signal.aborted) warnings.push(error instanceof Error ? error.message : String(error));
          } else if (targetController.signal.aborted) {
            await this.discardStoppedTargetRun(conversation, targetRunId, participant, pendingMessage.id, targetController.signal.reason);
          } else {
            await this.chat.pendingReplies.finalizeFailedPrecreatedPendingMessage(conversation, pendingMessage.id, participant, error);
            throw error;
          }
        } finally {
          signal?.removeEventListener("abort", onParentAbort);
          writeGates.get(participant.id)?.markWritten();
          if (!reservationHandedOff) {
            turnReservation.release();
          }
          if (runBegun) {
            await this.chat.activeRuns.endChatRun(conversation, targetRunId);
          }
          this.chat.activeRuns.unregisterTargetRun(targetRunId, targetController);
          this.chat.turnQueue.endJoinedRun(targetRunId);
        }
        completed += 1;
        emitProgress(runId, progress, "debate", `@${participant.handle} finished.`, {
          participantLabel: `@${participant.handle}`,
          completed,
          total: participants.length
        });
      })
    );
    await this.chat.chatHistory.ensureHistoryFiles(conversation);
  }

  private async discardStoppedTargetRun(
    conversation: Conversation,
    runId: string,
    participant: ChatParticipant,
    pendingMessageIdOverride?: string,
    /** Why its run stopped: its request withdrawn before the member took it
     *  (nobody was stopped). */
    stopReason?: unknown
  ): Promise<void> {
    const withdrawn = isRequestWithdrawal(stopReason);
    const memberStop = stopReason === MEMBER_STOP || this.chat.activeRuns.memberStoppedWaitingRunIds.has(runId);
    // Not by the archive, a member Stop, nor by a quit: its message is not
    // given to the member's later turns, and if it was taken back as it
    // waited (ActiveRuns.takenBackRunIds) nothing says it was stopped.
    const marks = stopReason !== ARCHIVE_STOP && !memberStop && !this.chat.appQuit.endsByQuit(runId);
    const takesBack = marks && this.chat.activeRuns.takenBackRunIds.has(runId);
    let left: ChatMessage | undefined;
    let droppedWaitingByMemberStop = memberStop && this.chat.activeRuns.memberStoppedWaitingRunIds.has(runId);
    const meta = this.chat.activeRuns.chatRunMeta.get(runId);
    const pendingMessageId = pendingMessageIdOverride ?? meta?.pendingMessageId;
    await this.chat.store.withChatMutation(conversation, async () => {
      let threadId: string | undefined;
      let chatThreadRootId: string | undefined;
      let keptStoppedParticipantMessage = false;
      let takenBack: ReturnType<typeof takenBackMark>;
      let sourceMessageId: string | undefined;
      if (pendingMessageId) {
        const idx = conversation.messages.findIndex((message) => message.id === pendingMessageId);
        if (idx >= 0) {
          const pending = conversation.messages[idx];
          sourceMessageId = pending.metadata?.sourceMessageId;
          threadId = pending.metadata?.threadId;
          chatThreadRootId = pending.metadata?.chatThreadRootId;
          if (marks) takenBack = takenBackMark(pending);
          if (pending.role === "participant" && pending.status === "pending") {
            if (memberStop && (pending.metadata?.queuedBehind || pending.metadata?.turnQueued)) {
              droppedWaitingByMemberStop = true;
            }
            removePendingBubble(conversation, pendingMessageId);
          } else if (pending.metadata?.queuedBehind || pending.metadata?.turnQueued) {
            const { queuedBehind: _queuedBehind, turnQueued: _turnQueued, ...metadata } = pending.metadata;
            conversation.messages[idx] = {
              ...pending,
              metadata: { ...metadata, ...takenBack }
            };
          }
          if (
            pending.role === "participant" &&
            pending.status === "error" &&
            (pending.metadata?.terminalReason === "user-stopped" || pending.metadata?.terminalReason === "stop-unconfirmed")
          ) {
            // An unconfirmed stop (Rule 2) stays as it is: no "stopped by user" line.
            keptStoppedParticipantMessage = true;
          }
        }
      }
      this.chat.approvalDecisions.markPendingAppToolApprovalsForRunTerminal(
        conversation,
        runId,
        `@${participant.handle} stopped before pending approval was resolved.`
      );
      // Send now stopped it for the message waiting behind it: its reply ends
      // as a turn that goes on, not as a Stop.
      if (!keptStoppedParticipantMessage && !withdrawn && !droppedWaitingByMemberStop && !this.chat.activeRuns.sentNowRunIds.has(runId)) {
        // A message taken back by its × before its member took it leaves the
        // queue and nothing else, as in the member's own CLI (takenBackLine).
        // A waiting run cancelled by a member Stop is dropped above without
        // writing a takenBack mark or a duplicate "stopped" line.
        conversation.messages.push(takesBack && takenBack?.takenBack
          ? takenBackLine(participant.handle, takenBack.takenBack, { threadId, chatThreadRootId })
          : createChatMessage("system", memberStoppedText(participant.handle, conversation.metadata.archived === true), undefined, { threadId, chatThreadRootId, ...takenBack }));
      }
      if (takesBack && sourceMessageId) left = removeTakenBackMessage(conversation, sourceMessageId);
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
    if (left) await this.chat.comments.giveBack(conversation.id, left);
  }

  ensureChatTurnController(
    conversation: Conversation,
    participant: ChatParticipant,
    runId: string,
    parentSignal: AbortSignal | undefined,
    message?: ChatMessage
  ): { signal: AbortSignal; cleanup: () => void } {
    const existingController = this.chat.activeRuns.firstChatRunController(runId);
    if (existingController && parentSignal === existingController.signal) {
      this.chat.activeRuns.chatRunMeta.set(runId, {
        conversationId: conversation.id,
        participantId: participant.id,
        participantHandle: participant.handle
      });
      this.chat.workingMembers.changed();
      return {
        signal: parentSignal,
        cleanup: () => {
          // The parent registration owns this controller and its metadata;
          // its final unregister announces the settled run exactly once.
        }
      };
    }
    const controller = new AbortController();
    const inheritedSignal = parentSignal ?? existingController?.signal;
    const abortFromInherited = (): void => controller.abort();
    if (inheritedSignal?.aborted) {
      controller.abort();
    } else {
      inheritedSignal?.addEventListener("abort", abortFromInherited, { once: true });
    }
    this.chat.activeRuns.registerTargetRun(runId, controller, {
      conversationId: conversation.id,
      participantId: participant.id,
      participantHandle: participant.handle,
      message
    });
    return {
      signal: controller.signal,
      cleanup: () => {
        inheritedSignal?.removeEventListener("abort", abortFromInherited);
        this.chat.activeRuns.unregisterTargetRun(runId, controller);
      }
    };
  }

  registerBackgroundRunController(runId: string, parentSignal: AbortSignal | undefined): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();
    const abortFromParent = (): void => {
      if (!controller.signal.aborted) {
        controller.abort();
      }
    };
    if (parentSignal?.aborted) {
      controller.abort();
    } else {
      parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    }
    this.chat.activeRuns.registerRunController(runId, controller);
    let cleaned = false;
    return {
      signal: controller.signal,
      cleanup: () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        parentSignal?.removeEventListener("abort", abortFromParent);
        this.chat.activeRuns.unregisterRunController(runId, controller);
      }
    };
  }
}
