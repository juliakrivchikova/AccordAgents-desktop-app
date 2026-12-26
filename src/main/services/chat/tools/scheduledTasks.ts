import { randomUUID } from "node:crypto";
import type { ChatAgentPermissions, ChatAppToolApproval, ChatMessage, ChatParticipant, ChatScriptFollowUpLink, Conversation } from "../../../../shared/types";
import { managesScheduledTasksItself, normalizeChatAgentMode, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { APP_SCRIPTS_LIST_TOOL, APP_SCRIPTS_READ_RUNS_TOOL, APP_SCRIPTS_REQUEST_CHANGE_TOOL } from "../../appMcp";
import { scheduleWithoutAskingOn } from "../../../../shared/newChatDefaults";
import { SCRIPT_DESKTOP_HOST_ID, type ChatScriptChangeRequest, type ScriptRunRow } from "../../../../shared/scripts";
import type { ProposeScriptChangeInput, ProposeScriptChangeResult, ScriptChatInfo } from "../../scripts";
import {
  cancelWaitingScriptCards, chatAppToolApprovals, newAppToolApproval, scriptChangeKind, upsertAppToolApproval
} from "../approvals/approvalRecords";
import { assertParticipantProvidersEnabled, chatParticipants, participantForRun } from "../members/identity";
import { createChatMessage } from "../store/messages";
import { requestWorkedFor } from "../requests/requestAnswers";
import { emitChatRunFailure } from "../turns/replyMessages";
import type { ChatAppMcpActor, ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";
import { withScriptFilesRead } from "./scriptFiles";

/** The scheduled-scripts service on this host, as the chat side uses it. */
export interface ChatScriptHost {
  proposeChange(input: ProposeScriptChangeInput): Promise<ProposeScriptChangeResult>;
  attachApproval(scriptId: string, approvalId: string, revisionId: string | undefined): Promise<void>;
  assertApprovable(request: ChatScriptChangeRequest, conversationId: string): Promise<void>;
  applyApproved(request: ChatScriptChangeRequest, conversationId: string): Promise<string>;
  rejectPending(request: ChatScriptChangeRequest): Promise<void>;
  /** A waiting change replaced by a newer card or change: its proposed
   *  version is dropped. */
  dropReplacedProposal(request: ChatScriptChangeRequest): Promise<void>;
  /** Switches a task on or off as it is, without a proposal (an unrecorded
   *  switch put back). */
  setEnabled(id: string, enabled: boolean, conversationId: string): Promise<void>;
  /** This chat's tasks, on every computer of the User's; the note says what
   *  could not be read now. */
  listForAgent(conversationId: string): Promise<{ scripts: Array<Record<string, unknown>>; note?: string }>;
  /** Refuses a task of another chat. */
  runs(id: string, conversationId: string, limit?: number): Promise<ScriptRunRow[]>;
  /** Whether a task of this chat is switched on now; undefined when unknown. */
  isOn(id: string, conversationId: string): Promise<boolean | undefined>;
}

/** The desktop: takes a member's tasks after it when it moves (ScriptMoves). */
interface ChatScriptMoves {
  memberMoved(conversationId: string, participantId: string, from: string): Promise<void>;
  noteApproved(request: ChatScriptChangeRequest): Promise<void>;
}

/** How long the chat's line about a moved task may take to reach the server
 *  before the move waits for its next try. */
const TOLD_WAIT_MS = 20_000;

/** The computer a member's tasks run on; undefined while the machine of a
 *  Cloud member is not known yet. */
const scriptHostOf = (member: Pick<ChatParticipant, "cloudRun" | "homeMachineId">): string | undefined =>
  member.homeMachineId || (member.cloudRun ? undefined : SCRIPT_DESKTOP_HOST_ID);

/** Members' scheduled tasks: created from a turn, and their messages in the chat. */
export class ScheduledTasks {
  scriptHost?: ChatScriptHost;
  /** Set on the desktop only: a machine moves nobody. */
  moves?: ChatScriptMoves;

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "host" | "participantBatch" | "serverLink" | "store">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "settings" | "storage">
  ) {}

  /** Scheduled scripts on this host; absent where they are not available. */
  setScriptHost(host: ChatScriptHost | undefined): void {
    this.scriptHost = host;
  }

  /** `app_scripts_*` tools. */
  async scriptToolFromApp(actor: ChatAppMcpActor, toolName: string, rawRequest: unknown): Promise<Record<string, unknown>> {
    const host = this.scriptHost;
    if (!host) {
      throw new Error("Scheduled tasks are not available on this host yet.");
    }
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    this.chat.host.assertOwnsParticipant(requester);
    if (toolName === APP_SCRIPTS_LIST_TOOL) {
      return { ok: true, ...await host.listForAgent(conversation.id) };
    }
    if (toolName === APP_SCRIPTS_READ_RUNS_TOOL) {
      const request = (rawRequest ?? {}) as { scriptId?: unknown; limit?: unknown };
      const limit = typeof request.limit === "number" && Number.isInteger(request.limit) ? request.limit : 20;
      const runs = await host.runs(String(request.scriptId ?? ""), conversation.id, limit);
      return { ok: true, scriptId: request.scriptId, runs };
    }
    if (toolName !== APP_SCRIPTS_REQUEST_CHANGE_TOOL) {
      throw new Error(`Unknown app tool: ${toolName}`);
    }
    const servesRequestMessageId = requestWorkedFor(conversation, actor.triggerMessageId, requester.id);
    const proposal = await host.proposeChange({
      conversationId: conversation.id,
      requesterParticipantId: requester.id,
      requesterLabel: `@${requester.handle}`,
      ...(servesRequestMessageId ? { servesRequestMessageId } : {}),
      request: await withScriptFilesRead(rawRequest, conversation.repoPath)
    });
    if (proposal.kind === "ran") {
      return { ok: true, status: "started", scriptId: proposal.scriptId, summary: `Started "${proposal.name}" once.` };
    }
    // With leave to manage tasks without a card (Settings → General → New
    // chats), every change is made now: created, changed, switched on or off,
    // deleted (the User, 2026-12-01: one rule for all of them). One that
    // needs keys waits for the User, who enters them on its card.
    if (proposal.missingSecretNames.length === 0 && await this.managesScheduledTasksWithoutCard(conversation, requester)) {
      return this.applyScheduledTaskChangeWithoutCard(host, conversation, requester, proposal.request);
    }
    let approval!: ChatAppToolApproval;
    let replaced: ChatScriptChangeRequest[] = [];
    try {
      await this.chat.store.withChatMutation(conversation, async () => {
        approval = newAppToolApproval(
          conversation,
          requester,
          APP_SCRIPTS_REQUEST_CHANGE_TOOL,
          "scripts.request",
          proposal.request,
          proposal.summary,
          "pending"
        );
        upsertAppToolApproval(conversation, approval);
        // An older card for a new version of the same script is replaced by
        // this proposal.
        replaced = cancelWaitingScriptCards(conversation, proposal.request.scriptId, approval.id, (older) =>
          scriptChangeKind(older.op) === "version" ? "Replaced by a newer proposal." : undefined);
        conversation.messages.push(createChatMessage("system", `Scheduled task approval needed from @${requester.handle}: ${proposal.summary}.`, undefined, {
          threadId: "system"
        }));
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
      });
    } catch (error) {
      await host.rejectPending(proposal.request).catch(() => undefined);
      throw error;
    }
    await this.dropReplacedProposals(host, conversation.id, replaced);
    await host.attachApproval(proposal.request.scriptId, approval.id, proposal.request.revisionId);
    return {
      ok: true,
      status: "pending_user_approval",
      approvalId: approval.id,
      scriptId: proposal.request.scriptId,
      summary: proposal.summary,
      ...(proposal.missingSecretNames.length > 0 ? { keysTheUserMustEnter: proposal.missingSecretNames } : {})
    };
  }

  /** Whether a member creates, changes, switches on or off and deletes
   *  scheduled tasks without a card: while the User's switch is on, in every
   *  chat, any member (the main session too) whose mode runs commands without
   *  asking her, as it runs now (a member the main session made: never beyond
   *  it). Turned off, every chat asks again. */
  async managesScheduledTasksWithoutCard(conversation: Conversation, member: ChatParticipant): Promise<boolean> {
    const running = participantForRun(conversation, member);
    return managesScheduledTasksItself(normalizeChatAgentMode(running.agentMode), normalizeChatAgentPermissions(running.permissions)) &&
      await this.scheduledTasksWithoutAskingOn();
  }

  /** A member's rights as it is told them: scheduled tasks without a card
   *  exactly when app_scripts_request_change makes changes without one
   *  (managesScheduledTasksWithoutCard), whatever the chat stored before. */
  async withSchedulingWhileOn(conversation: Conversation, member: ChatParticipant, permissions: ChatAgentPermissions): Promise<ChatAgentPermissions> {
    const { scheduleWithoutAsking: _stored, ...rest } = permissions;
    return await this.managesScheduledTasksWithoutCard(conversation, member) ? { ...rest, scheduleWithoutAsking: true } : rest;
  }

  /** Settings → General → New chats → Manage scheduled tasks without asking,
   *  as it is now (a machine: as the computer that set it up published it). */
  private async scheduledTasksWithoutAskingOn(): Promise<boolean> {
    return scheduleWithoutAskingOn((await this.deps.settings.getPublicSettings()).newChatDefaults);
  }

  private async applyScheduledTaskChangeWithoutCard(
    host: ChatScriptHost,
    conversation: Conversation,
    requester: ChatParticipant,
    request: ChatScriptChangeRequest
  ): Promise<Record<string, unknown>> {
    // A switch the chat cannot record goes back as it was.
    const wasOn = request.op === "enable" || request.op === "disable" ? await host.isOn(request.scriptId, conversation.id) : undefined;
    let summary: string;
    try {
      summary = await host.applyApproved(request, conversation.id);
    } catch (error) {
      // Nothing was changed: the proposal is dropped as a declined card
      // drops it.
      await host.rejectPending(request).catch(() => undefined);
      throw error;
    }
    let approval!: ChatAppToolApproval;
    let replaced: ChatScriptChangeRequest[] = [];
    try {
      await this.chat.store.withChatMutation(conversation, async () => {
        approval = newAppToolApproval(conversation, requester, APP_SCRIPTS_REQUEST_CHANGE_TOOL, "scripts.request", request, summary, "auto-applied");
        // A machine's card reaches the User's other devices through her
        // server only while it stands there: raised and answered by this
        // machine itself (nobody is asked), then settled below.
        if (this.chat.host.machineRuntime) approval.taskCreatedAt = approval.createdAt;
        upsertAppToolApproval(conversation, approval);
        // A card still waiting for this task asks about what no longer is:
        // anything about a task that is gone; a new version of it (any newer
        // change replaces one, as a newer card does); an older switch.
        replaced = cancelWaitingScriptCards(conversation, request.scriptId, approval.id, (older) => request.op === "delete" ? "The task was deleted." :
          scriptChangeKind(older.op) === "version" || scriptChangeKind(older.op) === scriptChangeKind(request.op) ? "Replaced by a newer change." : undefined);
        conversation.messages.push(createChatMessage("system", summary, undefined, { threadId: "system" }));
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
      });
    } catch (error) {
      // Never a task that runs with nothing in the chat about it, and never
      // a member told only that it failed when it was done: what can be
      // undone is, and the member learns where the task stands.
      const where = await undoUnrecordedScheduledTaskChange(host, conversation.id, request, wasOn);
      throw new Error(`The chat could not record this change (${error instanceof Error ? error.message : String(error)}); ${where}`);
    }
    await this.dropReplacedProposals(host, conversation.id, replaced);
    if (approval.taskCreatedAt) {
      await this.chat.store.saveChatChange(conversation, () => {
        const current = chatAppToolApprovals(conversation).find((item) => item.id === approval.id) ?? approval;
        const { taskCreatedAt: _raised, ...settled } = current;
        upsertAppToolApproval(conversation, settled);
      });
    }
    void this.deps.debugLogs.write("chat.scheduled-task.applied-without-card", {
      conversationId: conversation.id, participantId: requester.id, scriptId: request.scriptId, op: request.op
    });
    return { ok: true, status: request.op === "create" ? "created" : "applied", approvalId: approval.id, scriptId: request.scriptId, summary };
  }

  /** The waiting changes whose cards were just replaced no longer hold a
   *  proposed version on their task (a declined card's job, done here); one
   *  that cannot be dropped stays until the next proposal replaces it. */
  private async dropReplacedProposals(host: ChatScriptHost, conversationId: string, replaced: ChatScriptChangeRequest[]): Promise<void> {
    for (const request of replaced) {
      await host.dropReplacedProposal(request).catch((error: unknown) => {
        void this.deps.debugLogs.write("chat.scheduled-task.drop-replaced.error", {
          conversationId, scriptId: request.scriptId, message: error instanceof Error ? error.message : String(error)
        });
      });
    }
  }

  /** For the script service: a chat's title and members, by id. */
  async describeChatForScripts(chatId: string): Promise<ScriptChatInfo | undefined> {
    // The snapshot this process last saved, when it has one: reading the
    // whole chat (every message row) only for its title and roster would cost
    // a full read on every script post. postScriptMessage re-checks the
    // roster against storage under the chat lock anyway.
    const conversation = this.chat.store.lastSavedSnapshots.get(chatId)?.snapshot ?? await this.deps.storage.getConversation(chatId);
    if (!conversation || conversation.kind !== "chat") {
      return undefined;
    }
    return {
      id: conversation.id,
      title: conversation.title,
      archived: conversation.metadata.archived === true,
      participants: chatParticipants(conversation).map((participant) => ({
        id: participant.id,
        handle: participant.handle,
        ...(participant.homeMachineId ? { homeMachineId: participant.homeMachineId } : {}),
        runsHere: this.chat.host.ownsParticipant(participant)
      }))
    };
  }

  // --- a member that moves --------------------------------------------------

  /** A member as its tasks' move sees it now; undefined when it is gone. */
  async movingMember(conversationId: string, participantId: string): Promise<{ home?: string; createsWithoutCard: boolean } | undefined> {
    const conversation = await this.deps.storage.getConversation(conversationId);
    const member = conversation?.kind === "chat" ? chatParticipants(conversation).find((item) => item.id === participantId) : undefined;
    if (!conversation || !member) return undefined;
    return { home: scriptHostOf(member), createsWithoutCard: await this.managesScheduledTasksWithoutCard(conversation, member) };
  }

  /** The member was saved somewhere else than it was. */
  noteMemberPlace(conversationId: string, before: ChatParticipant, after: ChatParticipant): void {
    const from = scriptHostOf(before);
    if (from && from !== scriptHostOf(after)) void this.moves?.memberMoved(conversationId, after.id, from);
  }

  /** The chat's line about a task that moved, written once; returns when the
   *  User's server has it (or there is no server to have it). */
  async tellTaskMoved(conversationId: string, line: { id: string; text: string; scriptId: string; participantIds: string[] }): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId);
    if (!conversation.messages.some((message) => message.id === line.id)) {
      await this.chat.store.saveChatChange(conversation, () => {
        const message = createChatMessage("system", line.text, undefined, { threadId: "system" });
        message.id = line.id;
        message.metadata = { ...message.metadata, scriptMoved: { scriptId: line.scriptId, participantIds: line.participantIds } };
        conversation.messages.push(message);
      });
    }
    const accepted = await this.chat.serverLink.current?.messageAccepted(conversationId, line.id, AbortSignal.timeout(TOLD_WAIT_MS));
    if (accepted?.status === "rejected") throw new Error(accepted.reason);
  }

  /** A scheduled script posts into a chat: the message is authored by the
   *  script (role "script") and starts exactly the members it names, the
   *  way a User message with those mentions does. Each target run gets its
   *  own run id, so Stop works per member as usual. */
  async postScriptMessage(input: {
    conversationId: string;
    scriptId: string;
    scriptName: string;
    owner?: NonNullable<ChatMessage["metadata"]>["scriptOwner"];
    content: string;
    participantIds: string[];
    followUpOf?: ChatScriptFollowUpLink;
    progress?: ProgressCallback;
  }): Promise<{ messageId: string; runIds: string[] }> {
    const warnings: string[] = [];
    const ingest = await this.chat.activeRuns.withChatRunLock(input.conversationId, async () => {
      const conversation = await this.chat.store.requireChat(input.conversationId);
      let prepared!: { conversation: Conversation; targets: ChatParticipant[]; message: ChatMessage };
      await this.chat.store.withChatMutation(conversation, async () => {
        if (conversation.metadata.archived === true) {
          throw new Error("That chat is archived.");
        }
        const participants = chatParticipants(conversation);
        const targets = input.participantIds.map((id) => participants.find((participant) => participant.id === id));
        if (targets.some((target) => !target)) {
          throw new Error("A member the script mentions is no longer in this chat.");
        }
        if (targets.length > 0) {
          const settings = await this.deps.settings.getPublicSettings();
          assertParticipantProvidersEnabled(targets as ChatParticipant[], settings.providers ?? []);
        }
        const message = createChatMessage("script", input.content, undefined, {
          appMessageSource: "script",
          scriptId: input.scriptId,
          scriptName: input.scriptName,
          ...(input.owner ? { scriptOwner: input.owner } : {})
        });
        message.participantLabel = input.scriptName;
        // Each wake-up starts its own thread, so one alert burst and the
        // investigation it starts stay together.
        message.metadata = {
          ...message.metadata,
          threadId: message.id,
          // Whom it wakes, as a User's message records its addressees: the
          // sessions view puts a wake-up of a member into that member's
          // session (shared/mainSession.ts).
          ...(targets.length > 0 ? { askedParticipantIds: (targets as ChatParticipant[]).map((target) => target.id) } : {}),
          // It wakes the member that created the task answering a request:
          // that member's replies to it follow that request up.
          ...(input.followUpOf && input.participantIds.includes(input.followUpOf.participantId) ? { scriptFollowUpOf: input.followUpOf } : {})
        };
        conversation.messages.push(message);
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
        prepared = { conversation, targets: targets as ChatParticipant[], message };
      });
      return prepared;
    });
    if (ingest.targets.length === 0) {
      return { messageId: ingest.message.id, runIds: [] };
    }
    const targetRunIds = new Map(ingest.targets.map((target) => [target.id, randomUUID()] as const));
    const batchRunId = targetRunIds.get(ingest.targets[0]!.id)!;
    void this.chat.participantBatch.runParticipantBatch(
      ingest.conversation,
      ingest.targets,
      ingest.message,
      batchRunId,
      undefined,
      input.progress,
      warnings,
      { targetRunIds }
    ).catch((error) => {
      emitChatRunFailure(batchRunId, input.progress, error);
    }).finally(async () => {
      // A member that could not be started is said, never left out silently.
      if (warnings.length > 0) await this.chat.store.appendConversationWarnings(ingest.conversation, warnings).catch(() => undefined);
    });
    return { messageId: ingest.message.id, runIds: [...targetRunIds.values()] };
  }
}


/** A change made without a card that the chat could not record: undone as
 *  far as it can be (a new task removed, a changed one switched off, a
 *  switch put back as it was; a deletion stays), and where the task stands
 *  now, for the member. */
async function undoUnrecordedScheduledTaskChange(host: ChatScriptHost, conversationId: string, request: ChatScriptChangeRequest, wasOn: boolean | undefined): Promise<string> {
  try {
    switch (request.op) {
      case "create":
        await host.rejectPending(request);
        return "the task was not added.";
      case "update":
        await host.rejectPending(request);
        return "its new version is installed but switched off.";
      case "enable":
        if (wasOn === true) return "it was on already and stays on.";
        await host.setEnabled(request.scriptId, false, conversationId);
        return "it was switched off again.";
      case "disable":
        if (wasOn !== true) return "it stays switched off.";
        await host.setEnabled(request.scriptId, true, conversationId);
        return "it was switched on again.";
      case "delete":
        return "the task was deleted anyway.";
    }
  } catch (undo) {
    return `undoing it failed too (${undo instanceof Error ? undo.message : String(undo)}).`;
  }
}

