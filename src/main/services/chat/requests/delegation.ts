import { isMainSessionParticipant } from "../../../../shared/mainSession";
import { randomUUID } from "node:crypto";
import type {
  AgentHealth, AppSettings, ChatAgentMode, ChatAgentPermissions, ChatMessage, ChatParticipant, ChatParticipantInput, ChatParticipantChangeRequest,
  ChatParticipantRequestBatch, ChatParticipantRequestItem, ChatParticipantRequestPermission, ChatParticipantSession, ChatPendingDelegation,
  ChatProviderKind, ChatRosterChangeParticipantInput, Conversation
} from "../../../../shared/types";
import { accordCandidates } from "../../../../shared/accordCandidates";
import { inCliOwnMode } from "../../../../shared/chatAccessModes";
import { memberEffectiveModel, memberEffectiveReasoningEffort, memberInCodexPlan } from "../../../../shared/memberEffectiveRuntime";
import { normalizeChatReasoningEffort } from "../../../../shared/reasoningEffort";
import { agentReadinessReason, CLI_PROVIDER_SETUP, readinessForProvider } from "../../../../shared/cliReadiness";
import { chatSubagentProvidersOf, subagentMemberRuntime, subagentRemovedInChat } from "../../../../shared/subagentProviders";
import type { AccordAgentRuntime } from "../../../../shared/types";
import {
  clampChatAgentAccess, effectiveChatAgentPermissionsForProvider, normalizeChatAgentMode, normalizeChatAgentPermissions
} from "../../../../shared/agentPermissions";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { preservedRemoteExecution, runsOnThisComputerOnly } from "../../../../shared/chatParticipantHome";
import { cliProviderHostForParticipant } from "../../../../shared/cliProviderHosts";
import { APP_PARTICIPANTS_REQUEST_CHANGE_TOOL } from "../../appMcp";
import { chatAppToolApprovals, newAppToolApproval, raisePendingCard, upsertAppToolApproval } from "../approvals/approvalRecords";
import { runMemberWake } from "../turns/memberWakes";
import { CHAT_ADMINISTRATOR_ROLE_ID, GENERIC_PARTICIPANT_ROLE_ID } from "../constants";
import { assertParticipantProvidersReady, chatParticipants, chatSessions, participantForRun, uniqueHandle, upsertSession } from "../members/identity";
import { chatSubagentList, readySubagentKinds } from "../members/subagentList";
import { subagentMachineOf, subagentReadyOnMachine, type MemberPlace } from "../../../../shared/subagentReadiness";
import { namedOtherPlace, pendingDelegation, pendingDelegationActor, placeLabel } from "./memberPlaces";
import { delegationRefusal, markAddedWithoutCard, withTaskTitle } from "../members/removalRules";
import { hasTask, normalizeTaskDelegation, type ChatTaskDelegationInput, type GivenTaskInput } from "../../../../shared/taskDelegationInput";
import { delegatedMemberHandleBase, delegationRequestedPermissions, participantManagementChangeEscalates } from "../members/rosterRequests";
import { CHAT_PARTICIPANT_REQUEST_WAIT_DEFAULT_MS } from "./constants";
import { turnSegmentKey } from "./delegationGroups";
import { formatParticipantRequestMessage, participantRequestSummary, recordPreparedParticipantRequest } from "./requestRecords";
import { paperToolNamesOf } from "../sessions/paperToolNames";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Tasks the main session gives to members it creates. */
export class Delegation {
  /** Members' turns running here, by chat and turn (turnSegmentId): the main
   *  session's tasks of one turn resume it once that turn is over. */
  readonly liveTurnSegments = new Set<string>();
  /** A turn of the main session that gave tasks, by chat and turn: one of
   *  its task requests, looked at again when the turn ends. */
  readonly delegatingTurns = new Map<string, { conversationId: string; requestMessageId: string }>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "agentEnvironment" | "appQuit" | "creation" | "forks" | "host" | "memberSessions" | "participantRequests"
      | "pendingReplies" | "permissionRequests" | "rosterChanges" | "store" | "tasks" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress" | "settings">
  ) {}

  /**
   * The main session gives a new member a task (app_chat_delegate_task,
   * docs/main-session.md): the member is added without a card, with nothing
   * beyond the main session's own rights, on the main session's provider,
   * model, mode and place unless it names others (another place, or its
   * Manage members "ask", waits for User's card: askForMember), and its task is asked of
   * it at once as a request from the main session, whose answer comes back in
   * a fresh main-session turn. "fork" starts the member from a copy of the
   * main session's CLI session; where the CLI cannot do that the call says so
   * (fork_unavailable) and nothing is added.
   */
  async delegateTaskFromTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const caller = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!caller) {
      throw new Error("The requesting member is no longer in this chat.");
    }
    this.chat.host.assertOwnsParticipant(caller);
    if (!hasChatAppToolCapability(actor.capabilities, "participants.delegate") || !isMainSessionParticipant(conversation.metadata, caller.id)) {
      return delegationRefusal("not_main_session", "Only the chat's main session gives tasks to new members. Ask the main session with app_chat_request_participants.");
    }
    let input: ChatTaskDelegationInput;
    try {
      input = normalizeTaskDelegation(rawRequest, await this.chat.participantRequests.chatParticipantRequestPromptMaxChars());
    } catch (error) {
      return delegationRefusal("invalid_request", error instanceof Error ? error.message : String(error));
    }
    // Every task has a type of its board (the User, 2026-12-02): checked
    // before a member is added or asked.
    // Off the board (onBoard false) the work has no task, so no type.
    const typeRefused = input.onBoard === false || !input.task ? undefined
      : await this.chat.tasks.typeRefusal({ conversationId: conversation.id, mainId: caller.id, type: input.type, rework: Boolean(input.taskId), description: input.description });
    if (typeRefused) return delegationRefusal("invalid_request", typeRefused);
    // A member already in the chat, or the main session itself: no member is added.
    if (input.assignee) {
      return hasTask(input) ? this.delegateToMember(actor, conversation, caller, input) : delegationRefusal("invalid_request", "The delegation needs a task.");
    }
    const taskId = input.taskId ?? randomUUID();
    // Where the main session runs, unless it names another place: only
    // User's card adds a member there, as under her Manage members "ask".
    const place = input.place ? namedOtherPlace(caller, await this.memberPlaces(), input.place) : undefined;
    if (place && "unknown" in place) return delegationRefusal("unknown_place", place.unknown);
    const manage = await this.chat.permissionRequests.manageRolesParticipantsPermissionForParticipant(caller);
    if (manage === "deny") return delegationRefusal("not_allowed", `User turned off adding members for @${caller.handle}.`);
    const card = Boolean(place) || manage === "ask";
    if (card && input.start === "fork") {
      return delegationRefusal("fork_unavailable", "A member that waits for User's card starts clean: start a clean member and put what it needs from this conversation into the task.");
    }
    const settings = await this.deps.settings.getPublicSettings();
    const prepared = await this.newMemberInput(conversation, caller, manage, settings, input, undefined, place);
    if ("refusal" in prepared) {
      return prepared.refusal;
    }
    if (card) return this.askForMember(conversation, caller, prepared, input, actor, place);
    const start = input.start ?? "clean";

    const requesterDepth = actor.participantRequestDepth ?? 0;
    const depth = requesterDepth + 1;
    const maxDepth = await this.chat.participantRequests.chatParticipantRequestMaxDepth();
    if (depth > maxDepth) {
      return delegationRefusal("limit", `max depth (${maxDepth}) reached`);
    }

    // The tasks of one main-session turn resume it once, when that turn is
    // over and all of them have ended (autoResumeParticipantRequest). Only a
    // turn running here now: a task given after it (a CLI still at work in
    // the background) is resumed on its own, as any other request.
    const liveTurnKey = actor.turnSegmentId ? turnSegmentKey(conversation.id, actor.turnSegmentId) : undefined;
    const delegationTurnId = liveTurnKey && this.liveTurnSegments.has(liveTurnKey) ? actor.turnSegmentId : undefined;
    let added!: { child: ChatParticipant; requestMessage: ChatMessage; batch: ChatParticipantRequestBatch };
    let joined!: { child: ChatParticipant; chainRootId: string };
    let refusal: Record<string, unknown> | undefined;
    await this.chat.store.saveChatChange(conversation, async () => {
      // The chat as saved now: a member added meanwhile keeps its name, and
      // the main session's session is the one it has now.
      const callerNow = chatParticipants(conversation).find((participant) => participant.id === caller.id);
      if (!callerNow) {
        throw new Error("The requesting member is no longer in this chat.");
      }
      const sessionNow = chatSessions(conversation).find((session) => session.participantId === caller.id);
      // The User may have taken the CLI out of the chat while its CLIs were checked.
      if (subagentRemovedInChat(chatSubagentProvidersOf(conversation.metadata), prepared.item.kind)) {
        refusal = delegationRefusal("provider_not_in_chat", `User took ${CLI_PROVIDER_SETUP[prepared.item.kind].label} out of this chat's Agents list. Give the task to another of its agents.`);
        return;
      }
      if (start === "fork" && !sessionNow?.sessionId?.trim()) {
        refusal = delegationRefusal("fork_unavailable", "Your CLI session has no id yet to copy.");
        return;
      }
      // No limit on how many tasks the main session gives for one User
      // message (the User, 2026-11-20): only the depth limit above holds.
      const chainRootId = actor.chainRootId ?? actor.triggerMessageId ?? randomUUID();
      const { child, session } = await this.addNewMember(conversation, callerNow, prepared, settings, { reason: input.reason, title: input.title });
      if (start === "fork" && sessionNow) {
        session.forkFrom = { participantId: callerNow.id, sessionId: sessionNow.sessionId, kind: child.kind };
        session.forkedFromParticipantId = callerNow.id;
        Object.assign(session, paperToolNamesOf(sessionNow));
        this.chat.forks.copyPromptContextPointersForFork(conversation, callerNow.id, child.id);
      }
      upsertSession(conversation, session);
      joined = { child, chainRootId };
    });
    if (refusal) {
      return refusal;
    }
    const givenTask = input.task;
    if (!givenTask) {
      return this.memberAddedWithoutTask(conversation, caller, joined.child);
    }
    // The task is on the board before its member is asked: the member is
    // told its id only when there is one (no server, or one that refused it,
    // leaves the member a plain request). Settled before the request is
    // written, so every device running the member reads the same.
    const batchId = randomUUID();
    const task: Record<string, unknown> = input.onBoard === false ? { onBoard: false } : await this.chat.tasks.delegated({
      conversationId: conversation.id, mainId: caller.id, taskId, rework: Boolean(input.taskId), title: input.title ?? firstLine(givenTask),
      description: input.description ?? "", ...(input.type ? { type: input.type } : {}), ...(input.priority ? { priority: input.priority } : {}),
      ...(input.checklist ? { checklist: input.checklist } : {}), ...(input.papers ? { papers: input.papers } : {}), assignee: { participantId: joined.child.id, handle: joined.child.handle }, requestId: `delegate-${batchId}`
    });
    // Its member is told the task when the board has it (one given again
    // whose change the server did not confirm is there all the same).
    const { taskOnBoard, taskPart, ...taskAnswer } = task;
    const given = typeof task.taskId === "string";
    const made = given || taskOnBoard === true;
    await this.chat.store.saveChatChange(conversation, async () => {
      const callerNow = chatParticipants(conversation).find((participant) => participant.id === caller.id);
      const child = chatParticipants(conversation).find((participant) => participant.id === joined.child.id);
      if (!callerNow || !child) {
        refusal = delegationRefusal("member_removed", `@${joined.child.handle} or you left the chat before the task was given.`);
        return;
      }
      const { chainRootId } = joined;
      const now = new Date().toISOString();
      const items: ChatParticipantRequestItem[] = [{
        targetParticipantId: child.id,
        targetHandle: child.handle,
        targetKind: child.kind,
        prompt: givenTask,
        ...(input.title ? { title: input.title } : {}),
        reason: input.reason,
        ...(made ? { taskId, ...(taskPart === true ? { taskPart: true } : {}) } : {}),
        status: "running",
        createdAt: now,
        updatedAt: now
      }];
      const batch: ChatParticipantRequestBatch = {
        id: batchId,
        requesterParticipantId: callerNow.id,
        requesterHandle: callerNow.handle,
        source: "mcp",
        resumeRequester: true,
        status: "running",
        depth,
        requesterDepth,
        chainRootId,
        createdAt: now,
        updatedAt: now,
        triggerMessageId: actor.triggerMessageId,
        delegation: { start, ...(delegationTurnId ? { turnId: delegationTurnId } : {}) },
        items
      };
      const requestMessage = createChatMessage(
        "participant",
        formatParticipantRequestMessage(callerNow.handle, items),
        { id: callerNow.id, kind: callerNow.kind, label: `@${callerNow.handle}`, model: callerNow.model },
        {
          threadId: actor.triggerThreadId ?? actor.triggerMessageId ?? batchId,
          parentMessageId: actor.triggerMessageId,
          sourceMessageId: actor.triggerMessageId,
          participantRequest: batch
        }
      );
      recordPreparedParticipantRequest(conversation, callerNow, {
        request: {
          requests: [{ target: child.handle, prompt: givenTask, reason: input.reason }],
          resumeRequester: true,
          source: "mcp",
          requestMessageId: requestMessage.id,
          batchId
        },
        requester: callerNow,
        targets: [child],
        batch,
        requestMessage,
        summary: participantRequestSummary(callerNow.handle, [child.handle]),
        timeoutMs: CHAT_PARTICIPANT_REQUEST_WAIT_DEFAULT_MS
      }, actor);
      added = { child, requestMessage, batch };
    });
    // Set inside the change above (narrowed away by the check before it).
    const refused = refusal as Record<string, unknown> | undefined;
    if (refused) {
      return given ? { ...refused, taskError: notAskedNote(taskId, joined.child.handle) } : refused;
    }
    const runtime = await this.delegatedRuntime(participantForRun(conversation, added.child));
    void this.deps.debugLogs.write("chat.main-session.delegated", {
      conversationId: conversation.id,
      requesterParticipantId: caller.id,
      participantId: added.child.id,
      ...runtime,
      start,
      requestMessageId: added.requestMessage.id
    });
    // While its turn runs, the main session may give more tasks: they are
    // all looked at again when the turn ends.
    if (delegationTurnId && liveTurnKey && this.liveTurnSegments.has(liveTurnKey) && !this.delegatingTurns.has(liveTurnKey)) {
      this.delegatingTurns.set(liveTurnKey, { conversationId: conversation.id, requestMessageId: added.requestMessage.id });
    }
    // The member's turn runs as its own run, here or on its machine; its
    // answer comes back to the main session in a fresh turn, with the other
    // tasks of the same turn (autoResumeParticipantRequest).
    const requesterProgress = actor.runId ? this.chat.activeRuns.runProgressCallbacks.get(actor.runId) : undefined;
    const runner = this.chat.participantRequests.startParticipantRequestRunner(conversation.id, added.requestMessage.id, added.batch.depth, requesterProgress);
    this.chat.participantRequests.resumeRequesterWhenRunnerSettles(conversation.id, added.requestMessage.id, runner, requesterProgress);
    return {
      ok: true,
      participantId: added.child.id,
      handle: `@${added.child.handle}`,
      ...runtime,
      requestId: added.batch.id,
      requestMessageId: added.requestMessage.id,
      status: "running",
      start,
      forked: start === "fork",
      ...taskAnswer
    };
  }

  /**
   * A member User asked to add without a task (the User, 2026-12-18): it is
   * in the chat now and nothing was sent to it, so nothing runs and nothing
   * goes on the board until she writes to it or the main session gives it
   * work.
   */
  private async memberAddedWithoutTask(conversation: Conversation, caller: ChatParticipant, child: ChatParticipant): Promise<Record<string, unknown>> {
    const runtime = await this.delegatedRuntime(participantForRun(conversation, child));
    void this.deps.debugLogs.write("chat.main-session.member-added", {
      conversationId: conversation.id,
      requesterParticipantId: caller.id,
      participantId: child.id,
      ...runtime
    });
    return { ok: true, participantId: child.id, handle: `@${child.handle}`, ...runtime, status: "added", note: MEMBER_ADDED_WITHOUT_TASK_NOTE };
  }

  /** A new member that waits for User's card (docs/main-session.md): in
   *  another place than the main session's, or under its Manage members
   *  "ask". The card is the one every member addition shows; once she
   *  approves it the member is added and given its task (giveApprovedTask). */
  private async askForMember(
    conversation: Conversation, caller: ChatParticipant, prepared: PreparedMember, input: ChatTaskDelegationInput, actor: ChatAppMcpActor, place: MemberPlace | undefined
  ): Promise<Record<string, unknown>> {
    // Two cards waiting at once never name the same member: the second would be refused as she approves it.
    const waiting = chatAppToolApprovals(conversation).filter((approval) => approval.status === "pending" && approval.toolName === APP_PARTICIPANTS_REQUEST_CHANGE_TOOL)
      .flatMap((approval) => ((approval.request as ChatParticipantChangeRequest).operations ?? []).flatMap((operation) => operation.type === "add_new_participant_to_chat" ? [operation.participant.handle.toLowerCase()] : []));
    const participant = { ...prepared.item, handle: uniqueHandle(prepared.baseHandle, new Set([...chatParticipants(conversation).map((member) => member.handle.toLowerCase()), ...waiting])) };
    const request: ChatParticipantChangeRequest = {
      // Where it runs is said by the card from its own Runs on choice.
      reason: input.reason,
      operations: [{ type: "add_new_participant_to_chat", saveAsPreset: false, participant: { ...participant, remoteExecution: preservedRemoteExecution(participant.remoteExecution) } }],
      delegation: pendingDelegation(input, actor)
    };
    const summary = `Add @${participant.handle}${place ? ` on ${placeLabel(place)}` : ""}`;
    const { summary: _summary, ...card } = await raisePendingCard(this.chat.store, conversation, caller, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, request, summary, "Member");
    return { ...card, handle: `@${participant.handle}`, ...(place ? { place: place.id ? place.name : "computer" } : {}), note: PENDING_MEMBER_NOTE };
  }

  /** User approved on her card a member the main session asked for, and it
   *  was added: its task goes to it now as to a member already in the chat,
   *  from the turn that asked; its reply comes back to the main session. */
  async giveApprovedTask(conversationId: string, requesterId: string, delegation: ChatPendingDelegation, childId: string): Promise<void> {
    if (!hasTask(delegation)) return;
    const conversation = await this.chat.store.requireChat(conversationId);
    const main = chatParticipants(conversation).find((participant) => participant.id === requesterId);
    const child = chatParticipants(conversation).find((participant) => participant.id === childId);
    if (!main || !child) return;
    const { from, ...task } = delegation;
    const given = await this.delegateToMember(pendingDelegationActor(conversation.id, main, from), conversation, main, { ...task, assignee: child.handle });
    if (given.ok !== false) return;
    await this.tellMain(conversation.id, main.id, from, `@${child.handle} was added, but its task was not given: ${String(given.reason ?? given.error ?? "refused")}`);
  }

  /** What went wrong after User approved a member the main session asked for:
   *  it is told in the thread that asked, not left waiting for a reply.
   *  `settle` changes the chat in the same save. */
  async tellMain(conversationId: string, mainId: string, from: ChatPendingDelegation["from"], text: string, settle?: (conversation: Conversation) => void): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId);
    const main = chatParticipants(conversation).find((participant) => participant.id === mainId);
    if (!main) {
      if (settle) await this.chat.store.saveChatChange(conversation, () => settle(conversation));
      return;
    }
    const line = createChatMessage("system", text, undefined, from.triggerThreadId ? { threadId: from.triggerThreadId } : undefined);
    await this.chat.store.saveChatChange(conversation, () => {
      settle?.(conversation);
      conversation.messages.push(line);
    });
    if (this.chat.host.runsHere(main)) await runMemberWake(this.chat, this.deps, conversation, main, line);
  }

  /** Where a new member may run, with the CLIs ready there: on the computer
   *  from its own records (as it publishes them for its machines), on a
   *  machine as the computer last published them. */
  async memberPlaces(): Promise<MemberPlace[]> {
    if (this.chat.host.machineRuntime) return this.chat.host.publishedPlaces;
    const settings = await this.deps.settings.getPublicSettings();
    const computer: MemberPlace = { name: "computer", ready: readySubagentKinds(await this.readiness().catch((): AgentHealth[] => []), settings) };
    return [computer, ...(await this.deps.settings.listMachines()).map((machine) => ({ id: machine.id, name: machine.name, ready: subagentReadyOnMachine(machine) }))];
  }

  /** Where a member she approved runs, as the card's summary says a place:
   *  the main session learns it when she chose another place on the card. */
  async memberPlaceLabel(member: Pick<ChatParticipant, "homeMachineId" | "cloudRun">): Promise<string> {
    if (member.cloudRun) return "a Cloud run machine";
    if (!member.homeMachineId) return placeLabel({ name: "computer", ready: [] });
    const machines = this.chat.host.machineRuntime ? this.chat.host.publishedPlaces : await this.deps.settings.listMachines().catch(() => []);
    const machine = machines.find((item) => item.id === member.homeMachineId);
    return machine ? placeLabel({ id: machine.id, name: machine.name, ready: [] }) : "a machine";
  }

  /** Why a delegation's member cannot run where she put it on the card: its
   *  CLI not ready there, checked as before any card. None where the card
   *  was raised (checked then), nor on a Cloud run she chose, which is
   *  prepared as she chooses it, as under the composer. */
  async herPlaceRefusal(member: Pick<ChatParticipant, "kind" | "homeMachineId" | "cloudRun">, raised: Pick<ChatParticipant, "homeMachineId" | "cloudRun">): Promise<string | undefined> {
    const same = (member.homeMachineId ?? "") === (raised.homeMachineId ?? "") && Boolean(member.cloudRun) === Boolean(raised.cloudRun) &&
      (member.cloudRun?.instanceId ?? "") === (raised.cloudRun?.instanceId ?? "");
    if (same || member.cloudRun) return undefined;
    const place = (await this.memberPlaces()).find((item) => (item.id ?? "") === (member.homeMachineId ?? ""));
    if (!place) return "The place chosen on the card is not one of User's places any more.";
    return place.ready.includes(member.kind) ? undefined : `${CLI_PROVIDER_SETUP[member.kind].label} is not ready on ${placeLabel(place)}.`;
  }

  /**
   * A delegated task for a member already in the chat (its brief goes as a
   * member request, as app_chat_request_participants sends one) or for the
   * main session itself (nothing is sent: it works on it now). Either way
   * the task is on the board, in the backlog until its assignee takes it up
   * and moves it to In progress itself (the User, 2026-12-02).
   */
  private async delegateToMember(actor: ChatAppMcpActor, conversation: Conversation, caller: ChatParticipant, input: GivenTaskInput): Promise<Record<string, unknown>> {
    const handle = (input.assignee ?? "").toLowerCase();
    const self = handle === "self" || handle === caller.handle.toLowerCase();
    const target = self ? caller : chatParticipants(conversation).find((participant) => participant.handle.toLowerCase() === handle);
    if (!target) {
      return delegationRefusal("unknown_member", `@${input.assignee} is not a member of this chat. Give the task to a member of it, to "self", or to "new".`);
    }
    if (input.start === "fork") {
      return delegationRefusal("invalid_request", "start \"fork\" makes a new member; a member already in the chat keeps its own session.");
    }
    const taskId = input.taskId ?? randomUUID();
    const title = input.title ?? firstLine(input.task);
    // What would refuse its request is checked before its task goes on the
    // board (a refusal after it leaves the task there, and says so).
    if (!self) {
      if (!hasChatAppToolCapability(actor.capabilities, "participants.request")) {
        return delegationRefusal("not_allowed", "This member is not allowed to request other members.");
      }
      if (conversation.metadata.archived === true) return delegationRefusal("archived", "The chat was archived: nothing new starts in it.");
      const maxDepth = await this.chat.participantRequests.chatParticipantRequestMaxDepth();
      if ((actor.participantRequestDepth ?? 0) + 1 > maxDepth) return delegationRefusal("limit", `max depth (${maxDepth}) reached`);
    }
    // The task is the member's on the board before it is asked, so it finds
    // it so; it is told the task's id only when the board has it.
    const task: Record<string, unknown> = input.onBoard === false ? { onBoard: false } : await this.chat.tasks.delegated({
      conversationId: conversation.id, mainId: caller.id, taskId, rework: Boolean(input.taskId), title, description: input.description ?? "",
      ...(input.type ? { type: input.type } : {}), ...(input.priority ? { priority: input.priority } : {}), ...(input.checklist ? { checklist: input.checklist } : {}),
      ...(input.papers ? { papers: input.papers } : {}), assignee: { participantId: target.id, handle: target.handle }, requestId: `delegate-${randomUUID()}`
    });
    const { taskOnBoard, taskPart, ...taskAnswer } = task;
    const given = typeof task.taskId === "string";
    const made = given || taskOnBoard === true;
    let request: Record<string, unknown> = {};
    if (!self) {
      request = await this.chat.participantRequests.requestParticipantsFromTool(actor, {
        requests: [{ target: target.handle, prompt: input.task, ...(input.reason ? { reason: input.reason } : {}) }]
      }, { title, ...(made ? { taskId, ...(taskPart === true ? { taskPart: true } : {}) } : {}) });
      // Nobody was asked: the board says otherwise until the main session
      // sets it right (it is told so, nothing is undone by itself).
      if (request.ok === false) return given ? { ...request, taskError: notAskedNote(taskId, target.handle) } : request;
    }
    const runtime = await this.delegatedRuntime(participantForRun(conversation, target));
    void this.deps.debugLogs.write("chat.main-session.delegated-to-member", { conversationId: conversation.id, participantId: target.id, ...runtime, self, taskId });
    return self
      ? { ok: true, assignee: "self", ...runtime, status: "yours", note: "Nothing was sent: you work on it. Move it to In progress with app_tasks_update as you start on it, and keep its column, notes and links current.", ...taskAnswer }
      : { ...request, assignee: `@${target.handle}`, ...runtime, ...taskAnswer };
  }

  /**
   * The members an Accord the User starts adds for the Agents-list CLIs it
   * names (src/shared/accordCandidates.ts). Each is made as the main
   * session's member for a task that names only its CLI: on the CLI's model
   * and effort from the list, with the main session's mode and rights at
   * most, where the main session runs; a CLI the User chose a model and
   * effort for in the Accord window runs on those. Read before the chat's
   * queue (probing the CLIs takes seconds); addAccordMembers adds them inside it.
   */
  async prepareAccordMembers(
    conversation: Conversation,
    kinds: readonly ChatProviderKind[],
    chosen: ReadonlyMap<ChatProviderKind, AccordAgentRuntime> = new Map()
  ): Promise<PreparedAccordMembers> {
    const main = chatMainSession(conversation);
    const settings = await this.deps.settings.getPublicSettings();
    const agents = await this.readiness();
    const ready = await this.readyWhereMembersRun(conversation, main, settings, agents);
    const unique = [...new Set(kinds)];
    assertAccordProviders(conversation, unique, settings, ready);
    const manage = await this.chat.permissionRequests.manageRolesParticipantsPermissionForParticipant(main);
    const members: PreparedMember[] = [];
    for (const kind of unique) {
      const prepared = await this.newMemberInput(conversation, main, manage, settings, { kind, start: "clean", ...chosen.get(kind) }, { agents, ready });
      if ("refusal" in prepared) {
        throw new Error(String(prepared.refusal.reason));
      }
      members.push(prepared);
    }
    return { settings, ready, members };
  }

  /** Inside the chat's queue: adds the prepared members to the chat as it is
   *  now, as the User's change (no member asked for them). */
  async addAccordMembers(conversation: Conversation, prepared: PreparedAccordMembers): Promise<ChatParticipant[]> {
    if (prepared.members.length === 0) {
      return [];
    }
    const main = chatMainSession(conversation);
    // The CLIs as read before the queue: probing them again here would hold it.
    assertAccordProviders(conversation, prepared.members.map((member) => member.item.kind), prepared.settings, prepared.ready);
    const added: ChatParticipant[] = [];
    for (const member of prepared.members) {
      const { child, session } = await this.addNewMember(conversation, main, member, prepared.settings, { byUser: "accord" });
      upsertSession(conversation, session);
      added.push(child);
    }
    return added;
  }

  /**
   * A member the User adds herself with + on a CLI's row in the side panel's
   * Agents (the User, 2026-12-18): made as the main session makes its
   * members, on the row's model and effort, where the main session's members
   * run. Nothing is sent to it: it waits until she writes to it.
   */
  async addAgentMemberByUser(conversationId: string, kind: ChatProviderKind): Promise<Conversation> {
    const conversation = await this.chat.store.requireChat(conversationId);
    const main = chatMainSession(conversation);
    const settings = await this.deps.settings.getPublicSettings();
    const agents = await this.readiness();
    const ready = await this.readyWhereMembersRun(conversation, main, settings, agents);
    const manage = await this.chat.permissionRequests.manageRolesParticipantsPermissionForParticipant(main);
    const prepared = await this.newMemberInput(conversation, main, manage, settings, { kind, start: "clean" }, { agents, ready });
    if ("refusal" in prepared) {
      throw new Error(String(prepared.refusal.reason));
    }
    await this.chat.store.saveChatChange(conversation, async () => {
      // The User may have taken the CLI out of the chat while its CLIs were checked.
      if (subagentRemovedInChat(chatSubagentProvidersOf(conversation.metadata), kind)) {
        throw new Error(`${CLI_PROVIDER_SETUP[kind].label} is not in this chat's Agents list any more.`);
      }
      const { session } = await this.addNewMember(conversation, chatMainSession(conversation), prepared, settings, { byUser: "agents" });
      upsertSession(conversation, session);
    });
    return conversation;
  }

  /** The CLIs ready where the main session's members run: here, or on its
   *  machine, whose CLIs are those it said it has (this computer's are not
   *  the machine's). */
  private async readyWhereMembersRun(conversation: Conversation, main: ChatParticipant, settings: AppSettings, agents: AgentHealth[]): Promise<readonly ChatProviderKind[]> {
    return this.chat.host.ownsParticipant(main)
      ? readySubagentKinds(agents, settings, { main, metadata: conversation.metadata })
      : subagentReadyOnMachine(subagentMachineOf(main, await this.deps.settings.listMachines()));
  }

  /** What the main session's new member is made of: its CLI from the chat's
   *  Agents list, its model and effort, mode and rights no broader than the
   *  main session's, the machine the main session runs on. Or why not. */
  private async newMemberInput(
    conversation: Conversation,
    caller: ChatParticipant,
    manage: ChatParticipantRequestPermission,
    settings: AppSettings,
    /** A model or effort of "" is the CLI's own default (the Accord window's choice). */
    input: Omit<ChatTaskDelegationInput, "task" | "title" | "reason" | "reasoningEffort"> & { reasoningEffort?: AccordAgentRuntime["reasoningEffort"] },
    known?: { agents: AgentHealth[]; ready: readonly ChatProviderKind[] },
    /** Another place than the main session's, with the CLIs ready there. */
    place?: MemberPlace
  ): Promise<PreparedMember | { refusal: Record<string, unknown> }> {
    const refuse = (code: string, reason: string): { refusal: Record<string, unknown> } => ({ refusal: delegationRefusal(code, reason) });
    // A chat with a main session uses no roles (the User, 2026-11-29): every
    // member it gives a task to is a generic member, its task says the rest.
    const role = settings.chatRoleConfigs.find((item) => item.id === GENERIC_PARTICIPANT_ROLE_ID && !item.archivedAt);
    if (!role) {
      return refuse("invalid_role", "What a new member is given is missing from the app's settings. Restart the app and try again.");
    }

    // What the main session really has now is the ceiling (its mode's
    // effective rights, its own right to manage members).
    const callerMode = normalizeChatAgentMode(caller.agentMode);
    const ceiling: ChatAgentPermissions = {
      ...effectiveChatAgentPermissionsForProvider(caller.kind, callerMode, normalizeChatAgentPermissions(caller.permissions)),
      manageRolesParticipants: manage
    };
    // The chat's agents (its side panel): every CLI ready where its members
    // run, less those the chat took out. The provider asked for must be one of
    // them; none named, the main session's own when it is one, else the first.
    // A Cloud run main session's members run there too, where Antigravity does not.
    // Another place's CLIs are those it said it has, not this device's.
    let agents: AgentHealth[];
    try {
      agents = place ? [] : known?.agents ?? await this.readiness();
    } catch (error) {
      return refuse("provider_unavailable", error instanceof Error ? error.message : String(error));
    }
    const ready = place?.ready ?? known?.ready ?? readySubagentKinds(agents, settings, { main: caller, metadata: conversation.metadata });
    const cloudRun = !place && Boolean(caller.cloudRun);
    const subagents = chatSubagentList(conversation, settings, ready, cloudRun);
    const subagent = input.kind
      ? subagents.find((provider) => provider.kind === input.kind)
      : subagents.find((provider) => provider.kind === caller.kind) ?? subagents[0];
    if (!subagent) {
      return subagentRefusal(conversation, settings, agents, subagents, input.kind, cloudRun, place && placeLabel(place));
    }
    const kind = subagent.kind;
    const sameProvider = kind === caller.kind;
    // The chat's model and effort for the CLI (its own, else Settings'). With
    // nothing set for the main session's own CLI, the main session's model;
    // an effort set without a model was chosen for the CLI's own model. An
    // agent with a model of its own runs on its CLI's own backend, not on
    // another vendor the main session's CLI may be bound to; a fork goes there too.
    const runtime = subagentMemberRuntime(subagent, caller, { model: input.model, reasoningEffort: input.reasoningEffort });
    const childHostId = runtime.hostId;
    // The main session's added provider does not go to a machine with its
    // member, whose turn is refused there (participantTurn.ts): said now,
    // before User's card. On a model of its own the member has no such provider.
    if (place?.id && runsOnThisComputerOnly(runtime)) {
      const provider = cliProviderHostForParticipant(kind, childHostId, settings.cliProviderHosts ?? [])?.label ?? "an added provider";
      const others = subagents.filter((item) => item.kind !== kind).map((item) => CLI_PROVIDER_SETUP[item.kind].label).join(", ");
      return refuse("provider_unavailable", `${CLI_PROVIDER_SETUP[kind].label} runs on ${provider} in this chat, as the main session does. Added providers run on User's computer only, not on ${placeLabel(place)}. Leave place out${others ? `, or name another agent ready there (${others})` : ""}.`);
    }
    // A model named without a provider is one of the main session's own CLI's.
    if (!input.kind && input.model && !sameProvider) {
      return refuse("invalid_request", `Name the provider (kind) for model ${input.model}: this chat's agents send the task to ${CLI_PROVIDER_SETUP[kind].label}, not your own CLI.`);
    }
    // A member gets the main session's mode unless the task names another,
    // never above it: under a main session in its never-asking mode (Codex's
    // Full Access, Claude Code's Bypass permissions, Antigravity's Skip
    // permissions, Grok's Always-approve) every CLI's member runs its own
    // never-asking mode, one rule for all (the User, 2026-12-02).
    const access = clampChatAgentAccess(kind,
      { agentMode: input.agentMode ?? callerMode, permissions: delegationRequestedPermissions(input.permissions, ceiling) },
      { agentMode: callerMode, permissions: ceiling });
    const agentMode = access.agentMode;
    const permissions = access.permissions;
    if (participantManagementChangeEscalates(role, permissions)) {
      return refuse("not_allowed", "A new member given the right to manage members needs User's approval: give the task without that right, or ask User.");
    }

    if (input.start === "fork") {
      const callerSession = chatSessions(conversation).find((session) => session.participantId === caller.id);
      const unavailable = this.chat.forks.forkUnavailableReason(caller, callerSession, kind, childHostId);
      if (unavailable) {
        return refuse("fork_unavailable", unavailable);
      }
      // The CLI session is kept for the folder it runs in: the copy runs in
      // the same one.
      permissions.repoRead = ceiling.repoRead;
    }

    const baseHandle = input.handle ?? delegatedMemberHandleBase(role, kind);
    const item: PreparedMember["item"] = {
      handle: uniqueHandle(baseHandle, new Set(chatParticipants(conversation).map((participant) => participant.handle.toLowerCase()))),
      roleConfigId: role.id,
      kind,
      // The provider's model and effort for this chat, then the main session's own.
      model: runtime.model,
      reasoningEffort: normalizeChatReasoningEffort(runtime.reasoningEffort, kind),
      hostId: childHostId,
      agentMode,
      permissions,
      // Where the main session runs (a cloud main session's members run on
      // the same machine), or the other place it named.
      remoteExecution: preservedRemoteExecution(place ? undefined : caller.remoteExecution),
      homeMachineId: place ? place.id : caller.homeMachineId,
      cloudRun: place ? undefined : caller.cloudRun
    };
    try {
      assertParticipantProvidersReady([item], agents, settings.providers ?? [], settings.cliProviderHosts ?? []);
    } catch (error) {
      return refuse("provider_unavailable", error instanceof Error ? error.message : String(error));
    }
    return { item, baseHandle };
  }

  /** Every CLI's readiness where this code runs (the main session's device). */
  private readiness(): Promise<AgentHealth[]> {
    return this.chat.agentEnvironment.detectAgentsForReadiness();
  }

  /** What the member runs on (DelegatedRuntime), as its launch sets it. */
  private async delegatedRuntime(
    participant: Pick<ChatParticipant, "kind" | "model" | "reasoningEffort" | "agentMode" | "permissions" | "hostId" | "hostVendor" | "homeMachineId" | "cloudRun">
  ): Promise<DelegatedRuntime> {
    const own = inCliOwnMode(participant.kind, participant.agentMode, participant.permissions);
    const model = memberEffectiveModel(participant);
    const saved = normalizeChatReasoningEffort(participant.reasoningEffort, participant.kind);
    // A member on a machine runs that machine's Grok, whose models this
    // device's list does not tell (its default model may differ).
    const elsewhere = !this.chat.host.machineRuntime && Boolean(participant.cloudRun || participant.homeMachineId);
    const offered = participant.kind === "grok-cli" && saved && !elsewhere ? await this.grokModelEfforts(model) : undefined;
    const effort = memberEffectiveReasoningEffort(participant, offered);
    return {
      kind: participant.kind,
      model: model ?? null,
      reasoningEffort: effort ?? null,
      // Grok's own list here does not say which efforts the model takes
      // (or it runs elsewhere): its session decides whether this one is sent
      // (grokAcpProcess).
      ...(participant.kind === "grok-cli" && effort && !offered ? { reasoningEffortUnverified: true as const } : {}),
      agentMode: memberInCodexPlan(participant) ? "plan" : own.agentMode,
      requested: { model: participant.model?.trim() || null, reasoningEffort: saved ?? null }
    };
  }

  /** The efforts Grok's own description of the model names (its default one
   *  when none is chosen); undefined when it names none. */
  private async grokModelEfforts(model: string | undefined): Promise<string[] | undefined> {
    const catalog = await this.chat.agentEnvironment.safeCliModelCatalog("grok-cli", model);
    const id = model ?? catalog?.startDefaults?.model;
    const listed = catalog?.models.find((item) => (id ? item.id === id : item.recommended));
    return listed?.reasoningEffortsFromCli ? listed.supportedReasoningEfforts?.map((option) => option.id) : undefined;
  }

  /** Adds a prepared member to the chat as it is now (inside its queue), held
   *  to the main session (markAddedWithoutCard), with a new CLI session. The
   *  main session's own addition is recorded as its auto-applied member
   *  request; one the User's Accord adds is said as her own addition is. */
  private async addNewMember(
    conversation: Conversation,
    mainSession: ChatParticipant,
    prepared: PreparedMember,
    settings: AppSettings,
    /** byUser: the User added it, for an Accord or from the Agents list. */
    options: { reason?: string; title?: string; byUser?: "accord" | "agents" }
  ): Promise<{ child: ChatParticipant; session: ChatParticipantSession }> {
    const handles = new Set(chatParticipants(conversation).map((participant) => participant.handle.toLowerCase()));
    const [validated] = await this.chat.creation.validateParticipants(
      [{ ...prepared.item, handle: uniqueHandle(prepared.baseHandle, handles) }],
      chatParticipants(conversation),
      false,
      settings.chatRoleConfigs.filter((candidate) => !candidate.archivedAt)
    );
    const summary = `Add @${validated.handle}`;
    const memberInput: ChatRosterChangeParticipantInput = {
      handle: validated.handle,
      roleConfigId: validated.roleConfigId,
      kind: validated.kind,
      model: validated.model,
      reasoningEffort: validated.reasoningEffort,
      hostId: validated.hostId,
      agentMode: validated.agentMode,
      permissions: validated.permissions,
      remoteExecution: preservedRemoteExecution(validated.remoteExecution)
    };
    const [marked] = markAddedWithoutCard(conversation, this.chat.rosterChanges.applyPreparedRosterChange(conversation, {
      request: { reason: options.reason, operations: [{ type: "add", participant: memberInput }] },
      participants: [validated],
      summary,
      managementEscalation: false
    }), mainSession.id);
    const child = withTaskTitle(conversation, marked, options.title);
    if (options.byUser) {
      const purpose = options.byUser === "accord" ? " for the Accord" : "";
      conversation.messages.push(createChatMessage("system", `Added @${child.handle} to the chat${purpose}.`, undefined, { threadId: "system" }));
    } else {
      // Recorded as the member change the main session made under its
      // Manage members "allow", one-off (not saved as a preset).
      const request: ChatParticipantChangeRequest = {
        reason: options.reason,
        operations: [{ type: "add_new_participant_to_chat", saveAsPreset: false, participant: memberInput }]
      };
      const approval = newAppToolApproval(conversation, mainSession, APP_PARTICIPANTS_REQUEST_CHANGE_TOOL, "participants.manage", request, summary, "auto-applied");
      approval.approvalScope = "chat";
      approval.appliedParticipantIds = [child.id];
      upsertAppToolApproval(conversation, approval);
      conversation.messages.push(createChatMessage("system", `Auto-applied member request from @${mainSession.handle}: ${summary}.`, undefined, {
        threadId: "system"
      }));
    }
    const session = await this.chat.memberSessions.newSessionForParticipant(child);
    return { child, session };
  }
}

