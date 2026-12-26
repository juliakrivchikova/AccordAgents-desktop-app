import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { randomUUID } from "node:crypto";
import type {
  ChatMessage, ChatMessageMetadata, ChatParticipant, ChatParticipantRequestApprovalRequest, ChatParticipantRequestBatch,
  ChatParticipantRequestInput, ChatParticipantRequestItem, ChatParticipantRequestStatus, Conversation
} from "../../../../shared/types";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import {
  CHAT_PARTICIPANT_REQUEST_MAX_DEPTH_DEFAULT, CHAT_PARTICIPANT_REQUEST_PROMPT_MAX_CHARS_DEFAULT
} from "../../../../shared/chatParticipantRequests";
import { normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { isTakenBackReply } from "../../../../shared/waitingMessages";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { hasPendingPermissionApprovalForParticipantTurn } from "../approvals/approvalRecords";
import { participantForMentionHandle } from "../choices/mentions";
import {
  CHAT_ARCHIVED_INTERRUPTION, PARTICIPANT_REQUEST_CUT_BY_SEND_NOW, PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION, PARTICIPANT_REQUEST_STOPPED_BY_USER,
  PARTICIPANT_REQUEST_TAKEN_BACK
} from "../constants";
import { requesterReplyText } from "./delegationGroups";
import { answerThroughJoinedTurn, continuesTurn, settleJoinedTurnItem } from "./joinedTurns";
import { chatParticipants, participantForRun } from "../members/identity";
import { memberDeliveryWay } from "../members/roleRuntime";
import { CombinedTurnStopped } from "../turns/heldTurn";
import {
  awaitParticipantRequestRunner, formatParticipantRequestMessage, isOpenParticipantRequestStatus, normalizeParticipantRequest,
  participantRequestBatchForTool, participantRequestFailedToolResult, participantRequestLimitError, participantRequestSummary,
  participantRequestToolResult, recordPreparedParticipantRequest, rollupParticipantRequestStatus, settleRequestsAnsweredWith,
  updateParticipantRequestBatch
} from "./requestRecords";
import type { ParticipantRequestRunResult, PreparedParticipantRequest } from "./types";
import { MEMBER_STOP, requestStopText, servedRequestId } from "./requestAnswers";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor, ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Requests members send one another: asked, run and answered. */
export class ParticipantRequests {
  readonly participantRequestRunners = new Map<string, Promise<ParticipantRequestRunResult>>();
  /** The runs of each running request's targets here, by request message. */
  private readonly requestTargetRuns = new Map<string, Set<string>>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "appQuit" | "chatHistory" | "host" | "pendingReplies" | "requestChanges" | "requestRecovery" | "requesterResumes"
      | "requestSettling" | "selfCompaction" | "serverTurns" | "store" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress" | "settings">
  ) {}

  /** The runs of a request's targets this device runs or waits on. */
  targetRunsOf(requestMessageId: string): string[] {
    return [...this.requestTargetRuns.get(requestMessageId) ?? []];
  }

  queueParticipantRequestAutoResumes(conversationId: string, requestMessageIds: string[]): void {
    for (const requestMessageId of Array.from(new Set(requestMessageIds))) {
      void this.chat.requesterResumes.autoResumeParticipantRequest(conversationId, requestMessageId, this.deps.onReviewProgress).catch((error) => {
        void this.deps.debugLogs.write("chat.remote-run.participant-request-auto-resume.error", {
          conversationId,
          requestMessageId,
          message: error instanceof Error ? error.message : String(error)
        });
      });
    }
  }

  async requestParticipantsFromTool(
    actor: ChatAppMcpActor,
    rawRequest: unknown,
    /** Set by the app only (a delegated task given to a member already in the chat). */
    appOwned?: { title?: string; taskId?: string; taskPart?: boolean },
    /** The member's CLI gave up on the call (it cancelled it, its connection
     *  closed): an inline wait ends then, as when its time runs out. */
    abandoned?: AbortSignal
  ): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    this.chat.host.assertOwnsParticipant(requester);
    if (!hasChatAppToolCapability(actor.capabilities, "participants.request")) {
      return participantRequestFailedToolResult("This member is not allowed to request other members.");
    }

    // Prepared and recorded on the chat as saved now (refreshed by the
    // mutation), not on the copy read above: a member the User removed or
    // added meanwhile is neither asked nor written back.
    let prepared!: PreparedParticipantRequest;
    let pendingTargets: ChatParticipantRequestItem[] = [];
    let deliverRefused = false;
    const failure = await this.chat.store.withChatMutation(conversation, async () => {
      const requesterNow = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
      if (!requesterNow) {
        throw new Error("The requesting member is no longer in this chat.");
      }
      // Archived meanwhile: nothing new starts in it (its runs were stopped).
      if (conversation.metadata.archived === true) {
        return participantRequestFailedToolResult("The chat was archived: nothing new starts in it.");
      }
      try {
        const normalized = normalizeParticipantRequest(rawRequest);
        if (appOwned) normalized.requests = normalized.requests.map((request) => ({ ...request, ...appOwned }));
        // Only the chat's main session delivers a request now (the User,
        // 2026-11-27): a member's request never cuts another member's turn.
        deliverRefused = normalized.requests.some((request) => request.deliver === "now") && requesterNow.id !== mainSessionParticipantId(conversation.metadata);
        prepared = await this.prepareParticipantRequest(conversation, requesterNow, normalized, actor, "mcp");
      } catch (error) {
        return participantRequestFailedToolResult(error instanceof Error ? error.message : String(error));
      }
      recordPreparedParticipantRequest(conversation, requesterNow, prepared, actor);
      pendingTargets = prepared.batch.items.filter((item) => item.status === "pending_approval");
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      return undefined;
    });
    if (failure) {
      return failure;
    }
    // A Stop of the run that asked closes it (RequestSettling.stopQuestionsOfRun).
    if (prepared.batch.resumeRequester && actor.runId) this.chat.requestSettling.noteAskingRun(actor.runId);
    // Which way each busy target takes it, as things stand when it is asked.
    const delivery = prepared.batch.items.some((item) => item.deliver === "now") ? this.deliveryOf(conversation, prepared.batch) : undefined;
    const withDelivery = (extra: Record<string, unknown>): Record<string, unknown> => ({
      ...extra,
      ...(delivery ? { delivery } : {}),
      ...(deliverRefused ? { deliverRefused: "Only the chat's main session delivers a request now: this one waits its turn, as without deliver." } : {})
    });

    // An inline request's call ends here whichever way it does: its answers
    // came, its wait ran out or was cut, it threw. One whose answers did not
    // all come in it no longer holds its requester (inlineWaitEndedAt).
    let waitSettled = prepared.batch.resumeRequester;
    try {
      const hasRunningTargets = prepared.batch.items.some((item) => item.status === "running");
      if (!hasRunningTargets) {
        return participantRequestToolResult(conversation, prepared.requestMessage.id, withDelivery({
          status: prepared.batch.status,
          approvalRequired: pendingTargets.length > 0
        }));
      }

      const requesterProgress = actor.runId ? this.chat.activeRuns.runProgressCallbacks.get(actor.runId) : undefined;
      // The shared runner handles local targets here and delegates the others
      // to their homes, for tool requests and inferred requests alike. Each
      // target runs as its own run, so stopping the requester or one target
      // never stops the others.
      // An inline request is the requester's foreground work, as a foreground
      // subagent is in the CLI: stopping the requester stops it too. A request
      // answered in a fresh turn is background work and outlives the turn.
      const inlineParentSignal = prepared.batch.resumeRequester || !actor.runId
        ? undefined
        : this.chat.activeRuns.firstChatRunController(actor.runId)?.signal;
      const runner = this.startParticipantRequestRunner(
        conversation.id,
        prepared.requestMessage.id,
        prepared.batch.depth,
        requesterProgress,
        inlineParentSignal
      );
      // When replies come back in a fresh requester turn, there is nothing to
      // wait for here: holding the call open would only keep the requester busy
      // and unreachable. The bounded wait is for inline replies only.
      const result = prepared.batch.resumeRequester
        ? { timedOut: true as const }
        : await awaitParticipantRequestRunner(runner, prepared.timeoutMs, abandoned);
      if (result.timedOut) {
        if (!waitSettled) await this.endInlineWait(conversation.id, prepared.requestMessage.id);
        waitSettled = true;
        this.resumeRequesterWhenRunnerSettles(conversation.id, prepared.requestMessage.id, runner, requesterProgress);
        const latest = await this.chat.store.requireChat(conversation.id);
        return participantRequestToolResult(latest, prepared.requestMessage.id, withDelivery({ status: "running", approvalRequired: false }));
      }

      const latest = await this.chat.store.requireChat(conversation.id);
      const finished = await this.chat.store.withChatMutation(latest, async () => {
        const latestBatch = latest.messages.find((message) => message.id === prepared.requestMessage.id)?.metadata?.participantRequest;
        const hasUnfinishedItems = latestBatch?.items.some((item) => isOpenParticipantRequestStatus(item.status));
        const approvalRequired = latestBatch?.items.some((item) => item.status === "pending_approval") ?? false;
        let status = latestBatch?.status ?? result.result.batch.status;
        const now = new Date().toISOString();
        // Only an inline request (resumeRequester false) waits, so finished
        // replies here are returned in this same call.
        if (!hasUnfinishedItems) {
          const completedBatch = updateParticipantRequestBatch(latest, prepared.requestMessage.id, (batch) => ({
            ...batch,
            completedInToolCall: true,
            status: "completed",
            updatedAt: now
          }));
          status = completedBatch?.status ?? "completed";
          void this.deps.debugLogs.write("chat.participant-request.completed-in-tool-call", {
            conversationId: conversation.id,
            requestMessageId: prepared.requestMessage.id,
            batchId: completedBatch?.id ?? latestBatch?.id
          });
        } else {
          updateParticipantRequestBatch(latest, prepared.requestMessage.id, (batch) => batch.inlineWaitEndedAt
            ? batch
            : { ...batch, inlineWaitEndedAt: now, updatedAt: now });
        }
        await this.chat.store.saveConversation(latest);
        return { status, approvalRequired };
      });
      waitSettled = true;
      return participantRequestToolResult(latest, prepared.requestMessage.id, withDelivery(finished));
    } finally {
      if (!waitSettled) await this.endInlineWait(conversation.id, prepared.requestMessage.id);
    }
  }

  /** An inline request's call returned before all its answers came: its
   *  requester goes on with its turn, no longer held by the members it asked
   *  (inlineWaitEndedAt). A failed write leaves it held until its run ends. */
  private async endInlineWait(conversationId: string, requestMessageId: string): Promise<void> {
    try {
      const conversation = await this.chat.store.requireChat(conversationId);
      await this.chat.store.withChatMutation(conversation, async () => {
        const batch = conversation.messages.find((message) => message.id === requestMessageId)?.metadata?.participantRequest;
        if (!batch || batch.completedInToolCall || batch.inlineWaitEndedAt) return;
        const now = new Date().toISOString();
        updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({ ...current, inlineWaitEndedAt: now, updatedAt: now }));
        conversation.updatedAt = now;
        this.chat.store.queueSnapshot(conversation);
      });
    } catch (error) {
      void this.deps.debugLogs.write("chat.participant-request.inline-wait-end.error", {
        conversationId,
        requestMessageId,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** What a request asked with `deliver: "now"` does with each target it
   *  runs now: the requester is told which way it went. A target whose turn
   *  waits on its CLI's approval card has it answered "No, and tell it what
   *  to do differently" for the request first (MainApprovals). */
  private deliveryOf(conversation: Conversation, batch: ChatParticipantRequestBatch): Array<{ target: string; way: string; note: string }> {
    const participants = chatParticipants(conversation);
    return batch.items.filter((item) => item.status === "running" && item.deliver === "now").flatMap((item) => {
      const target = participants.find((participant) => participant.id === item.targetParticipantId);
      if (!target) return [];
      const activity = this.chat.turnQueue.memberActivity(conversation.id, target.id);
      const elsewhere = this.chat.host.runsHere(target) ? [] : [...this.chat.serverTurns.serverTurnStates.values()].filter((turn) =>
        turn.conversationId === conversation.id && turn.participantId === target.id);
      const busyElsewhere = elsewhere.some((turn) => turn.state === "claimed");
      const intoRunningTurn = memberDeliveryWay(target) === "into-running-turn";
      // A member on another device compacts there (its device orders its
      // turns as this one does): said as for a member here.
      const compactingElsewhere = elsewhere.some((turn) => turn.request?.kind === "compaction" && (turn.state === "requested" || turn.state === "claimed")) &&
        !(intoRunningTurn && elsewhere.some((turn) => turn.state === "claimed" && turn.request?.kind !== "compaction"));
      const handle = `@${target.handle}`;
      // Its own compaction waits or runs: the request runs right after it,
      // before the turn it goes on in (TurnQueue). Once that turn runs, it
      // works as in any turn: a request delivered now goes into it or cuts it.
      // A member whose CLI takes a message mid-turn takes it into the turn
      // that runs while its compaction waits for that turn to end, as into
      // any running turn: the compaction comes after.
      if ((activity.compacting && !(intoRunningTurn && activity.running === "turn")) || compactingElsewhere) {
        return [{ target: handle, way: "after-operation", note: `${handle} is compacting its context: it takes the request as soon as that is done, before anything else waiting for it.` }];
      }
      if (activity.running === "operation") {
        return [{ target: handle, way: "after-operation", note: `${handle} is being compacted, restarted or moved: it takes the request as soon as that ends, before anything else waiting for it.` }];
      }
      if (activity.running === "none" && !busyElsewhere) {
        return [{ target: handle, way: "started", note: `${handle} was not working: it starts on the request now.` }];
      }
      if (intoRunningTurn) {
        return [{
          target: handle,
          way: "into-running-turn",
          note: target.kind === "codex-cli"
            ? `${handle} is working: the request goes into its running turn now, as a message typed into Codex mid-turn (Codex steers the turn with it). If that turn waits on an approval card, the card is answered Cancel ("No, and tell Codex what to do differently") for your request and it takes the request at once. If Codex cannot take it there, its running turn is interrupted (what it wrote stays) and it goes on at once in the same session with this request.`
            : target.kind === "gemini-cli"
              ? `${handle} is working: the request goes into its running turn now, as Antigravity's own send-now does (the message joins the current turn and the agent reads it after its current step). If that turn waits on an approval card, the card is answered Deny for your request and it takes the request at once. If Antigravity cannot take it there, its running turn is interrupted (what it wrote stays) and it goes on at once in the same session with this request.`
              : target.kind === "grok-cli"
                ? `${handle} is working: the request goes into its running turn now, as Grok's own Send now does (it reads the message at its next tool call, or once the reply it is writing is done, in the same turn). If that turn waits on an approval card, the card is answered No for your request and it takes the request at once. If Grok cannot take it there, its running turn is interrupted (what it wrote stays) and it goes on at once in the same session with this request.`
                : `${handle} is working: the request goes into its running turn now, as a message typed into Claude Code mid-turn (it takes it at its next tool result; nothing it is doing is cut). If it waits on an approval card, the card is answered No for your request and it takes the request at once.`
        }];
      }
      const how = `${target.kind === "gemini-cli" ? "Antigravity on an API key" : "its CLI"} cannot take a message in the middle of a turn: its running turn is interrupted`;
      return [{
        target: handle,
        way: "interrupted-and-restarted",
        note: `${handle} is working, and ${how} (what it wrote stays, as after a Stop) and it goes on at once in the same session with this request. Work that was waiting for it runs after.`
      }];
    });
  }

  async participantRequestStatusForTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    const record = rawRequest && typeof rawRequest === "object" && !Array.isArray(rawRequest)
      ? rawRequest as { requestId?: unknown }
      : {};
    const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
    await this.chat.store.withChatMutation(conversation, async () => {
      let changed = false;
      for (const message of conversation.messages) {
        const batch = message.metadata?.participantRequest;
        if (!batch || (requestId && batch.id !== requestId)) {
          continue;
        }
        if (this.chat.requestRecovery.markOrphanedParticipantRequestInterrupted(conversation, message)) {
          changed = true;
        }
      }
      if (changed) {
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
      }
    });
    const batches = conversation.messages
      .map((message) => message.metadata?.participantRequest)
      .filter((batch): batch is ChatParticipantRequestBatch => Boolean(batch))
      .filter((batch) => requestId ? batch.id === requestId : batch.requesterParticipantId === requester.id)
      .slice(-10)
      .reverse();
    return {
      ok: true,
      // One request: its replies whole. The recent ones: each reply's final
      // text, so the list stays small.
      requests: batches.map((batch) => participantRequestBatchForTool(conversation, batch, { replyText: requestId ? "turn" : "final" })),
      ...(!requestId && batches.length > 0 ? { note: "Each reply here is its final text; replyTurnChars is the length of its whole turn's text. Pass requestId for one request's replies whole." } : {})
    };
  }

  async prepareParticipantRequest(
    conversation: Conversation,
    requester: ChatParticipant,
    normalized: { requests: ChatParticipantRequestInput[]; timeoutMs: number; resumeRequester: boolean },
    actor: ChatAppMcpActor,
    source: "mcp" | "inferred"
  ): Promise<PreparedParticipantRequest> {
    const batchId = randomUUID();
    const requesterDepth = actor.participantRequestDepth ?? 0;
    const depth = requesterDepth + 1;
    const chainRootId = actor.chainRootId ?? actor.triggerMessageId ?? batchId;
    // The request it answers now, if any: these answers resume it on that
    // one (requestAnswers), and its end closes this one.
    const trigger = actor.triggerMessageId ? conversation.messages.find((message) => message.id === actor.triggerMessageId) : undefined;
    const servesRequestId = source === "mcp" && normalized.resumeRequester ? servedRequestId(conversation, trigger, requester.id) : undefined;
    const maxDepth = await this.chatParticipantRequestMaxDepth();
    // A member asking the main session (and only it) is not held to the
    // chain limit: members ask the main session, not User, as often as they
    // need (docs/main-session.md).
    const mainId = mainSessionParticipantId(conversation.metadata);
    const chatMembers = chatParticipants(conversation);
    const asksMainSessionOnly = Boolean(mainId) && requester.id !== mainId &&
      normalized.requests.every((request) => participantForMentionHandle(chatMembers, request.target)?.id === mainId);
    const limitError = participantRequestLimitError(conversation, requester, actor, depth, maxDepth, chainRootId, asksMainSessionOnly);
    if (limitError) {
      throw new Error(limitError);
    }
    const promptMaxChars = await this.chatParticipantRequestPromptMaxChars();
    for (const request of normalized.requests) {
      if (request.prompt.length > promptMaxChars) {
        throw new Error(`Member request prompt for @${request.target} exceeds ${promptMaxChars} characters; it is rejected, not truncated.`);
      }
    }
    const permission = normalizeChatAgentPermissions(participantForRun(conversation, requester).permissions).requestParticipants;
    if (permission === "deny") {
      throw new Error(`Member requests are disabled for @${requester.handle}.`);
    }
    const requestStatus: ChatParticipantRequestStatus = permission === "allow" ? "running" : "pending_approval";
    const participants = chatParticipants(conversation);
    const targets = new Map<string, ChatParticipant>();
    const requests: ChatParticipantRequestInput[] = [];
    for (const request of normalized.requests) {
      const target = participantForMentionHandle(participants, request.target);
      if (!target) {
        throw new Error(`No member named @${request.target}.`);
      }
      if (target.id === requester.id) {
        throw new Error("A member cannot request itself.");
      }
      if (targets.has(target.id)) {
        // Said, never dropped: the member would get only the first.
        if (source === "mcp") throw new Error(`Two requests to @${target.handle} in one call: put them in one prompt, or ask in two calls.`);
        continue;
      }
      targets.set(target.id, target);
      requests.push({ ...request, target: target.handle });
    }
    if (targets.size === 0) {
      throw new Error("Member request did not include any runnable targets.");
    }

    const now = new Date().toISOString();
    const items: ChatParticipantRequestItem[] = Array.from(targets.values()).map((target) => {
      const request = requests.find((item) => item.target.toLowerCase() === target.handle.toLowerCase());
      return {
        targetParticipantId: target.id,
        targetHandle: target.handle,
        targetKind: target.kind,
        prompt: request?.prompt ?? "",
        ...(request?.title ? { title: request.title } : {}),
        reason: request?.reason,
        ...(request?.taskId ? { taskId: request.taskId, ...(request.taskPart ? { taskPart: true } : {}) } : {}),
        status: requestStatus,
        ...(source === "mcp" && request?.deliver === "now" && requester.id === mainId ? { deliver: "now" as const } : {}),
        createdAt: now,
        updatedAt: now
      };
    });
    const batch: ChatParticipantRequestBatch = {
      id: batchId,
      requesterParticipantId: requester.id,
      requesterHandle: requester.handle,
      source,
      resumeRequester: source === "inferred" ? true : normalized.resumeRequester,
      status: rollupParticipantRequestStatus(items),
      depth,
      requesterDepth,
      chainRootId,
      createdAt: now,
      updatedAt: now,
      triggerMessageId: actor.triggerMessageId,
      ...(actor.turnSegmentId ? { requesterTurnSegmentId: actor.turnSegmentId } : {}),
      ...(servesRequestId ? { servesRequestId } : {}),
      ...(actor.runId ? { requesterRunId: actor.runId } : {}),
      items
    };
    const requestMetadata: ChatMessageMetadata = {
      threadId: actor.triggerThreadId ?? actor.triggerMessageId ?? batchId,
      parentMessageId: actor.triggerMessageId,
      sourceMessageId: actor.triggerMessageId,
      participantRequest: batch
    };
    if (source === "inferred") {
      requestMetadata.hiddenFromTimeline = true;
      requestMetadata.chatThreadRootId = actor.triggerChatThreadRootId ?? actor.triggerMessageId;
    }
    const requestMessage = createChatMessage(
      "participant",
      formatParticipantRequestMessage(requester.handle, items),
      { id: requester.id, kind: requester.kind, label: `@${requester.handle}`, model: requester.model },
      requestMetadata
    );
    const request: ChatParticipantRequestApprovalRequest = {
      requests,
      resumeRequester: batch.resumeRequester,
      source,
      requestMessageId: requestMessage.id,
      batchId
    };
    return {
      request,
      requester,
      targets: Array.from(targets.values()),
      batch,
      requestMessage,
      summary: participantRequestSummary(requester.handle, Array.from(targets.values()).map((target) => target.handle)),
      timeoutMs: normalized.timeoutMs
    };
  }

  async chatParticipantRequestMaxDepth(): Promise<number> {
    return this.deps.settings.getChatParticipantRequestMaxDepth?.() ?? CHAT_PARTICIPANT_REQUEST_MAX_DEPTH_DEFAULT;
  }

  async chatParticipantRequestPromptMaxChars(): Promise<number> {
    return this.deps.settings.getChatParticipantRequestPromptMaxChars?.() ?? CHAT_PARTICIPANT_REQUEST_PROMPT_MAX_CHARS_DEFAULT;
  }

  startParticipantRequestRunner(
    conversationId: string,
    requestMessageId: string,
    depth: number,
    progress?: ProgressCallback,
    inlineParentSignal?: AbortSignal
  ): Promise<ParticipantRequestRunResult> {
    const existing = this.participantRequestRunners.get(requestMessageId);
    if (existing) {
      return existing;
    }
    const runnerProgress = progress ?? this.deps.onReviewProgress;
    this.chat.activeRuns.incrementBackgroundRunner(conversationId);
    const runner = this.runParticipantRequest(conversationId, requestMessageId, depth, runnerProgress, inlineParentSignal)
      .finally(() => {
        this.participantRequestRunners.delete(requestMessageId);
        this.chat.activeRuns.decrementBackgroundRunner(conversationId);
      });
    this.participantRequestRunners.set(requestMessageId, runner);
    return runner;
  }

  private startParticipantRequestRunnerAfterQueuedSave(
    conversationId: string,
    requestMessageId: string,
    depth: number,
    source: ChatParticipantRequestBatch["source"]
  ): void {
    void Promise.resolve()
      .then(async () => {
        await this.chat.store.waitForQueuedSave(conversationId);
        const runner = this.startParticipantRequestRunner(conversationId, requestMessageId, depth);
        this.resumeRequesterWhenRunnerSettles(conversationId, requestMessageId, runner, this.deps.onReviewProgress);
      })
      .catch((error) => {
        void this.deps.debugLogs.write("chat.participant-request.background-run.error", {
          conversationId,
          requestMessageId,
          source,
          message: error instanceof Error ? error.message : String(error)
        });
      });
  }

  startDeferredParticipantRequestRunners(
    conversationId: string,
    requests: Array<{ requestMessageId: string; depth: number; source: ChatParticipantRequestBatch["source"] }>
  ): void {
    for (const request of requests) {
      this.startParticipantRequestRunnerAfterQueuedSave(
        conversationId,
        request.requestMessageId,
        request.depth,
        request.source
      );
    }
  }

  private async runParticipantRequest(
    conversationId: string,
    requestMessageId: string,
    depth: number,
    progress?: ProgressCallback,
    /** Set only for an inline request: the requester's own run, whose Stop
     *  also stops these targets. */
    inlineParentSignal?: AbortSignal
  ): Promise<ParticipantRequestRunResult> {
    const warnings: string[] = [];
    const conversation = await this.chat.store.requireChat(conversationId);
    const requestMessage = conversation.messages.find((message) => message.id === requestMessageId);
    const batch = requestMessage?.metadata?.participantRequest;
    if (!requestMessage || !batch) {
      throw new Error("Member request message was not found.");
    }
    const participants = chatParticipants(conversation);
    // Every target runs as its own turn: here when it is this device's
    // member, otherwise on its own device, asked through the User's server
    // (runParticipantTurnSerialized), wherever the request was made.
    const runnableItems = batch.items.filter((item) => item.status === "running");
    const replies: ParticipantRequestRunResult["replies"] = [];
    await Promise.all(runnableItems.map(async (item) => {
      const target = participants.find((participant) => participant.id === item.targetParticipantId);
      if (!target) {
        const now = new Date().toISOString();
        updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
          ...current,
          items: current.items.map((candidate) => candidate.targetParticipantId === item.targetParticipantId
            ? { ...candidate, status: "failed", error: "Target member is no longer in this chat.", updatedAt: now }
            : candidate),
          updatedAt: now
        }));
        return;
      }
      let participantRequestsToRun: Array<{ requestMessageId: string; depth: number; source: ChatParticipantRequestBatch["source"] }> = [];
      let targetRunId: string | undefined;
      let targetRunBegun = false;
      let targetController: AbortController | undefined;
      // The parent's reason goes with it (the User's Stop, the chat's archiving).
      const abortFromInlineParent = (): void => targetController?.abort(inlineParentSignal?.reason);
      try {
        const requestRootId = participantRequestVisibleRootId(conversation.messages, requestMessage);
        const targetTriggerMessage: ChatMessage = {
          ...requestMessage,
          metadata: {
            ...requestMessage.metadata,
            chatThreadRootId: requestRootId
          }
        };
        // Every target is its own run: its Stop control stops only this
        // member, and nothing the requester does reaches it. It is a real
        // chat run from the start, so Stop all and a Stop from another window
        // reach it even while it still waits behind the member's own turn.
        // As in a mention fan-out, the run's Stop control exists before the
        // run is announced as active, so a Stop in between is never lost.
        targetRunId = randomUUID();
        targetController = new AbortController();
        if (inlineParentSignal?.aborted) {
          targetController.abort(inlineParentSignal.reason);
        } else {
          inlineParentSignal?.addEventListener("abort", abortFromInlineParent, { once: true });
        }
        this.chat.activeRuns.registerTargetRun(targetRunId, targetController, {
          conversationId: conversation.id,
          participantId: target.id,
          participantHandle: target.handle
        });
        const targetRuns = this.requestTargetRuns.get(requestMessageId) ?? new Set<string>();
        targetRuns.add(targetRunId);
        this.requestTargetRuns.set(requestMessageId, targetRuns);
        await this.chat.activeRuns.beginChatRun(conversation, targetRunId);
        targetRunBegun = true;
        const messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, target, targetTriggerMessage, targetRunId, targetController.signal, progress, {
          warnings,
          participantRequestDepth: depth,
          participantRequestBatchId: batch.id,
          chainRootId: batch.chainRootId,
          // Waiting for a busy member, it goes out with the requests waiting
          // next to it in one turn: not one delivered now (it does not wait),
          // nor one its requester's turn waits for (that turn's Stop stops it).
          ...(item.deliver !== "now" && !item.replyMessageId && !inlineParentSignal ? { combine: { chars: item.prompt.length, maxChars: await this.chatParticipantRequestPromptMaxChars() } } : {})
        });
        if (this.chat.turnQueue.takeAnsweredTogether(targetRunId)) {
          // Answered by the turn of a request it went out with: it ends as
          // that request does, with its reply.
          const settled = await this.linkAnsweredTogether(conversation, requestMessageId, target, messages[0]);
          const answer = settled?.replyMessageId ? conversation.messages.find((message) => message.id === settled.replyMessageId) : undefined;
          replies.push({ targetHandle: target.handle, messageId: settled?.replyMessageId, content: answer ? requesterReplyText(answer) : undefined, error: settled?.error });
          return;
        }
        let reply = messages[0];
        // A reply that asked to compact the member's context is not its
        // answer yet: the one it goes on to is (continueAfterSelfCompaction).
        let continues = false;
        // Its turn went on in the reply of a message delivered now (the CLI
        // took it mid-turn, or ran it right after cutting the turn): the
        // request waits for the answer that turn ends with (joinedTurns.ts).
        let joined = false;
        await this.chat.store.withChatMutation(conversation, async () => {
          participantRequestsToRun = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, target, messages);
          const waitingOnPermissionApproval = hasPendingPermissionApprovalForParticipantTurn(
            conversation,
            target,
            requestMessage.id,
            batch.id
          );
          const now = new Date().toISOString();
          const remoteReplyStillRunning = false;
          // A reply the User's quit ended is interrupted, as the requests the
          // quit itself ends are (endTurnsForQuit), however it ended first.
          const endedByQuit = this.chat.appQuit.endsByQuit(reply?.metadata?.runId) && reply?.metadata?.terminalReason === "user-stopped";
          // A reply a message delivered now joined (or cut short for it)
          // did not end the member's turn: the request waits for the reply
          // that ends it. One the User stopped meanwhile is interrupted. So
          // is a turn stopped before its member started (no reply at all),
          // here or on a machine alike; one that did not start otherwise failed.
          const notRun = !reply;
          // Withdrawn by its requester while it waited on its member's
          // device (RequestChanges): it did not run, and nobody stopped it.
          const withdrawal = notRun ? this.chat.requestChanges.withdrawalOf(targetRunId!) : undefined;
          const stopReason = withdrawal ?? targetController!.signal.reason;
          joined = !waitingOnPermissionApproval && continuesTurn(reply) &&
            (!targetController!.signal.aborted || this.chat.activeRuns.sentNowRunIds.has(targetRunId!));
          const stoppedByUser = reply?.metadata?.terminalReason === "user-stopped" || (reply?.metadata?.turnContinues === true && !joined) ||
            (notRun && (targetController!.signal.aborted || Boolean(withdrawal) || Boolean(this.chat.serverTurns.stoppedElsewhere(targetRunId!))));
          continues = !waitingOnPermissionApproval && !stoppedByUser && !joined && Boolean(reply?.metadata?.selfCompaction && reply.metadata.runId);
          // Its turn ended while requests it made answering this one will
          // resume it: the item waits, and ends by its later reply's mark
          // (RequestSettling), wherever the member runs.
          const waitsOnOwnQuestions = !waitingOnPermissionApproval && !stoppedByUser && !continues && !joined && reply?.status !== "error" &&
            reply?.metadata?.requestAnswer?.state === "interim";
          updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
            ...current,
            items: current.items.map((candidate) => candidate.targetParticipantId === item.targetParticipantId
              ? {
                  ...candidate,
                  status: waitingOnPermissionApproval || remoteReplyStillRunning || continues || joined || waitsOnOwnQuestions
                    ? "running"
                    : stoppedByUser
                      ? "interrupted"
                      : reply?.status === "error" || notRun
                        ? "failed"
                        : "answered",
                  replyMessageId: reply?.id,
                  error: waitingOnPermissionApproval || remoteReplyStillRunning || continues || joined || waitsOnOwnQuestions
                    ? undefined
                    : endedByQuit
                      ? PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION
                      : stoppedByUser
                        ? (reply?.metadata?.turnContinues === true || (notRun && this.chat.activeRuns.sentNowRunIds.has(targetRunId!))
                          ? PARTICIPANT_REQUEST_CUT_BY_SEND_NOW : this.stopText(conversation, targetRunId!, stopReason, reply))
                        : reply?.status === "error" ? reply.content : notRun ? `@${target.handle} did not start on this request.` : undefined,
                  updatedAt: now
                }
              : candidate),
            updatedAt: now
          }));
          this.chat.store.queueSnapshot(conversation);
        });
        // What it wrote before each compaction of its own; the last reply is
        // its answer.
        const earlier: ChatMessage[] = [];
        if (joined && reply) {
          const through = await answerThroughJoinedTurn(this.chat, conversation.id, target.id, reply, targetRunId,
            targetController.signal.aborted ? undefined : targetController.signal);
          reply = through.reply;
          earlier.push(...through.earlier);
          // The turn it went on in asked to compact the member's context:
          // its answer is the reply the member goes on to, as for its own turn.
          continues = !through.stopped && Boolean(reply.metadata?.selfCompaction && reply.metadata.runId) && reply.metadata?.terminalReason !== "user-stopped";
          if (!continues) await settleJoinedTurnItem(this.chat, conversation, requestMessageId, batch.id, target, through);
        }
        if (continues && reply) {
          const through = await this.chat.selfCompaction.answerThroughSelfCompactions(conversation.id, target.id, reply, targetController.signal);
          reply = through.reply;
          const throughEarlier = [...earlier, ...through.earlier];
          earlier.push(...through.earlier);
          await this.chat.selfCompaction.settleSelfCompactedItem(conversation, requestMessageId, batch.id, target, { ...through, earlier: throughEarlier });
        }
        replies.push({
          targetHandle: target.handle,
          messageId: reply?.id,
          content: reply ? [...earlier, reply].map((message) => requesterReplyText(message)).filter(Boolean).join("\n\n") : undefined,
          error: reply?.status === "error" ? reply.content
            // Cut short for a message the User sent now: what it wrote is not its answer.
            : reply?.metadata?.turnContinues === true ? `@${target.handle} was interrupted before it finished: it was sent a message to take now (by the User, or a request delivered now).`
            : !reply ? (this.chat.requestChanges.withdrawalOf(targetRunId) ? requestStopText(conversation, this.chat.requestChanges.withdrawalOf(targetRunId))
              : !targetController.signal.aborted && !this.chat.serverTurns.stoppedElsewhere(targetRunId) ? `@${target.handle} did not start on this request.`
              : this.chat.activeRuns.sentNowRunIds.has(targetRunId) ? PARTICIPANT_REQUEST_CUT_BY_SEND_NOW : this.stopText(conversation, targetRunId, targetController.signal.reason)) : undefined
        });
      } catch (error) {
        // A Stop that lands before any reply exists (the member still waits
        // for its turn, or its machine is still being prepared) ends here.
        // Or the reply it went out in was stopped before the member started.
        // Or the chat was archived before it began (beginChatRun refuses).
        const archivedBeforeStart = !targetRunBegun && conversation.metadata.archived === true;
        const stoppedBeforeStart = targetController?.signal.aborted === true || error instanceof CombinedTurnStopped || archivedBeforeStart;
        // Cut for a request delivered now, not stopped by the User.
        const cut = targetRunId !== undefined && this.chat.activeRuns.sentNowRunIds.has(targetRunId);
        const message = stoppedBeforeStart
          ? (cut ? PARTICIPANT_REQUEST_CUT_BY_SEND_NOW : archivedBeforeStart ? CHAT_ARCHIVED_INTERRUPTION : this.stopText(conversation, targetRunId, targetController?.signal.reason))
          : error instanceof Error ? error.message : String(error);
        const now = new Date().toISOString();
        updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
          ...current,
          items: current.items.map((candidate) => candidate.targetParticipantId === item.targetParticipantId
            ? { ...candidate, status: stoppedBeforeStart ? "interrupted" : "failed", error: message, updatedAt: now }
            : candidate),
          updatedAt: now
        }));
        replies.push({ targetHandle: target.handle, error: message });
      } finally {
        inlineParentSignal?.removeEventListener("abort", abortFromInlineParent);
        if (targetRunBegun && targetRunId) {
          await this.chat.activeRuns.endChatRun(conversation, targetRunId);
        }
        if (targetRunId && targetController) {
          this.chat.requestChanges.forgetRun(targetRunId);
          this.chat.activeRuns.unregisterTargetRun(targetRunId, targetController);
          this.chat.turnQueue.endJoinedRun(targetRunId);
          const targetRuns = this.requestTargetRuns.get(requestMessageId);
          targetRuns?.delete(targetRunId);
          if (targetRuns?.size === 0) this.requestTargetRuns.delete(requestMessageId);
        }
      }
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
      this.startDeferredParticipantRequestRunners(conversation.id, participantRequestsToRun);
    }));
    await this.chat.chatHistory.ensureHistoryFiles(conversation);
    // The runner's copy is as old as its last turn: the batch's final status
    // is recorded on the chat as saved now.
    const updatedBatch = await this.chat.store.saveChatChange(conversation, () => updateParticipantRequestBatch(conversation, requestMessageId, (current) => {
      const status = rollupParticipantRequestStatus(current.items);
      return {
        ...current,
        status: status === "answered" ? "answered" : status,
        updatedAt: new Date().toISOString()
      };
    })) ?? batch;
    return { batch: updatedBatch, replies };
  }

  /** Why a request's run was stopped: with its member, or taken back while it
   *  waited, here or on its member's device. */
  private stopText(conversation: Conversation, runId: string | undefined, reason: unknown, reply?: ChatMessage): string {
    const text = requestStopText(conversation, reason);
    if (text !== PARTICIPANT_REQUEST_STOPPED_BY_USER || reason === MEMBER_STOP) return text;
    const takenBack = reply ? isTakenBackReply(reply)
      : runId !== undefined && (this.chat.activeRuns.takenBackRunIds.has(runId) || this.chat.serverTurns.stoppedElsewhere(runId) === "message");
    return takenBack ? PARTICIPANT_REQUEST_TAKEN_BACK : text;
  }

  /** A request answered by the turn of a request before it, which it went
   *  out with (TurnQueue takeCombinableTurns): linked to that request
   *  (ChatParticipantRequestItem.answeredWith), it ends as that request's
   *  item for the member ends, with its reply, now if that one has ended
   *  already, otherwise whenever it does (after an approval, a compaction of
   *  the member's own), wherever it ends (settleRequestsAnsweredWith); its
   *  requester is resumed then (requesterResumes). Its own run ends now.
   *  The item as it is now. */
  private async linkAnsweredTogether(
    conversation: Conversation,
    requestMessageId: string,
    target: ChatParticipant,
    reply: ChatMessage | undefined
  ): Promise<ChatParticipantRequestItem | undefined> {
    const itemOf = (messageId: string | undefined) => conversation.messages.find((message) => message.id === messageId)?.metadata?.participantRequest?.items
      .find((item) => item.targetParticipantId === target.id);
    return this.chat.store.withChatMutation(conversation, async () => {
      const own = itemOf(requestMessageId);
      if (!own || !isOpenParticipantRequestStatus(own.status)) return own;
      const leadRequestMessageId = reply?.metadata?.sourceMessageId;
      const leadBatch = conversation.messages.find((message) => message.id === leadRequestMessageId)?.metadata?.participantRequest;
      const now = new Date().toISOString();
      updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
        ...current,
        items: current.items.map((candidate) => candidate.targetParticipantId !== target.id ? candidate
          // Its request gone (removed with its message): the reply answers it.
          : !leadBatch ? { ...candidate, status: reply?.status === "error" ? "failed" as const : "answered" as const, replyMessageId: reply?.id,
            error: reply?.status === "error" ? reply.content : undefined, updatedAt: now }
          : { ...candidate, answeredWith: { requestMessageId: leadRequestMessageId!, ...(reply?.id ? { replyMessageId: reply.id } : {}) }, updatedAt: now }),
        updatedAt: now
      }));
      // Ended already: it ends with it now.
      if (leadBatch && leadRequestMessageId) settleRequestsAnsweredWith(conversation, leadRequestMessageId, leadBatch);
      this.chat.store.queueSnapshot(conversation);
      return itemOf(requestMessageId);
    });
  }

  /** Background request: once every target is done, the requester gets a
   *  fresh turn with the answers. If the runner itself fails, the request is
   *  closed as failed and the requester is still resumed, so it never waits
   *  on a request that can no longer finish. */
  resumeRequesterWhenRunnerSettles(
    conversationId: string,
    requestMessageId: string,
    runner: Promise<ParticipantRequestRunResult>,
    progress?: ProgressCallback
  ): void {
    void runner
      .catch(async (error) => {
        const reason = error instanceof Error ? error.message : String(error);
        void this.deps.debugLogs.write("chat.participant-request.runner.error", { conversationId, requestMessageId, message: reason });
        const conversation = await this.chat.store.requireChat(conversationId);
        await this.chat.store.withChatMutation(conversation, async () => {
          const now = new Date().toISOString();
          updateParticipantRequestBatch(conversation, requestMessageId, (batch) => {
            const items = batch.items.map((item) => isOpenParticipantRequestStatus(item.status)
              ? { ...item, status: "failed" as const, error: item.error ?? reason, updatedAt: now }
              : item);
            return { ...batch, items, status: rollupParticipantRequestStatus(items), updatedAt: now };
          });
          conversation.updatedAt = now;
          this.chat.store.queueSnapshot(conversation);
        });
        // The resume reads stored state; it must see these items closed.
        await this.chat.store.waitForQueuedSave(conversationId);
      })
      .then(() => this.chat.requesterResumes.autoResumeParticipantRequest(conversationId, requestMessageId, progress))
      .catch((error) => {
        void this.deps.debugLogs.write("chat.participant-request.auto-resume.error", {
          conversationId,
          requestMessageId,
          message: error instanceof Error ? error.message : String(error)
        });
      });
  }
}
