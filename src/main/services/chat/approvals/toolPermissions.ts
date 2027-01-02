import { storedAttached, withAttachedNamed } from "../../../../shared/attached";
import {
  CLAUDE_EXIT_PLAN_MODE_TOOL, CLAUDE_PLAN_APPROVAL_TITLE, CLAUDE_PLAN_KEEP_PLANNING_ID, CLAUDE_REJECT_STOP, claudePlanApprovalFromToolInput,
  claudePlanApprovalOption, claudePlanRejectionMessage, isClaudePlanApprovalRequest
} from "../../../../shared/claudePlanApproval";
import {
  CLAUDE_ASK_USER_QUESTION_TOOL, chatUserQuestionSet, claudeUserQuestionFromToolInput, keptUserQuestionAnswers, normalizeUserQuestionAnswers,
  userQuestionAnswersSummary, userQuestionSummary
} from "../../../../shared/userQuestions";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ChatAppToolApproval, ChatParticipant, Conversation, RespondToChatAppToolApprovalRequest } from "../../../../shared/types";
import { normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { CliAgentRunner } from "../../cliAgents";
import { APP_TOOL_PERMISSION_TOOL } from "../../appMcp";
import { APP_TOOL_PERMISSION_WAIT_MS } from "../../../../shared/appMcpToolContracts";
import { CLI_AGENT_RUN_TIMEOUT_DEFAULT_MS } from "../../../../shared/cliAgentRunSettings";
import { PLAN_USAGE_CLI_NAMES } from "../../../../shared/planUsage";
import {
  browserPermissionUse, chatToolPermissionIsScoped, chatToolPermissionScopeSummary, normalizeChatToolPermissionScope
} from "../../../../shared/toolPermissionScope";
import {
  chatAppToolApprovals, isToolPermissionRequest, newAppToolApproval, questionLeftOpen, saveDecisionNotReceived, upsertAppToolApproval,
  upsertAppToolApprovalPolicy
} from "./approvalRecords";
import {
  chatWorkingDirectory, prepareToolPermissionRequest, toolPermissionAllowed, toolPermissionApprovalForOccurrence,
  toolPermissionDecisionForApproval, toolPermissionPolicyFor
} from "./toolPermissionRules";
import type { PreparedToolPermission, ToolPermissionDecision } from "./types";
import { chatParticipants } from "../members/identity";
import { laterThan } from "../members/removalRules";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor, ChatApprovalExecutionGuard, ProgressCallback } from "../types";
import type { AnswerTurn } from "./questionMessages";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Why a plan approval answered without one of its rows (an older phone
 *  app's Allow or Deny) is refused. */
const CLAUDE_PLAN_ANSWER_NEEDS_UPDATE = "Update the phone app to answer this card.";

/** Why a question card answered without her answers (an older phone app's
 *  Allow) is refused. */
const USER_QUESTION_ANSWER_NEEDS_UPDATE = "Update the phone app to answer this question.";

/** A permission card whose call ended before the User answered it. */
const TOOL_PERMISSION_ABANDONED = "The call stopped waiting for this answer before it was given.";

const TOOL_PERMISSION_ORPHANED = "Nothing is waiting for this answer any more; the request ended before it was answered.";

/** The longest "No, keep planning" answer kept and sent to the CLI. */
const CLAUDE_PLAN_FEEDBACK_MAX_CHARS = 50_000;

type ToolPermissionRequestRoute = "created" | "policy" | "pending-replay" | "terminal-replay";

interface ToolPermissionRequestOutcome {
  prepared: PreparedToolPermission;
  route: ToolPermissionRequestRoute;
  approval?: ChatAppToolApproval;
  decision?: ToolPermissionDecision;
}

/** How long after Claude Code's call was given her answer its connection
 *  is checked: closed by then, the reply reached nobody. */
const QUESTION_TAKEN_CHECK_MS = 1_000;

/** How long a decision no call received waits for the same call to ask
 *  again (its connection was cut, its turn goes on) before her server keeps
 *  for good what came of it. */
const REPEATED_CALL_WAIT_MS = 5_000;

/** Permission prompts a member's CLI waits on while it works. */
export class ToolPermissions {
  private readonly toolPermissionResolvers = new Map<string, Set<(decision: ToolPermissionDecision) => void>>();
  /** Permission cards a member's call waits on now, with how many calls. */
  private readonly toolPermissionWaiters = new Map<string, number>();
  /** Answered cards whose call asked again and got the decision then. */
  private readonly takenByRepeat = new Set<string>();

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "approvalDecisions" | "claudeModes" | "host" | "runOwners" | "questionMessages" | "store">,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "storage">
  ) {}

  /** Claude Code's permission prompt (`--permission-prompt-tool`): a card
   *  the call waits on, up to APP_TOOL_PERMISSION_WAIT_MS (the CLI is told
   *  to wait that long, cliAgents claudeMcpConfigJson). `abandoned` aborts
   *  when the CLI gives up on the call (its connection closes): the card is
   *  then expired, so the User is never offered an answer nobody reads. */
  async requestToolPermissionFromTool(actor: ChatAppMcpActor, rawRequest: unknown, abandoned?: AbortSignal): Promise<Record<string, unknown>> {
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    if (!hasChatAppToolCapability(actor.capabilities, "permissions.request")) {
      return { behavior: "deny", message: "This chat member is not allowed to request tool permissions." };
    }

    let outcome: ToolPermissionRequestOutcome;
    try {
      outcome = await this.chat.store.withChatMutation(conversation, async () => {
        const requester = chatParticipants(conversation)
          .find((participant) => participant.id === actor.participantId);
        if (!requester) {
          throw new Error("The requesting member is no longer in this chat.");
        }
        // The token captures the mode resolved for this exact run. Legacy tokens have
        // no mode, so fall back to the participant's current setting rather than a
        // persisted provider session that may still describe the previous turn.
        const agentMode = actor.agentMode
          ? normalizeChatAgentMode(actor.agentMode)
          : normalizeChatAgentMode(requester.agentMode);
        const prepared = prepareToolPermissionRequest(rawRequest, agentMode, chatWorkingDirectory(conversation));
        this.withClaudePlanApproval(prepared, conversation, requester);
        this.withClaudeUserQuestion(prepared, requester);
        const existing = toolPermissionApprovalForOccurrence(
          conversation,
          requester.id,
          actor.runId,
          prepared.request.nativeOccurrenceId
        );
        if (existing) {
          const decision = toolPermissionDecisionForApproval(existing);
          if (decision) {
            if (!abandoned?.aborted) await this.noteTakenByRepeat(conversation, existing);
            return { prepared, route: "terminal-replay", approval: existing, decision };
          }
          // Waited on again from here, before an answer can be routed: one
          // given now goes into this call, not as a message too.
          this.noteToolPermissionWaiter(existing.id, 1);
          if (existing.questionDetachedAt) {
            // Its question asked again by the same call: waited on again.
            const { questionDetachedAt: _detached, ...waited } = existing;
            upsertAppToolApproval(conversation, { ...waited, updatedAt: new Date().toISOString() });
            try {
              await this.chat.store.saveConversation(conversation);
            } catch (error) {
              this.noteToolPermissionWaiter(existing.id, -1);
              throw error;
            }
          }
          return { prepared, route: "pending-replay", approval: existing };
        }

        // Claude Code asks about its plan and its questions every time: no
        // rule answers them.
        const asksUser = Boolean(prepared.request.planApproval || prepared.request.userQuestion);
        const policy = prepared.request.agentMode === "auto" || asksUser
          ? undefined
          : toolPermissionPolicyFor(conversation, requester, prepared.request.toolName, prepared.toolInput);
        if (policy) {
          return {
            prepared,
            route: "policy",
            decision: { approve: true, scope: "chat", source: "policy" }
          };
        }
        // A once-only grant of file edits for this run: its next file edit
        // no rule answered, once (Claude Code's own modes; claudeOnceEditGrants).
        if (!asksUser && this.chat.claudeModes.takeClaudeOnceEdit(actor.runId, requester, prepared.request.toolName)) {
          return {
            prepared,
            route: "policy",
            decision: { approve: true, scope: "once", source: "policy" }
          };
        }

        const approval = newAppToolApproval(
          conversation,
          requester,
          APP_TOOL_PERMISSION_TOOL,
          "permissions.request",
          prepared.request,
          prepared.summary,
          "pending"
        );
        if (actor.runId && actor.triggerMessageId) {
          approval.resumeContext = {
            runId: actor.runId,
            triggerMessageId: actor.triggerMessageId,
            participantRequestBatchId: actor.participantRequestBatchId
          };
        }
        upsertAppToolApproval(conversation, approval);
        conversation.messages.push(createChatMessage(
          "system",
          prepared.request.userQuestion
            ? `@${requester.handle} asks: ${prepared.summary}`
            : `Tool approval needed for @${requester.handle}: ${prepared.summary}${/[.?!]$/.test(prepared.summary) ? "" : "."}`,
          undefined,
          { threadId: "system" }
        ));
        conversation.updatedAt = new Date().toISOString();
        // Waited on from before the card is shown: an answer is never taken
        // for one to a card nobody waits on.
        this.noteToolPermissionWaiter(approval.id, 1);
        try {
          await this.chat.store.saveConversation(conversation);
        } catch (error) {
          this.noteToolPermissionWaiter(approval.id, -1);
          throw error;
        }
        return { prepared, route: "created", approval };
      });
    } catch (error) {
      return { behavior: "deny", message: error instanceof Error ? error.message : String(error) };
    }

    void this.deps.debugLogs.write("chat.claude.permission-prompt.invoked", {
      conversationId: actor.conversationId,
      participantId: actor.participantId,
      runId: actor.runId,
      agentMode: outcome.prepared.request.agentMode,
      toolName: outcome.prepared.request.toolName,
      nativeOccurrenceIdPresent: Boolean(outcome.prepared.request.nativeOccurrenceId),
      route: outcome.route
    });

    if (outcome.decision?.approve) {
      this.logToolPermissionResolution(actor, outcome, outcome.decision);
      // The same call asking again, given her answer it has not taken yet.
      if (outcome.approval?.questionUndeliveredAt) this.noteQuestionAnswerTaken(actor.conversationId, outcome.approval.id, outcome.decision, abandoned);
      return toolPermissionAllowed(outcome.prepared, outcome.decision);
    }
    if (outcome.decision) {
      this.logToolPermissionResolution(actor, outcome, outcome.decision);
      return {
        behavior: "deny",
        message: outcome.decision.reason ?? "User denied this tool request."
      };
    }

    const approval = outcome.approval;
    if (!approval) {
      return { behavior: "deny", message: "Tool permission request could not be created." };
    }
    let decision: ToolPermissionDecision;
    try {
      // A question waits as the CLI waits for one: until it is answered, the
      // turn stops, or the turn's own time limit (the User, 2026-12-01).
      const waitMs = outcome.prepared.request.userQuestion ? this.questionWaitMs() : APP_TOOL_PERMISSION_WAIT_MS;
      decision = await this.waitForToolPermissionDecision(actor.conversationId, approval.id, actor.runId, abandoned, waitMs);
    } finally {
      this.noteToolPermissionWaiter(approval.id, -1);
    }
    if (!decision.approve && decision.source !== "user" && this.toolPermissionWaiters.has(approval.id)) {
      // Another call (the same tool call asked again) still waits on this
      // card: it stays open for that one.
      this.logToolPermissionResolution(actor, outcome, decision);
      return { behavior: "deny", message: decision.reason ?? "Tool permission request did not receive approval." };
    }
    // A question card's close may send on an answer its call missed and
    // start the member's turn, so it holds the chat's run lock (the call
    // knows from its own request which card it is).
    const question = Boolean(outcome.prepared.request.userQuestion);
    if (!decision.approve && decision.source === "abort" && abandoned?.aborted) {
      // The call stopped waiting for this answer: the card can no longer
      // be answered, so it says so instead of taking a click that does nothing.
      await this.expirePendingToolPermissionApproval(actor.conversationId, approval.id, TOOL_PERMISSION_ABANDONED, question);
      this.logToolPermissionResolution(actor, outcome, { ...decision, reason: TOOL_PERMISSION_ABANDONED });
      return { behavior: "deny", message: TOOL_PERMISSION_ABANDONED };
    }
    if (!decision.approve) {
      if (decision.source !== "user") {
        await this.denyPendingToolPermissionApproval(
          actor.conversationId,
          approval.id,
          decision.reason ?? "Tool permission request did not receive approval.",
          question
        );
      }
      this.logToolPermissionResolution(actor, outcome, decision);
      return {
        behavior: "deny",
        message: decision.reason ?? "User denied this tool request."
      };
    }
    this.logToolPermissionResolution(actor, outcome, decision);
    this.noteQuestionAnswerTaken(actor.conversationId, approval.id, decision, abandoned);
    return toolPermissionAllowed(outcome.prepared, decision);
  }

  /** An answered card's call asks again and gets the decision now: the card
   *  does not say any more that it was not received. */
  private async noteTakenByRepeat(conversation: Conversation, approval: ChatAppToolApproval): Promise<void> {
    this.takenByRepeat.add(approval.id);
    if (!approval.decisionNotReceived) return;
    const { decisionNotReceived: _missed, error: _notice, ...received } = approval;
    upsertAppToolApproval(conversation, { ...received, updatedAt: laterThan(approval.updatedAt) });
    try {
      await this.chat.store.saveConversation(conversation);
    } catch (error) {
      // The call gets its decision whatever the card says of it.
      void this.deps.debugLogs.write("chat.claude.permission-prompt.notice-kept", {
        conversationId: conversation.id, approvalId: approval.id, message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /** No call received her decision: the card says so at once. Her server
   *  takes what came of a card only once, as this returns (`settles`), so
   *  while the turn goes on its call may still ask again first. */
  private async decisionMissed(conversation: Conversation, approval: ChatAppToolApproval, settles: boolean): Promise<void> {
    const taken = (): boolean => this.takenByRepeat.has(approval.id);
    const requester = chatParticipants(conversation).find((participant) => participant.id === approval.requesterParticipantId);
    await saveDecisionNotReceived(this.chat.store, conversation, approval.id, PLAN_USAGE_CLI_NAMES[requester?.kind ?? "claude-code"], taken);
    const runId = approval.resumeContext?.runId;
    const until = Date.now() + REPEATED_CALL_WAIT_MS;
    while (settles && runId && !taken() && this.chat.activeRuns.chatRunControllers.has(runId) && Date.now() < until) await delay(100);
  }

  /** Her answer goes to the call now. A moment after its reply was written,
   *  the card no longer marks it as not taken; if Claude Code's connection
   *  had closed first (`abandoned`), the reply reached nobody and her answer
   *  goes as a message. A quit before the check leaves the mark: the answer
   *  goes again as a message at the next start rather than never. */
  private noteQuestionAnswerTaken(conversationId: string, approvalId: string, decision: ToolPermissionDecision, abandoned?: AbortSignal): void {
    if (!decision.questionAnswers) return;
    const check = setTimeout(() => {
      if (!abandoned?.aborted) {
        void this.chat.questionMessages.noteAnswerTaken(conversationId, approvalId);
        return;
      }
      this.chat.questionMessages.noteCallEnded(approvalId);
      void this.chat.questionMessages.forwardAnswer(conversationId, approvalId);
    }, QUESTION_TAKEN_CHECK_MS);
    check.unref?.();
  }

  /** Claude Code's ExitPlanMode, from a member in its CLI's own mode: the
   *  CLI's own plan approval ("Ready to code?", claudePlanApproval.ts), in
   *  place of a tool permission card. The plan is kept on the card only
   *  until she answers it. */
  private withClaudePlanApproval(prepared: PreparedToolPermission, conversation: Conversation, requester: ChatParticipant): void {
    if (prepared.request.toolName !== CLAUDE_EXIT_PLAN_MODE_TOOL || requester.kind !== "claude-code" ||
      normalizeChatAgentPermissions(requester.permissions).cliApprovals !== true) {
      return;
    }
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "memberClaudeAutoModeAvailable">>;
    const autoModeAvailable = runner.memberClaudeAutoModeAvailable?.call(this.deps.cliRunner, conversation.id, requester.id) === true;
    const { toolInput: _preview, chatScope: _scope, ...request } = prepared.request;
    prepared.request = { ...request, planApproval: claudePlanApprovalFromToolInput(prepared.toolInput, autoModeAvailable) };
    prepared.summary = CLAUDE_PLAN_APPROVAL_TITLE;
  }

  /** Claude Code's AskUserQuestion: its questions as a question card
   *  (src/shared/userQuestions.ts) in place of a tool permission card, in
   *  every mode, as the CLI always asks them. Questions it cannot have
   *  asked (it checks its input first) are refused back to it. */
  private withClaudeUserQuestion(prepared: PreparedToolPermission, requester: ChatParticipant): void {
    if (prepared.request.toolName !== CLAUDE_ASK_USER_QUESTION_TOOL || requester.kind !== "claude-code") return;
    const userQuestion = claudeUserQuestionFromToolInput(prepared.toolInput);
    const { toolInput: _preview, chatScope: _scope, ...request } = prepared.request;
    prepared.request = { ...request, userQuestion };
    prepared.summary = userQuestionSummary(userQuestion);
  }

  async respondToToolPermissionApproval(
    request: RespondToChatAppToolApprovalRequest,
    execution?: ChatApprovalExecutionGuard,
    progress?: ProgressCallback
  ): Promise<Conversation | undefined> {
    const conversation = await this.deps.storage.getConversation(request.conversationId);
    if (!conversation || conversation.kind !== "chat") {
      return conversation;
    }
    let decidedApproval: ChatAppToolApproval | undefined;
    let decision: ToolPermissionDecision | undefined;
    let expired = false;
    let asMessage = false;
    await this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation)
        .find((item) => item.id === request.approvalId);
      if (!approval || approval.toolName !== APP_TOOL_PERMISSION_TOOL || !isToolPermissionRequest(approval.request)) {
        throw new Error("App tool approval request was not found.");
      }
      if (approval.status !== "pending") {
        throw new Error("App tool approval request has already been answered.");
      }

      const now = new Date().toISOString();
      // The chat's main session answered (app_chat_answer_approval).
      const by = request.answeredBy;
      const byPrefix = by ? `@${by.handle} (the chat's main session): ` : "";
      if (chatUserQuestionSet(approval.request) && (approval.questionDetachedAt || !this.callWaitsOn(approval.id))) {
        // Its call stopped waiting after her answer was routed here (its
        // turn ended, or its CLI dropped it): her answer goes as a message.
        asMessage = true;
        return;
      }
      if (!this.toolPermissionWaiters.has(approval.id)) {
        // No call waits on it any more (its CLI stopped waiting, or the app
        // restarted): the card says so instead of taking an answer that
        // would do nothing, and the answer is refused (never "applied").
        upsertAppToolApproval(conversation, { ...approval, status: "expired", error: TOOL_PERMISSION_ORPHANED, updatedAt: now });
        conversation.updatedAt = now;
        await this.chat.store.saveConversation(conversation);
        expired = true;
        return;
      }
      const plan = isClaudePlanApprovalRequest(approval.request) ? approval.request.planApproval : undefined;
      const question = chatUserQuestionSet(approval.request);
      if (question) {
        // A question card takes her answers, or a Cancel, which is the
        // CLI's Esc: the call is rejected and Claude stops and waits.
        if (request.approve && !request.questionAnswers) {
          throw new Error(USER_QUESTION_ANSWER_NEEDS_UPDATE);
        }
        const answers = request.approve ? normalizeUserQuestionAnswers(question, request.questionAnswers) : undefined;
        await execution?.beforeApply(approval);
        const { error: _earlier, ...open } = approval;
        decidedApproval = {
          ...open,
          status: answers ? "approved" : "denied",
          // Recorded with what the call has not taken yet (questionUndeliveredAt).
          ...(answers ? { approvalScope: "once" as const, questionAnswers: keptUserQuestionAnswers(question, answers), questionUndeliveredAt: now } : {}),
          // She wrote to the member instead: declined as its Esc, and her
          // message reaches it in its queue (the User, 2026-12-01).
          ...(request.declinedByMessageId ? { declinedByMessageId: request.declinedByMessageId } : {}),
          ...(by ? { answeredBy: by } : {}),
          updatedAt: now
        };
        decision = answers
          ? { approve: true, scope: "once", source: "user", questionAnswers: answers }
          : { approve: false, source: "user", reason: CLAUDE_REJECT_STOP };
        conversation.messages.push(createChatMessage(
          "system",
          answers
            ? `${byPrefix}Answered @${approval.requesterHandle}: ${userQuestionAnswersSummary(question, decidedApproval.questionAnswers)}.`
            : request.declinedByMessageId
              ? `Declined @${approval.requesterHandle}'s question: User wrote to it instead.`
              : `${byPrefix}Declined @${approval.requesterHandle}'s question.`,
          undefined,
          { threadId: "system" }
        ));
      } else if (plan) {
        // Claude Code's plan approval takes one of the rows it offered, as
        // the CLI's own dialog does. A Deny without one (Activity's Cancel,
        // an older phone's Deny) is "No, keep planning" with nothing typed,
        // as Esc declines it in the CLI; an Allow without one (an older
        // phone's) is refused, the card asked again.
        if (!request.planDecision && request.approve) {
          throw new Error(CLAUDE_PLAN_ANSWER_NEEDS_UPDATE);
        }
        const option = claudePlanApprovalOption(plan, request.planDecision?.optionId ?? CLAUDE_PLAN_KEEP_PLANNING_ID);
        if (!option || request.approve !== Boolean(option.mode)) {
          throw new Error("This answer is not one this card takes.");
        }
        await execution?.beforeApply(approval);
        const feedback = option.mode ? undefined : request.planDecision?.feedback?.trim().slice(0, CLAUDE_PLAN_FEEDBACK_MAX_CHARS) || undefined;
        const attached = option.mode ? undefined : storedAttached(request.planDecision?.attached);
        // The answered card keeps its plan up to CLAUDE_PLAN_KEPT_CHARS for
        // the opened card (the save caps it: withAnsweredPlansCapped), and
        // what she picked.
        decidedApproval = {
          ...approval,
          status: option.mode ? "approved" : "denied",
          ...(option.mode ? { approvalScope: "once" as const } : {}),
          planDecision: { optionId: option.id, ...(feedback ? { feedback } : {}), ...(attached ? { attached } : {}) },
          ...(by ? { answeredBy: by } : {}),
          updatedAt: now
        };
        decision = option.mode
          ? { approve: true, scope: "once", source: "user", planMode: option.mode }
          : { approve: false, source: "user", reason: claudePlanRejectionMessage(withAttachedNamed(feedback, attached)) };
        conversation.messages.push(createChatMessage("system", `${byPrefix}@${approval.requesterHandle}: ${option.label}.`, undefined, { threadId: "system" }));
      } else if (!request.approve) {
        await execution?.beforeApply(approval);
        decidedApproval = {
          ...approval,
          status: "denied",
          ...(by ? { answeredBy: by } : {}),
          updatedAt: now
        };
        decision = {
          approve: false,
          source: "user",
          // Declined for a request of the main session delivered now: Claude
          // Code's own rejection that stops and waits for what to do instead,
          // which is the request, already in its queue.
          reason: by?.forRequestMessageId ? CLAUDE_REJECT_STOP : by ? `@${by.handle} (the chat's main session) denied this tool request.` : "User denied this tool request."
        };
      } else {
        const requester = chatParticipants(conversation)
          .find((participant) => participant.id === approval.requesterParticipantId);
        if (!requester) {
          throw new Error("The requesting member is no longer in this chat.");
        }
        // Legacy pending records did not persist the run mode. Their safe fallback is
        // the member's current mode, never the provider session's previous-turn mode.
        const agentMode = approval.request.agentMode ?? normalizeChatAgentMode(requester.agentMode);
        // "For this chat" covers what Claude Code's "don't ask again" covers
        // (a command prefix, a domain, a folder); a scoped tool's request
        // that could not be scoped is allowed once.
        const chatScope = normalizeChatToolPermissionScope(approval.request.chatScope);
        const browserUse = browserPermissionUse(approval.request.toolName, approval.request.toolInput);
        const scopedTool = chatToolPermissionIsScoped(approval.request.toolName);
        const scope = agentMode === "auto" || (scopedTool && !chatScope) ? "once" : request.scope === "chat" ? "chat" : "once";
        await execution?.beforeApply(approval);
        decidedApproval = {
          ...approval,
          status: "approved",
          approvalScope: scope,
          ...(by ? { answeredBy: by } : {}),
          updatedAt: now
        };
        decision = { approve: true, scope, source: "user" };
        if (scope === "chat") {
          upsertAppToolApprovalPolicy(conversation, {
            id: randomUUID(),
            participantId: approval.requesterParticipantId,
            roleConfigId: approval.requesterRoleConfigId,
            toolName: approval.toolName,
            capability: approval.capability,
            targetToolName: approval.request.toolName,
            ...(scopedTool && chatScope ? { targetToolScope: chatScope } : {}),
            scope: "chat",
            createdAt: now,
            updatedAt: now
          });
        }
        conversation.messages.push(createChatMessage(
          "system",
          scope === "chat"
            ? `${byPrefix}Allowed @${approval.requesterHandle} to ${scopedTool && chatScope ? chatToolPermissionScopeSummary(approval.request.toolName, chatScope) : `use ${approval.request.toolName}`} for this chat.`
            : `${byPrefix}Allowed @${approval.requesterHandle} to ${browserUse ? `${browserUse} until its reply ends` : `use ${approval.request.toolName} once`}.`,
          undefined,
          { threadId: "system" }
        ));
      }
      upsertAppToolApproval(conversation, decidedApproval);
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
      // Recorded for the call waiting on it, which may still take it.
      if (decidedApproval.questionUndeliveredAt) this.chat.questionMessages.noteAnswerRecorded(decidedApproval.id);
    });

    if (asMessage) return this.chat.questionMessages.respond(request, progress, execution, false);
    if (expired) {
      throw new Error(TOOL_PERMISSION_ORPHANED);
    }
    if (!decidedApproval || !decision) {
      throw new Error("App tool approval request could not be resolved.");
    }
    let received: boolean;
    if (!decision.approve) {
      try {
        await this.chat.approvalDecisions.emitAppToolApprovalDecision({
          conversationId: conversation.id,
          approval: decidedApproval,
          status: "denied"
        });
      } finally {
        received = this.resolveToolPermissionApproval(request.approvalId, decision);
      }
    } else {
      received = this.resolveToolPermissionApproval(request.approvalId, decision);
    }
    // Its call ended as the decision was being recorded. A question's close
    // sends her answer on as a message (saveMissedAnswer).
    if (!received && !chatUserQuestionSet(decidedApproval.request)) {
      await this.decisionMissed(conversation, decidedApproval, execution?.awaitNativeDelivery === true);
    }
    return conversation;
  }

  /** Whether a member's CLI call waits on this card now. Counted from
   *  before its wait opens, which reads the card again once open, so an
   *  answer given in between reaches it. */
  callWaitsOn(approvalId: string): boolean {
    return this.toolPermissionWaiters.has(approvalId);
  }

  private noteToolPermissionWaiter(approvalId: string, change: 1 | -1): void {
    const count = (this.toolPermissionWaiters.get(approvalId) ?? 0) + change;
    if (count > 0) this.toolPermissionWaiters.set(approvalId, count);
    else this.toolPermissionWaiters.delete(approvalId);
  }

  /** A permission card whose call ended unanswered: closed as expired. */
  private async expirePendingToolPermissionApproval(conversationId: string, approvalId: string, reason: string, question = false): Promise<void> {
    const conversation = await this.deps.storage.getConversation(conversationId);
    if (!conversation || conversation.kind !== "chat") return;
    let turn: AnswerTurn | undefined;
    let closed = false;
    await this.questionRunLock(conversation.id, question, () => this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
      // A call that joined meanwhile (the same tool call asked again) keeps it open.
      if (!approval || approval.toolName !== APP_TOOL_PERMISSION_TOOL || this.toolPermissionWaiters.has(approvalId)) return;
      closed = true;
      const now = new Date().toISOString();
      if (approval.status !== "pending") {
        turn = await this.chat.questionMessages.saveMissedAnswer(conversation, approvalId, now);
        return;
      }
      // A question stays open: her answer goes to the member as a message.
      upsertAppToolApproval(conversation, chatUserQuestionSet(approval.request)
        ? questionLeftOpen(conversation, approval, now)
        : { ...approval, status: "expired", error: reason, updatedAt: now });
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
    })).catch((error) => {
      if (question) {
        void this.deps.debugLogs.write("chat.question.close-failed", {
          conversationId, approvalId, message: error instanceof Error ? error.message : String(error)
        });
      }
    });
    if (closed) this.chat.questionMessages.noteCallEnded(approvalId);
    if (turn) this.chat.questionMessages.runAnswerTurn(conversation, turn.requester, turn.answer, turn.runId);
  }

  /** A question card's call-side close may start its member's turn (a
   *  missed answer sent on), so it holds the chat's run lock, as every flow
   *  starting a member's turn does; other cards' closes do not wait on it.
   *  Which it is, the call knows from its own request. */
  private questionRunLock<T>(conversationId: string, question: boolean, run: () => Promise<T>): Promise<T> {
    return question ? this.chat.activeRuns.withChatRunLock(conversationId, run) : run();
  }

  /** Permission cards of this device's members that no call waits on any
   *  more (the app restarted while they were open): closed as expired, so
   *  none offers an answer that would do nothing. */
  expireOrphanedToolPermissions(conversation: Conversation): boolean {
    const owned = new Set(chatParticipants(conversation).filter((participant) => this.chat.host.ownsParticipant(participant)).map((participant) => participant.id));
    const now = new Date().toISOString();
    let changed = false;
    const nextApprovals = chatAppToolApprovals(conversation).map((approval) => {
      if (this.chat.runOwners.cardOwnedElsewhere(conversation, approval)) return approval;
      if (approval.toolName !== APP_TOOL_PERMISSION_TOOL || approval.status !== "pending" || !owned.has(approval.requesterParticipantId) ||
        (approval.homeMachineId && approval.homeMachineId !== this.chat.host.hostMachineId) || this.toolPermissionWaiters.has(approval.id)) {
        return approval;
      }
      // A question stays open (answered as a message), once marked so.
      if (chatUserQuestionSet(approval.request)) {
        const left = questionLeftOpen(conversation, approval, now);
        changed ||= left !== approval;
        return left;
      }
      changed = true;
      return { ...approval, status: "expired" as const, error: TOOL_PERMISSION_ORPHANED, updatedAt: now };
    });
    if (changed) {
      conversation.metadata = { ...conversation.metadata, pendingAppToolApprovals: nextApprovals };
    }
    return changed;
  }

  private logToolPermissionResolution(
    actor: ChatAppMcpActor,
    outcome: ToolPermissionRequestOutcome,
    decision: ToolPermissionDecision
  ): void {
    void this.deps.debugLogs.write("chat.claude.permission-prompt.resolved", {
      conversationId: actor.conversationId,
      participantId: actor.participantId,
      runId: actor.runId,
      agentMode: outcome.prepared.request.agentMode,
      toolName: outcome.prepared.request.toolName,
      nativeOccurrenceIdPresent: Boolean(outcome.prepared.request.nativeOccurrenceId),
      route: outcome.route,
      behavior: decision.approve ? "allow" : "deny",
      source: decision.source
    });
  }

  /** How long a question card waits: the member's turn time limit. */
  private questionWaitMs(): number {
    const runner = this.deps.cliRunner as Partial<Pick<CliAgentRunner, "runTimeoutMs">>;
    return runner.runTimeoutMs?.call(this.deps.cliRunner) ?? CLI_AGENT_RUN_TIMEOUT_DEFAULT_MS;
  }

  waitForToolPermissionDecision(
    conversationId: string,
    approvalId: string,
    runId: string | undefined,
    /** Aborts when the member's CLI gave up on the call that waits. */
    abandoned?: AbortSignal,
    waitMs = APP_TOOL_PERMISSION_WAIT_MS
  ): Promise<ToolPermissionDecision> {
    return new Promise<ToolPermissionDecision>((resolve) => {
      let settled = false;
      const controller = runId ? this.chat.activeRuns.firstChatRunController(runId) : undefined;
      const signal = controller?.signal && abandoned ? AbortSignal.any([controller.signal, abandoned]) : controller?.signal ?? abandoned;
      let timer: NodeJS.Timeout;
      const finish = (decision: ToolPermissionDecision): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const resolvers = this.toolPermissionResolvers.get(approvalId);
        resolvers?.delete(finish);
        if (resolvers?.size === 0) {
          this.toolPermissionResolvers.delete(approvalId);
        }
        resolve(decision);
      };
      const onAbort = (): void => {
        finish({
          approve: false,
          source: "abort",
          reason: "Tool permission request was cancelled because the chat run stopped."
        });
      };
      timer = setTimeout(() => {
        finish({
          approve: false,
          source: "timeout",
          reason: waitMs === APP_TOOL_PERMISSION_WAIT_MS ? "Timed out waiting for User approval." : "Nobody answered within the turn's time limit."
        });
      }, waitMs);
      const resolvers = this.toolPermissionResolvers.get(approvalId) ?? new Set();
      resolvers.add(finish);
      this.toolPermissionResolvers.set(approvalId, resolvers);
      if (signal?.aborted) {
        onAbort();
      } else {
        signal?.addEventListener("abort", onAbort, { once: true });
      }
      // A fast UI response can land after the pending approval is saved but before
      // this waiter is registered. Re-read durable state after registration so that
      // race resolves to the stored decision rather than timing out.
      void this.deps.storage.getConversation(conversationId).then((conversation) => {
        if (!conversation || conversation.kind !== "chat") {
          return;
        }
        const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
        if (!approval) {
          return;
        }
        const decision = toolPermissionDecisionForApproval(approval);
        if (decision) {
          finish(decision);
        }
      }).catch(() => undefined);
    });
  }

  /** Gives the calls waiting on a card its decision. False: none waits any more. */
  resolveToolPermissionApproval(approvalId: string, decision: ToolPermissionDecision): boolean {
    const waited = this.callWaitsOn(approvalId);
    for (const resolve of Array.from(this.toolPermissionResolvers.get(approvalId) ?? [])) {
      resolve(decision);
    }
    return waited;
  }

  private async denyPendingToolPermissionApproval(conversationId: string, approvalId: string, reason: string, question = false): Promise<void> {
    const conversation = await this.deps.storage.getConversation(conversationId);
    if (!conversation || conversation.kind !== "chat") {
      return;
    }
    let turn: AnswerTurn | undefined;
    let closed = false;
    await this.questionRunLock(conversation.id, question, () => this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
      if (!approval || approval.toolName !== APP_TOOL_PERMISSION_TOOL || this.toolPermissionWaiters.has(approvalId)) return;
      closed = true;
      const now = new Date().toISOString();
      if (approval.status !== "pending") {
        turn = await this.chat.questionMessages.saveMissedAnswer(conversation, approvalId, now);
        return;
      }
      // A question its CLI stopped waiting on (Stop, the turn's time limit)
      // stays open: her answer goes to the member as a message (the User,
      // 2026-12-01).
      if (chatUserQuestionSet(approval.request)) {
        upsertAppToolApproval(conversation, questionLeftOpen(conversation, approval, now));
        conversation.updatedAt = now;
        await this.chat.store.saveConversation(conversation);
        return;
      }
      upsertAppToolApproval(conversation, {
        ...approval,
        status: "denied",
        error: reason,
        updatedAt: now
      });
      conversation.messages.push(createChatMessage("system", `Denied tool request from @${approval.requesterHandle}: ${reason}`, undefined, {
        threadId: "system"
      }));
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
    })).catch((error) => {
      if (question) {
        void this.deps.debugLogs.write("chat.question.close-failed", {
          conversationId, approvalId, message: error instanceof Error ? error.message : String(error)
        });
      }
      throw error;
    }).finally(() => {
      if (closed) this.chat.questionMessages.noteCallEnded(approvalId);
    });
    if (turn) this.chat.questionMessages.runAnswerTurn(conversation, turn.requester, turn.answer, turn.runId);
  }
}