interface PreparedMember {
  item: ChatParticipantInput & { kind: ChatProviderKind };
  baseHandle: string;
}

export interface PreparedAccordMembers {
  settings: AppSettings;
  /** The CLIs ready where the main session's members run, read before the chat's queue. */
  ready: readonly ChatProviderKind[];
  members: PreparedMember[];
}

function chatMainSession(conversation: Conversation): ChatParticipant {
  const main = chatParticipants(conversation).find((participant) => isMainSessionParticipant(conversation.metadata, participant.id));
  if (!main) {
    throw new Error("Only a chat with a main session adds members from its Agents list.");
  }
  return main;
}

/** Each CLI is still one the Accord can add: in the chat's Agents list, with
 *  no member here yet (one may have been added since the dialog opened). */
function assertAccordProviders(conversation: Conversation, kinds: readonly ChatProviderKind[], settings: AppSettings, ready: readonly ChatProviderKind[]): void {
  const members = chatParticipants(conversation).filter((participant) => participant.roleConfigId !== CHAT_ADMINISTRATOR_ROLE_ID);
  const open = new Set(accordCandidates(members, conversation, { ready, defaults: settings.subagentDefaults })
    .providers.map((provider) => provider.kind));
  const missing = kinds.find((kind) => !open.has(kind));
  if (missing) {
    throw new Error(`${CLI_PROVIDER_SETUP[missing].label} is not in this chat's Agents list, or it has a member here already. Start the Accord again.`);
  }
}

