import { readActiveRunIds } from "../../../../shared/chatRunState";
import { chatAppToolApprovals } from "../approvals/approvalRecords";
import { chatViewFor } from "../../../../shared/mainSession";
import type { AgentContextUsage, ChatParticipant, Conversation } from "../../../../shared/types";
import { agentContextUsageByParticipant, contextUsageUpdatesAfterRefresh, sameAgentContextUsage } from "./contextUsage";
import { chatParticipants, chatSessions, cliModesConverted } from "../members/identity";
import { cliParticipantForSession } from "../members/roleRuntime";
import { rebuildLastMessagesByParticipantIfChanged } from "../store/lastMessages";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How full each member's context is. */
export class ContextMeter {
  private readonly maintenance = new Map<string, Promise<void>>();
  private readonly checkedHistory = new Map<string, string>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "codexApprovals" | "connectorSignIns" | "host" | "list" | "members" | "participantRequests" | "queuedRosterChanges"
      | "questionMessages" | "requestRecovery" | "runOwners" | "selfCompaction" | "store" | "toolPermissions"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "storage">
  ) {}

  async hydrateContextUsage(conversation: Conversation, saved = false, usage?: Record<string, AgentContextUsage>): Promise<Conversation> {
    if (conversation.kind !== "chat") {
      return conversation;
    }
    // A chat in the sessions view opened here with members on rights from
    // the classic view: they move into their CLI's own mode, once.
    if (!this.chat.host.machineRuntime && chatViewFor(conversation.metadata) === "sessions" && !cliModesConverted(conversation.metadata)) {
      this.chat.list.convertMembersForSessionsView(conversation.id, true);
    }
    const existingUsage = agentContextUsageByParticipant(conversation);
    const nextUsage = usage ?? await this.readSessionUsage(conversation);

    let hydrated = conversation;
    const autoResumeRequestMessageIds = new Set<string>();
    const apply = async (conversation: Conversation) => {
      const participantsSynced = await this.chat.members.syncConversationParticipantsFromSettings(conversation);
      const orphanedCodexApprovalsExpired = this.chat.codexApprovals.expireOrphanedCodexApprovals(conversation);
      const signInsExpired = this.chat.connectorSignIns.expireOrphanedConnectorSignIns(conversation);
      const orphanedSignInsExpired = this.chat.toolPermissions.expireOrphanedToolPermissions(conversation) || signInsExpired;
      const recoveredRunState = this.chat.runOwners.recoverStaleChatRun(conversation);
      const orphanedRequestsInterrupted = this.chat.requestRecovery.markOrphanedParticipantRequestsInterrupted(conversation);
      const delegationGroupsRecovered = [this.chat.requestRecovery.recoverDelegationGroupsOfEndedTurns(conversation), this.chat.selfCompaction.recoverSelfCompactions(conversation)].some(Boolean);
      const interruptedRequests = orphanedRequestsInterrupted || delegationGroupsRecovered;
      const usageUpdates = nextUsage ? contextUsageUpdatesAfterRefresh(conversation, existingUsage, nextUsage) : undefined;
      // conversation.messages is full history here (refreshStoredChatState merged it).
      // Heal pointer maps left stale by the pre-fix index-ordering so roster jump targets
      // the participant's true latest message even before they post again.
      const pointersHealed = rebuildLastMessagesByParticipantIfChanged(conversation);
      if (!usageUpdates && !interruptedRequests && !recoveredRunState && !participantsSynced && !pointersHealed && !orphanedCodexApprovalsExpired && !orphanedSignInsExpired) {
        hydrated = conversation;
        return;
      }
      if (usageUpdates) {
        conversation.metadata = {
          ...conversation.metadata,
          agentContextUsageByParticipant: {
            ...agentContextUsageByParticipant(conversation),
            ...usageUpdates
          }
        };
      }
      if (interruptedRequests || recoveredRunState || orphanedCodexApprovalsExpired || orphanedSignInsExpired) {
        conversation.updatedAt = new Date().toISOString();
      }
      await this.chat.store.saveConversation(conversation);
      hydrated = conversation;
      if (recoveredRunState) {
        // A swept stale run can be what an approved member removal waits for.
        this.chat.queuedRosterChanges.scheduleQueuedMemberRemovals(conversation.id);
      }
    };
    if (saved) {
      await this.chat.store.withSavedConversation(conversation.id, async (current) => {
        if (current) await apply({ ...current, messages: structuredClone(current.messages) });
      });
    } else {
      await this.chat.store.withChatMutation(conversation, () => apply(conversation));
    }
    this.chat.participantRequests.queueParticipantRequestAutoResumes(conversation.id, Array.from(autoResumeRequestMessageIds));
    // Her answers its members' calls did not take before the app quit go as messages.
    this.chat.questionMessages.resendUndeliveredAnswers(hydrated);
    return hydrated;
  }

  async checkOpened(conversation: Conversation, pendingRequest: boolean, replyRunIds: (string | null)[]): Promise<boolean> {
    if (conversation.kind !== "chat") return false;
    // A reply owned by a live local run needs no history. A missing owner
    // or a pending request needs its full context (including related turns)
    // before allowing Stop, Send or a card answer.
    const active = readActiveRunIds(conversation.metadata);
    const owner = (id: string) => this.chat.runOwners.localRunOwnerState(conversation.metadata, id);
    const suspectReply = replyRunIds.some((id) => !id || owner(id) !== "current");
    const suspectBody = (conversation.metadata.running === true && !active.length) ||
      active.some((id) => { const state = owner(id); return state !== "current" && state !== "external-live"; });
    const pendingCard = chatAppToolApprovals(conversation).some((card) =>
      card.status === "pending" && !this.chat.runOwners.cardOwnedElsewhere(conversation, card));
    if (!pendingRequest && !suspectBody && !suspectReply && !pendingCard) return false;
    await this.hydrateContextUsage(conversation, true, {});
    return true;
  }

  maintainWindow(conversation: Conversation, token?: string): Promise<void> {
    if (conversation.kind !== "chat") return Promise.resolve();
    const active = this.maintenance.get(conversation.id);
    if (active) return active;
    const work = this.maintainCleanWindow(conversation, token).finally(() => this.maintenance.delete(conversation.id));
    this.maintenance.set(conversation.id, work);
    return work;
  }

  private async maintainCleanWindow(opened: Conversation, token?: string): Promise<void> {
    const conversation = { ...opened, metadata: { ...opened.metadata } };
    if (!this.chat.host.machineRuntime && chatViewFor(conversation.metadata) === "sessions" && !cliModesConverted(conversation.metadata)) {
      this.chat.list.convertMembersForSessionsView(conversation.id, true);
    }
    const checkHistory = !token || this.checkedHistory.get(opened.id) !== token;
    const [usage, synced, history] = await Promise.all([
      this.readSessionUsage(opened), this.chat.members.syncConversationParticipantsFromSettings(conversation),
      checkHistory ? this.deps.storage.openMaintenanceRows(opened.id) : undefined
    ]);
    const projection = history && { ...opened, metadata: { ...opened.metadata }, messages: history };
    const needsRepair = projection && (rebuildLastMessagesByParticipantIfChanged(projection) ||
      this.chat.requestRecovery.mayRecoverEndedRequests(projection) || this.chat.selfCompaction.mayRecoverOpenedCompaction(projection));
    const cards = this.chat.connectorSignIns.expireOrphanedConnectorSignIns(conversation);
    if (needsRepair || synced || cards || Object.keys(usage).length) {
      // Only a real candidate loads full state. Recheck under the mutation
      // queue; a window or a projection must never be written as history.
      await this.hydrateContextUsage(opened, true, usage);
    } else {
      this.chat.questionMessages.resendUndeliveredAnswers(opened);
    }
    if (token) {
      this.checkedHistory.delete(opened.id);
      this.checkedHistory.set(opened.id, token);
      if (this.checkedHistory.size > 64) this.checkedHistory.delete(this.checkedHistory.keys().next().value!);
    }
  }

  private async readSessionUsage(conversation: Conversation): Promise<Record<string, AgentContextUsage>> {
    const participants = new Map(chatParticipants(conversation).map((participant) => [participant.id, participant]));
    const existingUsage = agentContextUsageByParticipant(conversation);
    const entries = await Promise.all(chatSessions(conversation).map(async (session) => {
      if (!session.sessionId) {
        return undefined;
      }
      const participant = participants.get(session.participantId);
      if (!participant || !this.chat.host.ownsParticipant(participant)) {
        return undefined;
      }
      let usage: AgentContextUsage | undefined;
      try {
        // Read once: this runs on every chat open, and waiting for logs that
        // no longer exist made opening a chat take a second.
        usage = await this.deps.cliRunner.contextUsageForSession(
          cliParticipantForSession(participant, session),
          session.sessionId,
          { waitForLog: false, known: existingUsage[session.participantId] }
        );
      } catch (error) {
        await this.deps.debugLogs.write("chat.context-usage-refresh.error", {
          conversationId: conversation.id,
          participantId: participant.id,
          sessionId: session.sessionId,
          message: error instanceof Error ? error.message : String(error)
        });
      }
      if (!usage) {
        return undefined;
      }
      if (sameAgentContextUsage(existingUsage[session.participantId], usage)) {
        return undefined;
      }
      return [participant.id, usage] as const;
    }));
    return Object.fromEntries(entries.filter((entry) => entry !== undefined));
  }

  /** A member's context read from its CLI's session log now (the member's
   *  own device only); undefined when there is no log to read. */
  async liveContextUsage(conversation: Conversation, participant: ChatParticipant): Promise<AgentContextUsage | undefined> {
    const session = chatSessions(conversation).find((item) => item.participantId === participant.id && Boolean(item.sessionId?.trim()));
    if (!session?.sessionId || !this.chat.host.ownsParticipant(participant)) {
      return undefined;
    }
    try {
      return await this.deps.cliRunner.contextUsageForSession(cliParticipantForSession(participant, session), session.sessionId, {
        waitForLog: false,
        known: agentContextUsageByParticipant(conversation)[participant.id]
      });
    } catch (error) {
      await this.deps.debugLogs.write("chat.context-usage-live.error", {
        conversationId: conversation.id,
        participantId: participant.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return undefined;
    }
  }
}
