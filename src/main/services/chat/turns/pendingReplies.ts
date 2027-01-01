import type {
  ChatAgentActivityEvent, ChatFileChanges, ChatMessage, ChatMessageMetadata, ChatOpenedSite, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantSession,
  ChatProcessingTranscript, Conversation, ParticipantConfig
} from "../../../../shared/types";
import { liveRunPositions } from "./liveRunPositions";
import { MAIN_SESSION_ROLE_ID } from "../../../../shared/mainSession";
import { withoutNothingNewYet } from "../../../../shared/nothingNew";
import { withOpenedSite } from "../../../../shared/openedSites";
import { applyPlanOp, planSteps, type PlanStep } from "../../../../shared/taskPlan";
import type { CliAgentOutputEvent } from "../../cliAgents";
import { claudeTaskListPlan } from "../../cliAgents/claude/claudeTaskList";
import type { ParticipantRunResult } from "../../providers";
import { chatSkillMentions } from "../choices/mentions";
import { chatParticipants } from "../members/identity";
import { isKnownRoleRuntime } from "../members/roleRuntime";
import { recordLastMessageByParticipant, upsertCompletedMessage } from "../store/lastMessages";
import { removePendingBubble } from "../store/mergeStoredChat";
import { appendTurnFinishedNote } from "../store/messages";
import { hasSelectedSkillFinalStatus } from "./promptSections";
import {
  appendChatActivity, emitProgress, failedPrecreatedPendingMessageContent, processingTranscriptFromContent,
  withCliStartedReplyStart, type CliStartedReply
} from "./replyMessages";
import { BegunCalls } from "./begunCalls";
import { TurnFileEdits } from "./turnFileEdits";
import type { ChatActivityAccumulator } from "./types";
import type { ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

const CHAT_PROGRESS_FLUSH_INTERVAL_MS = 100;

/** How many turns that go on in another reply keep their edits for it. */
const CONTINUING_TURN_EDITS_KEPT = 50;

/** The reply bubble of a running turn: made, filled while the member works, finished. */
export class PendingReplies {
  /** Where each live run's streamed text and activity stand now, so a post
   *  or a card made during the turn is placed in order with them
   *  (interimPosts.ts, replyCards.ts). */
  readonly liveRunPositions = liveRunPositions;
  /** The edits of replies whose turn goes on in another reply (turnContinues),
   *  by their run: the reply that ends the turn takes them (TurnFileEdits.continueFrom). */
  private readonly continuingTurnEdits = new Map<string, TurnFileEdits>();
  /** How each live run takes a site opened for its member in the app's own browser. */
  private readonly siteTakers = new Map<string, (site: ChatOpenedSite) => void>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "agentEnvironment" | "approvalDecisions" | "autoWatch" | "choiceExpiry" | "inferredRequests"
      | "participantRequests" | "store"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs">
  ) {}

  async prepareExistingPendingMessageForRun(
    conversation: Conversation,
    existingPendingMessage: ChatMessage,
    cliParticipant: ParticipantConfig,
    triggerMessage: ChatMessage,
    continuation: boolean,
    inferenceContext: {
      turnSegmentId: string;
      participantRequestDepth: number;
      participantRequestBatchId?: string;
      chainRootId?: string;
      /** Requests that went out with the trigger (TurnQueue takeCombinableTurns). */
      combinedRequestMessageIds?: string[];
      /** Delivered now: the member's turns running then. */
      continuesRunIds?: string[];
    },
    queue: { keepQueued: boolean } = { keepQueued: false }
  ): Promise<ChatMessage> {
    let pendingMessage = existingPendingMessage;
    await this.chat.store.withChatMutation(conversation, async () => {
      const existingIndex = conversation.messages.findIndex((message) => message.id === existingPendingMessage.id);
      pendingMessage = existingIndex >= 0 ? conversation.messages[existingIndex] : existingPendingMessage;
      this.chat.approvalDecisions.resolveSupersededParticipantInteractions(conversation, cliParticipant.id, pendingMessage.id);
      pendingMessage.participantId = cliParticipant.id;
      pendingMessage.participantLabel = cliParticipant.label;
      const metadata: ChatMessageMetadata = {
        ...pendingMessage.metadata,
        requesterParticipantId: continuation ? triggerMessage.participantId : pendingMessage.metadata?.requesterParticipantId,
        approvedContinuation: continuation || pendingMessage.metadata?.approvedContinuation,
        turnSegmentId: inferenceContext.turnSegmentId,
        participantRequestDepth: inferenceContext.participantRequestDepth,
        ...(inferenceContext.participantRequestBatchId !== undefined
          ? { participantRequestBatchId: inferenceContext.participantRequestBatchId }
          : {}),
        ...(inferenceContext.chainRootId !== undefined
          ? { participantRequestChainRootId: inferenceContext.chainRootId }
          : {}),
        ...(inferenceContext.combinedRequestMessageIds?.length ? { combinedRequestMessageIds: inferenceContext.combinedRequestMessageIds } : {}),
        ...(inferenceContext.continuesRunIds?.length ? { continuesRunIds: inferenceContext.continuesRunIds } : {})
      };
      if (!queue.keepQueued) {
        if (metadata.queuedBehind || metadata.turnQueued) {
          // It waited behind the member's turn before it: its own turn starts now.
          metadata.turnStartedAt = new Date().toISOString();
          metadata.takenAt ??= metadata.turnStartedAt;
        }
        delete metadata.queuedBehind;
        delete metadata.turnQueued;
      }
      pendingMessage.metadata = Object.keys(metadata).length > 0 ? metadata : undefined;
      if (existingIndex >= 0) {
        conversation.messages[existingIndex] = pendingMessage;
      } else {
        conversation.messages.push(pendingMessage);
      }
      this.chat.choiceExpiry.noteChoiceExpiry(conversation);
      recordLastMessageByParticipant(conversation, pendingMessage);
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
    return pendingMessage;
  }

  /** The reply's start as its CLI said (cliStartedReplyStart), in the chat. */
  async noteCliStartedReply(conversation: Conversation, pendingMessageId: string, started: CliStartedReply): Promise<void> {
    await this.chat.store.withChatMutation(conversation, async () => {
      const index = conversation.messages.findIndex((message) => message.id === pendingMessageId);
      const reply = index >= 0 ? conversation.messages[index] : undefined;
      if (!reply || reply.role !== "participant") {
        return;
      }
      if (reply.status !== "pending") {
        // It already ended: only its queue marks go, if any are left.
        if (!reply.metadata?.queuedBehind && !reply.metadata?.turnQueued) return;
        const { queuedBehind: _queuedBehind, turnQueued: _turnQueued, ...metadata } = reply.metadata;
        reply.metadata = metadata;
      } else {
        reply.metadata = withCliStartedReplyStart(reply.metadata, started);
      }
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
  }

  async finalizeFailedPrecreatedPendingMessage(
    conversation: Conversation,
    pendingMessageId: string,
    participant: ChatParticipant,
    error: unknown
  ): Promise<void> {
    await this.chat.store.withChatMutation(conversation, async () => {
      const existingIndex = conversation.messages.findIndex((message) => message.id === pendingMessageId);
      if (existingIndex < 0) {
        return;
      }
      const pendingMessage = conversation.messages[existingIndex];
      if (pendingMessage.role !== "participant" || pendingMessage.status !== "pending") {
        return;
      }
      const metadata: ChatMessageMetadata = { ...pendingMessage.metadata };
      delete metadata.queuedBehind;
      delete metadata.turnQueued;
      pendingMessage.metadata = Object.keys(metadata).length > 0 ? metadata : undefined;
      pendingMessage.status = "error";
      if (!pendingMessage.content.trim()) {
        pendingMessage.content = failedPrecreatedPendingMessageContent(participant, error);
      }
      conversation.messages[existingIndex] = pendingMessage;
      recordLastMessageByParticipant(conversation, pendingMessage);
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
  }

  /** The bubble that showed a message waiting for the member goes: another turn took the message in (TurnQueue.takeInto). */
  async dropWaitingBubble(conversation: Conversation, pendingMessageId: string): Promise<void> {
    await this.chat.store.withChatMutation(conversation, async () => {
      if (!removePendingBubble(conversation, pendingMessageId)) return;
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
  }

  async finalizePendingParticipantMessage(
    conversation: Conversation,
    participant: ChatParticipant,
    pendingMessage: ChatMessage
  ): Promise<void> {
    let participantRequestsToRun: Array<{ requestMessageId: string; depth: number; source: ChatParticipantRequestBatch["source"] }> = [];
    await this.chat.store.withChatMutation(conversation, async () => {
      // After refresh-then-merge, the pendingMessage object may or may not be in
      // conversation.messages. mergeStoredChatMessages prefers our in-memory
      // reference when ids match, so the in-place updates (content/status) are
      // preserved. upsertCompletedMessage re-appends when missing and repairs a
      // stale-recovery placeholder for the same id, carrying its reactions over.
      const accepted = upsertCompletedMessage(conversation, pendingMessage)
        ? [pendingMessage]
        : [];
      await this.chat.agentEnvironment.recordSuccessfulAssistantProviderForMessages(conversation, participant, accepted);
      participantRequestsToRun = await this.chat.inferredRequests.createImplicitParticipantRequestApproval(conversation, participant, accepted);
      appendTurnFinishedNote(conversation, accepted);
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
    this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, participantRequestsToRun);
  }

  async appendParticipantTurnMessages(
    conversation: Conversation,
    turnParticipant: ChatParticipant,
    messages: ChatMessage[]
  ): Promise<Array<{ requestMessageId: string; depth: number; source: ChatParticipantRequestBatch["source"] }>> {
    // Its settings as saved now (callers refresh first): a "Request other
    // members" the User changed while the turn ran decides what its reply may
    // ask of others.
    const participant = chatParticipants(conversation).find((item) => item.id === turnParticipant.id) ?? turnParticipant;
    const accepted: ChatMessage[] = [];
    for (const message of messages) {
      if (upsertCompletedMessage(conversation, message)) {
        accepted.push(message);
      }
    }
    // Only infer participant requests from messages we actually appended/replaced.
    // A declined late message (e.g. a user-stopped run finishing) must not spawn
    // implicit request approvals from content the user never sees.
    const participantRequestsToRun = await this.chat.inferredRequests.createImplicitParticipantRequestApproval(conversation, participant, accepted);
    appendTurnFinishedNote(conversation, accepted);
    if (accepted.length > 0 && !this.chat.activeRuns.chatHasLiveWork(conversation.id)) {
      this.chat.autoWatch.scheduleAutoWatchEvaluation(conversation.id, "participant-output");
    }
    return participantRequestsToRun;
  }

  logMissingSelectedSkillStatus(
    triggerMessage: ChatMessage,
    participant: ChatParticipant,
    pendingMessage: ChatMessage,
    runId: string
  ): void {
    const selectedSkills = chatSkillMentions(triggerMessage);
    if (selectedSkills.length === 0 || hasSelectedSkillFinalStatus(pendingMessage.content)) {
      return;
    }
    void this.deps.debugLogs.write("chat.skill.status_missing", {
      runId,
      triggerMessageId: triggerMessage.id,
      participantId: participant.id,
      participantHandle: participant.handle,
      messageId: pendingMessage.id,
      selectedSkills: selectedSkills.map((skill) => ({
        displayName: skill.displayName,
        frontmatterName: skill.frontmatterName
      }))
    });
  }

  applyCliRunMetadata(
    session: ChatParticipantSession,
    result: ParticipantRunResult,
    participant: ChatParticipant,
    warnings: string[],
    /** The chat says it another way when the session was started anew (a
     *  fork's line): no warning then. */
    restartSaid = false
  ): void {
    if (isKnownRoleRuntime(result.roleRuntime)) {
      session.roleRuntime = result.roleRuntime;
    }
    if (result.appMcpClientFailed) {
      session.sessionId = "";
      session.appMcpClientGeneration = (session.appMcpClientGeneration ?? 0) + 1;
      void this.deps.debugLogs.write("chat.app-mcp-client-invalidated", {
        participantId: participant.id,
        participantHandle: participant.handle,
        appMcpClientGeneration: session.appMcpClientGeneration
      });
    } else if (result.sessionId && !(session.forkFrom && result.sessionId === session.forkFrom.sessionId)) {
      session.sessionId = result.sessionId;
      delete session.forkFrom;
    }
    if (result.sessionRestarted && !restartSaid) {
      const warning = `@${participant.handle}: previous CLI session was unavailable, so a new session was started from saved chat context.`;
      if (!warnings.includes(warning)) {
        warnings.push(warning);
      }
    }
    for (const warning of result.warnings ?? []) {
      warnings.push(warning);
    }
  }

  /** A member opened a page in the app's own browser during this run. */
  noteOpenedSite(runId: string | undefined, site: ChatOpenedSite): void {
    if (runId) this.siteTakers.get(runId)?.(site);
  }

  createAgentProgressSink(
    runId: string,
    progress: ProgressCallback | undefined,
    participant: ChatParticipant,
    messageId: string,
    mobileEventId?: string,
    /** The member's plan as its last reply left it (its CLI goes on from it). */
    seedPlan?: PlanStep[]
  ): {
    emit: (event: CliAgentOutputEvent) => void;
    beginAttempt: () => void;
    finish: () => void;
    activityEvents: () => ChatAgentActivityEvent[];
    /** A reply's metadata with the run's tool rows, plan and opened sites. */
    withActivity: (metadata: ChatMessage["metadata"]) => ChatMessage["metadata"];
    /** Reads the files the run's edits changed, for fileChanges (at the turn's end; paths are shown relative to
     *  `baseDir`), with those of the earlier parts of its turn (`continues`:
     *  their runs). Once per run, like passFileEditsOn. */
    readFileChanges: (baseDir: string | undefined, options?: { continues?: readonly string[]; machine?: ChatFileChanges["machine"] }) => Promise<void>;
    /** The run's reply ends a part of a turn that goes on in another reply:
     *  its edits go to the reply that ends the turn, not on a card of its own. */
    passFileEditsOn: (continues?: readonly string[]) => void;
    fileChanges: () => ChatFileChanges | undefined;
    processingTranscript: (capturedAt: string) => ChatProcessingTranscript | undefined;
  } {
    const participantLabel = `@${participant.handle}`;
    let finished = false;
    // What its CLI wrote so far, and that as it is shown (nothingNew.ts).
    let written = "";
    let cumulative = "";
    const shown = participant.roleConfigId === MAIN_SESSION_ROLE_ID ? withoutNothingNewYet : (text: string): string => text;
    let activity: ChatActivityAccumulator = {
      events: [],
      sequence: 0,
      omittedCount: 0
    };
    const begunCalls = new BegunCalls();
    let begunTimer: NodeJS.Timeout | undefined;
    let lastFlush = 0;
    let pendingTimer: NodeJS.Timeout | undefined;
    let dirty = false;
    let plan: PlanStep[] | undefined;
    let planAt: string | undefined;
    // Kept across a retry's new attempt: an edit made before it is on disk.
    const fileEdits = new TurnFileEdits();
    let fileChanges: ChatFileChanges | undefined;
    let fileEditsSettled = false;
    // The edits of the earlier parts of this run's turn (runs whose reply went on in this one).
    const takeEarlierParts = (continues: readonly string[] | undefined): void => {
      for (const earlierRunId of continues ?? []) {
        const earlier = this.continuingTurnEdits.get(earlierRunId);
        if (!earlier) continue;
        this.continuingTurnEdits.delete(earlierRunId);
        fileEdits.continueFrom(earlier);
      }
    };
    let openedSites: ChatOpenedSite[] = [];
    const takeSite = (site: ChatOpenedSite): void => { openedSites = withOpenedSite(openedSites, site); };
    this.siteTakers.set(runId, takeSite);
    const position = (): { contentLength: number; activitySequence: number } => ({
      contentLength: cumulative.length,
      activitySequence: activity.sequence
    });
    this.liveRunPositions.set(runId, position);

    const flush = (): void => {
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = undefined;
      }
      if (finished || !dirty) {
        return;
      }
      dirty = false;
      lastFlush = Date.now();
      if (!progress) {
        return;
      }
      const partialContent = cumulative ? cumulative : undefined;
      const steps = begunCalls.over(activity, runId, cumulative.length || undefined, lastFlush);
      awaitBegunCalls();
      emitProgress(runId, progress, "debate", `${participantLabel} is responding.`, {
        participantLabel,
        agentProgress: {
          participantId: participant.id,
          participantLabel,
          state: "running",
          messageId,
          activity: steps.label,
          activityEvents: steps.events,
          ...(plan ? { plan: planSteps(plan), ...(planAt ? { planAt } : {}) } : {}),
          partialContent,
          ...(mobileEventId ? { mobileEventId } : {})
        }
      });
    };

    // A call being written shows, or its words give way to its row's own, with no event of the run.
    const awaitBegunCalls = (): void => {
      clearTimeout(begunTimer);
      const wait = finished ? undefined : begunCalls.nextChangeIn(Date.now());
      if (wait === undefined) return;
      begunTimer = setTimeout(() => { dirty = true; flush(); }, wait);
      begunTimer.unref?.();
    };

    const scheduleFlush = (): void => {
      if (finished || pendingTimer) {
        return;
      }
      const throttleMs = CHAT_PROGRESS_FLUSH_INTERVAL_MS;
      const elapsed = Date.now() - lastFlush;
      if (elapsed >= throttleMs) {
        flush();
      } else {
        pendingTimer = setTimeout(flush, throttleMs - elapsed);
        pendingTimer.unref?.();
      }
    };

    const emitNow = (event: CliAgentOutputEvent): void => {
      if (finished) {
        return;
      }
      if (event.fileEdit) {
        fileEdits.add(event.fileEdit);
        if (!event.text.trim()) return;
      }
      if (event.openedSite) {
        takeSite(event.openedSite);
        if (!event.text.trim()) return;
      }
      if (event.planOp) {
        plan = applyPlanOp(plan ?? seedPlan ?? [], event.planOp);
        planAt = new Date().toISOString();
        dirty = true;
        flush();
        if (!event.text.trim()) return;
      }
      if (event.kind === "text") {
        written = event.cumulative ?? written + event.text;
        const next = shown(written);
        if (next === cumulative) {
          return;
        }
        cumulative = next;
        dirty = true;
        scheduleFlush();
        return;
      }
      const begunChanged = begunCalls.note(event, Date.now());
      if (event.activityBegun) return awaitBegunCalls();
      const nextActivity = appendChatActivity(runId, activity, event, {
        afterContentLength: cumulative.length > 0 ? cumulative.length : undefined
      });
      if (nextActivity === activity && !begunChanged) {
        return;
      }
      activity = nextActivity;
      dirty = true;
      // Tool/status transitions are observable states, not replaceable text.
      flush();
    };

    const beginAttempt = (): void => {
      if (finished) {
        return;
      }
      written = "";
      cumulative = "";
      begunCalls.clear();
      activity = {
        events: [],
        sequence: 0,
        omittedCount: 0
      };
      // Emit a snapshot so the renderer clears any prior partial content on retry.
      dirty = true;
      flush();
    };

    const finish = (): void => {
      if (finished) {
        return;
      }
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = undefined;
      }
      // Retain the final text/tool snapshot before the finished marker clears
      // live rendering; the machine channel must not lose the last short burst.
      // A call still being written is never made: its row goes.
      if (begunCalls.clear()) dirty = true;
      flush();
      finished = true;
      clearTimeout(begunTimer);
      if (this.liveRunPositions.get(runId) === position) {
        this.liveRunPositions.delete(runId);
      }
      if (this.siteTakers.get(runId) === takeSite) this.siteTakers.delete(runId);
      if (!progress) {
        return;
      }
      emitProgress(runId, progress, "debate", `${participantLabel} finished.`, {
        participantLabel,
        agentProgress: {
          participantId: participant.id,
          participantLabel,
          state: "finished",
          messageId,
          ...(mobileEventId ? { mobileEventId } : {})
        }
      });
    };

    return {
      emit: emitNow,
      beginAttempt,
      finish,
      activityEvents: () => activity.events,
      withActivity: (metadata) => ({
        ...metadata,
        ...(activity.events.length > 0 ? { activityEvents: activity.events } : {}),
        ...(plan ? { plan } : {}),
        ...(openedSites.length > 0 ? { openedSites } : {})
      }),
      readFileChanges: async (baseDir, options) => {
        if (fileEditsSettled) return;
        fileEditsSettled = true;
        takeEarlierParts(options?.continues);
        if (fileEdits.size === 0) return;
        const read = await fileEdits.read(baseDir).catch(() => undefined);
        fileChanges = read && options?.machine ? { ...read, machine: options.machine } : read;
      },
      passFileEditsOn: (continues) => {
        if (fileEditsSettled) return;
        fileEditsSettled = true;
        takeEarlierParts(continues);
        if (fileEdits.size === 0) return;
        this.continuingTurnEdits.set(runId, fileEdits);
        // A turn whose last part never came (its message failed to start) leaves its entry: the oldest go.
        for (const key of this.continuingTurnEdits.keys()) {
          if (this.continuingTurnEdits.size <= CONTINUING_TURN_EDITS_KEPT) break;
          this.continuingTurnEdits.delete(key);
        }
      },
      fileChanges: () => fileChanges,
      processingTranscript: (capturedAt: string) => processingTranscriptFromContent(cumulative, capturedAt, {
        omittedActivityEventCount: activity.omittedCount
      })
    };
  }
}

/** The plan a member's turn goes on from: its CLI's own task list where the
 *  CLI keeps one on this device (Claude Code), else what its last reply left. */
export async function memberPlanSeed(messages: readonly ChatMessage[], participant: Pick<ChatParticipant, "id" | "kind">, sessionId: string | undefined): Promise<PlanStep[] | undefined> {
  const own = participant.kind === "claude-code" ? await claudeTaskListPlan(sessionId).catch(() => undefined) : undefined;
  return own ?? latestMemberPlan(messages, participant.id);
}

/** The plan a member's last reply left (its CLI's task list goes on from it). */
export function latestMemberPlan(messages: readonly ChatMessage[], participantId: string): PlanStep[] | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.participantId === participantId && message.metadata?.plan) return message.metadata.plan;
  }
  return undefined;
}

/** A reply's changed files at its end (settleReplyFileChanges' sink). */
type FileChangesSink = Pick<ReturnType<PendingReplies["createAgentProgressSink"]>, "readFileChanges" | "passFileEditsOn" | "fileChanges">;

/**
 * The files a reply changed, once it has ended: read and kept with it
 * (metadata.fileChanges, with those of the earlier parts of its turn), or,
 * when its turn goes on in another reply (turnContinues), passed on to the
 * reply that ends the turn. Called where a turn ends, however it ended (a
 * failed or stopped turn's edits are on disk too); the first call settles it.
 */
export async function settleReplyFileChanges(
  sink: FileChangesSink,
  message: ChatMessage,
  baseDir: string | undefined,
  options: { continues?: readonly string[]; machine?: ChatFileChanges["machine"] }
): Promise<void> {
  if (message.metadata?.turnContinues) {
    sink.passFileEditsOn(options.continues);
    return;
  }
  await sink.readFileChanges(baseDir, options);
  const fileChanges = sink.fileChanges();
  if (fileChanges && !message.metadata?.fileChanges) message.metadata = { ...message.metadata, fileChanges };
}