/** Why no agent of the chat takes the task: the chat took the CLI out, or it
 *  is not ready where the main session's members run, or the list is empty. */
function subagentRefusal(
  conversation: Conversation,
  settings: AppSettings,
  agents: AgentHealth[],
  subagents: readonly { kind: ChatProviderKind }[],
  kind: ChatProviderKind | undefined,
  cloudRun: boolean,
  /** Another place than the main session's, as User's card names it. */
  where?: string
): { refusal: Record<string, unknown> } {
  const names = (list: readonly { kind: ChatProviderKind }[]): string => list.map((provider) => CLI_PROVIDER_SETUP[provider.kind].label).join(", ");
  const listed = subagents.length > 0 ? ` This chat's agents: ${names(subagents)}.` : "";
  const refuse = (code: string, reason: string) => ({ refusal: delegationRefusal(code, reason) });
  if (!kind) {
    return refuse("provider_not_in_chat", `This chat has no agents: no CLI is ready ${where ? `on ${where}` : "here"}, or User took them all out of the chat's Agents list. Ask User to set one up in Settings or add one back in the chat's side panel.`);
  }
  const label = CLI_PROVIDER_SETUP[kind].label;
  if (subagentRemovedInChat(chatSubagentProvidersOf(conversation.metadata), kind)) {
    return refuse("provider_not_in_chat", `User took ${label} out of this chat's Agents list.${listed} Give the task to one of them, or ask User to add ${label} back in the chat's side panel.`);
  }
  if (cloudRun && kind === "gemini-cli") {
    return refuse("provider_unavailable", `${label} does not run on Cloud run, where this chat's members run.${listed}`);
  }
  const reason = where ? `${label} is not ready on ${where}.`
    : agentReadinessReason(readinessForProvider(kind, agents, settings.providers ?? []), label) ?? `${label} is not ready here.`;
  return refuse("provider_unavailable", `${reason}${listed}`);
}

/** What app_chat_delegate_task says the member runs on, so the caller can
 *  check what was launched: `model` and `reasoningEffort` are what its CLI
 *  is launched with (null: the CLI's own default; memberEffectiveRuntime),
 *  `requested` what was saved for it. */
interface DelegatedRuntime {
  kind: ChatProviderKind;
  model: string | null;
  reasoningEffort: string | null;
  /** Grok: whether its model takes this effort is not known here. */
  reasoningEffortUnverified?: true;
  agentMode: ChatAgentMode;
  requested: { model: string | null; reasoningEffort: string | null };
}

const PENDING_MEMBER_NOTE = "Not added yet: User approves or declines it on a card. Approved, it is added and given its task, and its reply comes back to you; declined, nothing is added and you are not woken. End your turn or go on with other work; do not ask again or poll.";

const MEMBER_ADDED_WITHOUT_TASK_NOTE = "Added without a task: nothing was sent to it and nothing runs. It waits until User writes to it in its session, or until you give it work (app_chat_delegate_task with its handle as assignee, or app_chat_request_participants).";

/** A brief's first line, as the task's title when none was given. */
function firstLine(text: string): string {
  const line = text.split("\n").map((part) => part.trim()).find(Boolean) ?? "Task";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** What the main session is told when a task went on the board for a
 *  member that was then not asked. */
function notAskedNote(taskId: string, handle: string): string {
  return `Task ${taskId} is on the board as @${handle}'s, but @${handle} was not asked. Give it to someone, move it or close it with app_tasks_update.`;
}
