import { memberPlanSeed, settleReplyFileChanges } from "./pendingReplies";
import { applyChatAccessOptionById } from "../../../../shared/chatAccessModes";
import { ARCHIVE_STOP, MEMBER_STOP } from "../requests/requestAnswers";
import { memberMovedNote } from "../../../../shared/memberSessionMove";
import { isMainSessionChat } from "../../../../shared/mainSession";
import { isForkableSessionParticipant } from "../../../../shared/forkToNewChat";
import type { ChatAgentPermissions, ChatMessage, ChatExecutionLeaseMetadata, ChatParticipant, ChatPendingMention, Conversation } from "../../../../shared/types";
import { effectiveChatAgentPermissionsForProvider, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { parseNativeGoalCommand } from "../../../../shared/nativeGoalCommand";
import { isServerNotice } from "../../../../shared/serverNotices";
import { chatParticipantHome, chatParticipantHomeUnassignedMessage, runsOnThisComputerOnly } from "../../../../shared/chatParticipantHome";
import { claudeCodePermissionMode, isForkSourceMissingError, type ClaudePermissionMode, type CliAgentReplyStart } from "../../cliAgents";
import type { ParticipantRunResult } from "../../providers";
import { NativeProcessUnavailableError } from "../../nativeProcess";
import { consumeOneTimePermissionApprovals, oneTimePermissionApprovalsForParticipant } from "../approvals/permissionGrants";
import { pendingChoiceFromAgentReply } from "../choices/choiceRecords";
import { updateParticipantContextUsage } from "../compaction/contextUsage";
import { saveLateToolSurface, updateParticipantToolSurface } from "../members/toolSurfaces";
import { CHAT_WARM_AGENT_IDLE_TIMEOUT_MS } from "../constants";
import { missingRunFolderText, startFailedOnMissingPath } from "../host/runFolders";
import { claudeMemberMode, cliParticipantWithHost, lockParticipantRoleVersion, participantForRun, upsertSession } from "../members/identity";
import {
  agentModeForSession, appMcpClientGenerationIdFor, cliParticipantForSession,
  runPathForParticipant, warmAgentContextKey
} from "../members/roleRuntime";
import { closedByQuit, INTERRUPTED_REPLY_TEXT, markStoppedByQuit } from "../runs/interruptions";
import {
  forkCopyFailed, forkedMemberIdentityNote, forkStartedCleanIdentityNote, forkStartedCleanNotice, forgetProviderSwitch, importedMainSessionNote, otherChatForkOrigin, providerSwitchedNote,
  recordReplySessionCut
} from "../sessions/forkNotes";
import { chatHistoryFiles } from "../store/chatFolder";
import { recordLastMessageByParticipant } from "../store/lastMessages";
import { createChatMessage } from "../store/messages";
import {
  commitPromptContextPointerAdvance, forgetPromptContextPointers, promptContextScopeForTrigger, waitForEarlierMessages
} from "./promptContextRecords";
import {
  appMcpToolInventoryKeyFor, appMcpToolNamesFor, appToolCapabilitiesForRun, claudeMemberSessionName, combinedChainRootIds,
  combinedRequestDepth, memberHasBrowser, newMessageNonce, preauthorizedAppMcpToolNamesFor
} from "./promptSections";
import {
  cliStartedReplyStart, emitProgress, endReplyPart, markParticipantMessageSentNow, markParticipantMessageStoppedByUser, markParticipantMessageStopUnconfirmed,
  mobileEventIdFromChatTrigger, processingTranscriptWithTerminalMessage, withCliStartedReplyStart, withWorkedTime
} from "./replyMessages";
import { answerOwedTo, handledMembers, mayHaveNothingNew, noteNothingNew, resultWithoutNothingNew } from "./nothingNewTurns";
import { endQueuedReply } from "./takenBackMessages";
import { requestsTaken } from "./waitingRequests";
import { memoryNotesBlock, startTurnMemoryNotes } from "./turnMemoryNotes";
import { memberSkillsLaunchDir } from "../../memberSkills";
import type { MessageWriteGate } from "./types";
import { unsentAnswersNote } from "./unsentAnswersNote";
import type { ChatAppMcpTokenGrant, ChatMemberAccess, ChatPromptContextScope, ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** One turn of a member that runs here, from its prompt to its saved reply. */
export class ParticipantTurn {
  /** Move notes a running turn of the member carries (memberMovedNote). */
  private readonly moveNotesInFlight = new Set<string>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "accord" | "activeRuns" | "agentEnvironment" | "appMcpGrants" | "appQuit" | "approvalDecisions" | "attachments" | "backgroundTasks"
      | "chatHistory" | "choiceExpiry" | "claudeModes" | "codexApprovals" | "compactionRight" | "environmentSaves" | "executorLeases" | "forks" | "host"
      | "memberSessions" | "paperFiles" | "pendingReplies" | "permissionRequests" | "promptContext" | "promptSuggestions" | "questionMessages" | "queueEdits" | "requestSettling" | "scheduledTasks"
      | "selfCompactionResumes" | "selfResumedTurns" | "store" | "tasks" | "turnPrompt" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "appMcp" | "cliRunner" | "debugLogs">
  ) {}

  async runParticipantTurn(
    conversation: Conversation,
    participant: ChatParticipant,
    triggerMessage: ChatMessage,
    runId: string,
    signal: AbortSignal | undefined,
    progress: ProgressCallback | undefined,
    options: {
      continuation?: boolean;
      warnings: string[];
      promptConversation?: Conversation;
      workspacePath?: string;
      promptContextScope?: ChatPromptContextScope;
      /** Messages outside the scope this turn reads too (preparePromptContextForRun). */
      extraPromptContextMessageIds?: readonly string[];
      participantRequestDepth?: number;
      participantRequestBatchId?: string;
      chainRootId?: string;
      turnSegmentId: string;
      existingPendingMessage?: ChatMessage;
      writeGate?: MessageWriteGate;
      /** Its message waits in the member's CLI behind the running step
       *  (ParticipantTurnReservation.behindMemberTurn): the reply stays
       *  queued until the CLI starts it. */
      queuedInCli?: boolean;
      /** Its message is in the member's Claude Code CLI (a request delivered
       *  now gets the CLI's send-now from here). */
      onCliMessageWritten?: () => void;
      /** A request delivered now to a Codex member: steered into its running
       *  turn (CliAgentRunOptions.steerIntoRunningTurn). */
      steerIntoRunningTurn?: (outcome: "steered" | "not-steered" | "after-turn") => void;
      /** Requests that go out with the trigger (TurnQueue takeCombinableTurns). */
      combinedTriggers?: ChatMessage[];
      /** Its message joins the member's running turns (ChatMessageMetadata.continuesRunIds). */ continuesRunIds?: string[];
    }
  ): Promise<ChatMessage[]> {
    this.chat.host.assertOwnsParticipant(participant);
    const sessionState = await this.chat.memberSessions.sessionForParticipant(conversation, participant, runId);
    const session = sessionState.session;
    const sourcePromptConversation = options.promptConversation ?? conversation;
    // The goal its message asks for, and what its prompt says of it without the command.
    const readTrigger = () => {
      const goal = triggerMessage.role === "user" && triggerMessage.metadata?.nativeCommand?.name === "goal" ? triggerMessage.metadata.nativeCommand : undefined;
      const parsed = goal ? parseNativeGoalCommand(triggerMessage.content) : { kind: "none" as const };
      if (parsed.kind !== "valid") return { nativeGoal: goal, promptTriggerMessage: triggerMessage, promptConversation: sourcePromptConversation };
      const said = { ...triggerMessage, content: parsed.contentWithoutCommand };
      return { nativeGoal: goal, promptTriggerMessage: said,
        promptConversation: { ...sourcePromptConversation, messages: sourcePromptConversation.messages.map((message) => message.id === said.id ? said : message) } };
    };
    let { nativeGoal, promptTriggerMessage, promptConversation } = readTrigger();
    const workspacePath = options.workspacePath ?? await this.chat.chatHistory.ensureHistoryFiles(promptConversation);
    // A member made as a fork starts from a copy of its source session (prompted as a resumed one).
    const forkSource = !session.sessionId?.trim() && session.forkFrom?.sessionId && session.forkFrom.kind === participant.kind &&
      isForkableSessionParticipant(participant) ? session.forkFrom : undefined;
    const isResumingSession = Boolean(session.sessionId) || Boolean(forkSource) || sessionState.joinsStarting === true;
    // An imported thread's session, not yet told it is this chat's main
    // session: told now, in full, as a new session would be at its start.
    const importNotTold = session.importIntroPending === true;
    const compactionRestate = await this.chat.turnPrompt.prepareCompactionRestate(conversation, participant, session, promptTriggerMessage, isResumingSession, runId);
    const taskReminder = this.chat.tasks.leftInWork(conversation, participant.id, triggerMessage.id, options); // its tasks left In progress, asked meanwhile
    const unsentAnswers = unsentAnswersNote(this.chat.paperFiles.papers, conversation, participant, promptTriggerMessage);
    // Its folder as this turn runs it (its rights with what the User granted
    // once; a read with no side effect, before the turn claims a grant).
    let ownCliMemoryLookup: Promise<string[]> | undefined; // looked up only when the list or picks are asked
    const ownCliMemory = () => ownCliMemoryLookup ??= this.chat.memberSessions.ownCliMemoryPlaces(participant.kind, runPathForParticipant(conversation, participant,
      workspacePath, agentModeForSession(session, participant), this.chat.permissionRequests.participantPermissionsForRun(conversation, participant)));
    // Members' memory, asked now while the rest of the turn is prepared.
    const memoryNotes = startTurnMemoryNotes(this.chat.memberSessions, {
      conversation, participant, session, isResumingSession, importNotTold, continuation: options.continuation, triggerContent: promptTriggerMessage.content, ownCliMemory,
      instructionsTakeList: session.roleRuntime !== "prompt-fallback"
    });
    // A Claude Code member may take this message while an earlier one is still waiting in its CLI; context counts as
    // delivered only once the CLI has handed that message to a step (onReplyStarted below).
    const sharedClaudeTurn = this.chat.turnQueue.cardAnswers.mode(conversation, participant, triggerMessage) === "shared";
    // Its reply starts after the CLI's work before it (a goal she made of a message in the queue, too).
    const startsLater = sharedClaudeTurn || Boolean(options.queuedInCli);
    // How a reply its CLI never started ends (endQueuedReply): taken back while its message waited
    // (ActiveRuns.takenBackRunIds), stopped (not by Send now, the archive or a quit: each says so as for a turn that
    // ran), or only ended.
    const queuedReplyEnd = (): "taken-back" | "stopped" | "ended" => {
      if (!signal?.aborted || this.chat.appQuit.endsByQuit(runId) || this.chat.activeRuns.sentNowRunIds.has(runId)) return "ended";
      if (this.chat.activeRuns.takenBackRunIds.has(runId)) return "taken-back";
      return signal.reason === ARCHIVE_STOP || signal.reason === MEMBER_STOP || this.chat.activeRuns.memberStoppedWaitingRunIds.has(runId) ? "ended" : "stopped";
    };
    // Its waiting bubble was made before its turn (ParticipantBatch), which takes it away: a member Stop dropped it from the queue.
    const droppedWaitingByMemberStop = (): boolean => Boolean(options.existingPendingMessage && signal?.aborted) && !this.chat.activeRuns.sentNowRunIds.has(runId) && this.chat.activeRuns.memberStoppedWaitingRunIds.has(runId);
    // One nonce for everything this message carries (buildPromptParts).
    const turnNonce = newMessageNonce();
    const requestDepth = combinedRequestDepth(options.participantRequestDepth, options.combinedTriggers);
    const triggers = [triggerMessage, ...options.combinedTriggers ?? []];
    const owedTo = answerOwedTo(conversation, participant, triggers, options.continuesRunIds);
    const nothingNewAllowed = mayHaveNothingNew(participant, triggers, Boolean(owedTo));
    const prepareContext = () => this.chat.promptContext.preparePromptContextForRun(
      conversation,
      promptConversation,
      participant,
      promptTriggerMessage,
      options.promptContextScope ?? promptContextScopeForTrigger(promptTriggerMessage),
      isResumingSession,
      sharedClaudeTurn ? undefined : runId,
      options.extraPromptContextMessageIds,
      turnNonce,
      options.combinedTriggers?.map((message) => message.id)
    );
    let preparedPromptContext = await prepareContext();
    const agentMode = agentModeForSession(session, participant);
    // A once-only approval is used by one turn: one that another turn of the
    // member still running has already applied is not applied again.
    const oneTimePermissionApprovals = oneTimePermissionApprovalsForParticipant(conversation, participant)
      .filter((approval) => !this.chat.permissionRequests.oneTimeApprovalClaimedByOtherRun(approval.id, runId));
    const appliedOneTimePermissionApprovalIds: string[] = [];
    const granted = this.chat.permissionRequests.participantPermissionsForRun(
      conversation,
      participant,
      oneTimePermissionApprovals,
      appliedOneTimePermissionApprovalIds
    );
    // As the User's switches are now (managesScheduledTasksWithoutCard; compaction: CompactionRight).
    const permissions = await this.chat.compactionRight.withRightNow(conversation, participant, await this.chat.scheduledTasks.withSchedulingWhileOn(conversation, participant, granted));
    for (const approvalId of appliedOneTimePermissionApprovalIds) {
      this.chat.permissionRequests.oneTimeApprovalClaims.set(approvalId, runId);
    }
    session.participantPermissions = normalizeChatAgentPermissions(permissions);
    // Claude Code's own modes: the mode the member is in as this turn read it, and the mode this turn runs. A
    // once-only grant of file edits ("Allow once") is no mode of the session, which overlapping turns of the member
    // share (its live process): it lets this run's next file edit through, once, when Claude Code asks for it, as
    // "Yes, allow once" does in the CLI (claudeOnceEditGrants, requestToolPermissionFromTool).
    const claudeModeRead = claudeMemberMode(conversation, participant);
    const ownModeBase = claudeModeRead ? normalizeChatAgentPermissions(participantForRun(conversation, participant).permissions) : undefined;
    const onceEditGrant = Boolean(ownModeBase && !ownModeBase.workspaceWrite && permissions.workspaceWrite);
    const cliPermissions: ChatAgentPermissions = onceEditGrant ? { ...permissions, workspaceWrite: false } : permissions;
    const claudeModeForTurn = claudeModeRead ? claudeCodePermissionMode(agentMode, cliPermissions) : undefined;
    // Nothing saved this chat since the app started: what this turn read is
    // the saved mode a later change is told apart from.
    if (claudeModeRead && !this.chat.claudeModes.savedClaudeMemberModes.has(`${conversation.id}:${participant.id}`)) {
      this.chat.claudeModes.savedClaudeMemberModes.set(`${conversation.id}:${participant.id}`, claudeModeRead);
    }
    const usePromptRole = session.roleRuntime === "prompt-fallback";
    const includeRefreshedRoleInstructions = isResumingSession && sessionState.instructionsRefreshed;
    const primaryIncludeRoleInstructions = (usePromptRole && !isResumingSession) || includeRefreshedRoleInstructions || importNotTold;
    const memoryNotesNow = await memoryNotes.block();
    // Claude Code and Codex get the list with their instructions (appended
    // system prompt, developer instructions) on every launch, so a CLI that
    // renders them again after it compacts has it; a new session needs it in
    // no message then, and its first message starts with what was asked, as
    // the CLI names the session by it. Any other turn that is to be told the
    // list, and the prompt that carries the instructions itself, gets it in
    // the message, after the message's own text.
    const memoryListInInstructions = !usePromptRole && !isResumingSession && Boolean(memoryNotesNow.list) &&
      memoryNotesNow.instructionsList === memoryNotesNow.list;
    const memoryIndexBlock = memoryNotesBlock(memoryNotesNow, memoryListInInstructions);
    const fullMemoryBlock = memoryNotesBlock(memoryNotesNow);
    // It moved here with its session: told once where it is now (until a
    // turn of it succeeded, below).
    const moveNoteKey = session.movedHere ? `${conversation.id}:${participant.id}:${session.movedHere.at}` : undefined;
    // A turn that overlaps one already carrying the note does not carry it too.
    const moveNoteBlock = session.movedHere && moveNoteKey && !this.moveNotesInFlight.has(moveNoteKey)
      ? memberMovedNote(session.movedHere, runPathForParticipant(conversation, participant, workspacePath, agentMode, permissions), process.platform)
      : undefined;
    const carriedMoveNote = moveNoteBlock && moveNoteKey ? moveNoteKey : undefined;
    if (carriedMoveNote) this.moveNotesInFlight.add(carriedMoveNote);
    // A fork's copy holds its source's instructions: who it is and its own
    // access are said with its messages until its CLI began on one (its
    // first turn may fail after the copy was made: the copy's id is reported
    // before the turn runs).
    const forkNotTold = Boolean(forkSource) || (Boolean(session.forkedFromParticipantId) && !session.instructionsAccessHash);
    const identityNoteBlock = forkedMemberIdentityNote(conversation, participant, session, forkNotTold)
      ?? (importNotTold ? (session.providerSwitchedFrom ? providerSwitchedNote(participant, session.providerSwitchedFrom) : importedMainSessionNote(participant)) : undefined);
    const browser = memberHasBrowser(this.deps.appMcp, this.chat.host.ownsParticipant(participant));
    const access: ChatMemberAccess = {
      agentMode,
      permissions,
      // Told only while the User's switch lets it (savesNewVariablesWithoutCard).
      saveEnvironmentWithoutAsking: await this.chat.environmentSaves.savesNewVariablesWithoutCard(conversation, participant),
      browser
    };
    // Compacted since its access was last said (accessRestateDue; after a
    // restart, as its session keeps it): said again in full. A new session
    // starts from its launch's text, which holds its access now.
    const { restateKey, restateDue, skillRestateNote, compactionsAtStart: restateSince, namedSkills } = compactionRestate;
    const carriesCurrentAccess = restateDue || !isResumingSession || importNotTold;
    const accessNote = forkNotTold || restateDue
      ? `Your access: ${this.chat.turnPrompt.participantDynamicHeader(conversation, participant, session, access)}`
      : isResumingSession ? this.chat.memberSessions.accessChangedNote(conversation, participant, session, access) : undefined;
    // The message's pictures and attached files, prepared for the CLI.
    const filesForCli = () => this.chat.attachments.turnImagesForCli(conversation.id, promptTriggerMessage, participant, turnNonce);
    let turnImages = await filesForCli();
    const imageOptions = { get unavailableImagesNote() { return turnImages.unavailableNote; }, get picturesNote() { return turnImages.picturesNote; }, get filesNote() { return turnImages.filesNote; }, get imageCount() { return turnImages.images?.items.length ?? 0; },
      combinedTriggers: options.combinedTriggers?.length ? options.combinedTriggers : undefined, taskReminderNote: await taskReminder, unsentAnswersNote: await unsentAnswers, skillRestateNote: skillRestateNote || undefined, mayHaveNothingNew: nothingNewAllowed };
    const buildPrimary = () => this.chat.turnPrompt.buildPromptParts(promptConversation, participant, session, promptTriggerMessage, workspacePath, Boolean(options.continuation), {
      includeRoleInstructions: primaryIncludeRoleInstructions,
      turnNonce,
      ...access,
      promptContextBlock: preparedPromptContext.block,
      memoryIndexBlock,
      moveNoteBlock,
      identityNoteBlock,
      accessNote,
      ...imageOptions
    });
    const buildFallback = () => this.chat.turnPrompt.buildPrompt(promptConversation, participant, session, promptTriggerMessage, workspacePath, Boolean(options.continuation), {
      includeRoleInstructions: true,
      turnNonce,
      ...access,
      promptContextBlock: preparedPromptContext.block,
      memoryIndexBlock: fullMemoryBlock,
      moveNoteBlock,
      ...imageOptions
    });
    // A fork whose source session is gone starts clean from this prompt
    // (the CLI's resume-miss fallback): it is still told who it is, with its
    // role's instructions, as the fork would have been.
    const buildResumeFallback = () => isResumingSession
      ? this.chat.turnPrompt.buildPrompt(promptConversation, participant, session, promptTriggerMessage, workspacePath, Boolean(options.continuation), {
          // An Antigravity or Grok session made again may not take its
          // instructions (acpSystemPrompt): they go with what it held.
          includeRoleInstructions: usePromptRole || session.roleRuntime === "acp-session-instructions" || includeRefreshedRoleInstructions || Boolean(forkSource),
          turnNonce,
          ...access,
          promptContextBlock: preparedPromptContext.resumeFallbackBlock,
          memoryIndexBlock: fullMemoryBlock,
          moveNoteBlock,
          ...imageOptions,
          ...(forkSource ? { identityNoteBlock: forkStartedCleanIdentityNote(conversation, participant, session) } : {})
        })
      : undefined;
    let [primary, promptFallbackPrompt, resumeFallbackPrompt] = [buildPrimary(), buildFallback(), buildResumeFallback()];
    const combinedRequestMessageIds = imageOptions.combinedTriggers?.map((message) => message.id);
    if (combinedRequestMessageIds) void this.deps.debugLogs.write("chat.requests.combined", { conversationId: conversation.id, participantId: participant.id, runId, triggerMessageId: triggerMessage.id, combinedRequestMessageIds });
    let prompt = primary.prompt;
    const role = usePromptRole ? undefined : this.chat.agentEnvironment.cliRoleOptions(conversation, participant, session, access, workspacePath, promptFallbackPrompt,
      memoryNotesNow.instructionsList);
    void this.deps.debugLogs.write("chat.prompt.size", {
      conversationId: conversation.id,
      participantId: participant.id,
      participantHandle: participant.handle,
      runId,
      includeRoleInstructions: primaryIncludeRoleInstructions,
      resuming: isResumingSession,
      instructionsRefreshed: sessionState.instructionsRefreshed,
      sections: primary.sections,
      promptFallbackSize: promptFallbackPrompt.length,
      resumeFallbackSize: resumeFallbackPrompt?.length ?? 0,
      roleInstructionsSize: role?.instructions.length ?? 0,
      memoryListInInstructionsSize: role ? memoryNotesNow.instructionsList?.length ?? 0 : 0,
      memoryListInMessage: Boolean(memoryNotesNow.list) && !memoryListInInstructions,
      memoryFullNotesChangedSize: memoryNotesNow.fullNotes?.length ?? 0
    });
    const runPath = runPathForParticipant(conversation, participant, workspacePath, agentMode, permissions);
    let cliParticipant = cliParticipantForSession(participant, session);
    let pendingMessage: ChatMessage;
    if (options.existingPendingMessage) {
      pendingMessage = await this.chat.pendingReplies.prepareExistingPendingMessageForRun(
        conversation,
        options.existingPendingMessage,
        cliParticipant,
        triggerMessage,
        Boolean(options.continuation),
        {
          turnSegmentId: options.turnSegmentId,
          participantRequestDepth: requestDepth,
          participantRequestBatchId: options.participantRequestBatchId,
          chainRootId: options.chainRootId,
          combinedRequestMessageIds, continuesRunIds: options.continuesRunIds
        },
        { keepQueued: Boolean(options.queuedInCli) }
      );
    } else {
      pendingMessage = createChatMessage(
        "participant",
        "",
        cliParticipant,
        {
          threadId: triggerMessage.metadata?.threadId ?? triggerMessage.id,
          parentMessageId: triggerMessage.id,
          chatThreadRootId: triggerMessage.metadata?.chatThreadRootId,
          sourceMessageId: triggerMessage.id,
          requesterParticipantId: options.continuation ? triggerMessage.participantId : undefined,
          approvedContinuation: options.continuation || undefined,
          ...handledMembers(participant, triggerMessage),
          runId,
          turnSegmentId: options.turnSegmentId,
          participantRequestDepth: requestDepth,
          participantRequestBatchId: options.participantRequestBatchId,
          participantRequestChainRootId: options.chainRootId,
          combinedRequestMessageIds, ...(options.continuesRunIds?.length ? { continuesRunIds: options.continuesRunIds } : {}),
          queuedBehind: options.queuedInCli ? { handle: participant.handle } : undefined,
          turnQueued: options.queuedInCli ? true : undefined
        },
        "pending"
      );
      this.chat.activeRuns.setTargetRunPendingMessageId(runId, pendingMessage.id);
      await this.chat.store.withChatMutation(conversation, async () => {
        this.chat.approvalDecisions.resolveSupersededParticipantInteractions(conversation, participant.id, pendingMessage.id);
        conversation.messages.push(pendingMessage);
        requestsTaken(conversation, participant.id, [triggerMessage.id, ...combinedRequestMessageIds ?? []]);
        this.chat.choiceExpiry.noteChoiceExpiry(conversation);
        recordLastMessageByParticipant(conversation, pendingMessage);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
      });
    }
    const progressSink = this.chat.pendingReplies.createAgentProgressSink(
      runId,
      progress,
      participant,
      pendingMessage.id,
      mobileEventIdFromChatTrigger(triggerMessage),
      await memberPlanSeed(conversation.messages, participant, session.sessionId)
    );
    const unregisterRunProgressCallback = this.chat.activeRuns.registerRunProgressCallback(runId, progress);
    // `permissions.request` is force-added to every run's grant (independent of the
    // role's configured capabilities), and a Claude Code member's grant also has
    // `permissions.prompt` (memberToolCapabilities). The Default/Auto tool-permission
    // bridge depends on both: `requestToolPermissionFromTool` gates on
    // `permissions.request` and the appMcp `app_tool_permission` handler on both,
    // so if either is ever removed or scoped back to role config, native
    // escalation silently denies every un-pre-approved tool call.
    const appToolCapabilities = appToolCapabilitiesForRun(conversation, participant, session, permissions, await this.chat.accord.accordFromAnySession(), browser);
    const appMcpToolNames = appMcpToolNamesFor(appToolCapabilities);
    const appMcpToolInventoryKey = appMcpToolInventoryKeyFor(appMcpToolNames);
    const appMcpClientGenerationId = appMcpClientGenerationIdFor(conversation, participant, session, appMcpToolInventoryKey);
    const appMcpGrant: ChatAppMcpTokenGrant = {
      conversationId: conversation.id,
      participantId: participant.id,
      roleConfigId: session.roleConfigId,
      roleConfigVersion: session.roleConfigVersion,
      capabilities: appToolCapabilities,
      ...(isMainSessionChat(conversation.metadata) ? { mainSessionChat: true } : {}),
      clientGenerationId: appMcpClientGenerationId,
      expectedToolNames: appMcpToolNames,
      triggerMessageId: triggerMessage.id,
      triggerThreadId: triggerMessage.metadata?.threadId ?? triggerMessage.id,
      triggerParentMessageId: triggerMessage.metadata?.parentMessageId,
      triggerChatThreadRootId: triggerMessage.metadata?.chatThreadRootId,
      snapshotMaxSequence: Math.max(0, promptConversation.messages.length - 1),
      continuation: Boolean(options.continuation),
      runId,
      turnSegmentId: options.turnSegmentId,
      agentMode,
      runPermissions: effectiveChatAgentPermissionsForProvider(participant.kind, agentMode, cliPermissions),
      participantRequestDepth: requestDepth,
      participantRequestBatchId: options.participantRequestBatchId,
      chainRootId: options.chainRootId,
      combinedChainRootIds: combinedChainRootIds(imageOptions.combinedTriggers),
      historyMarkdownPath: chatHistoryFiles(workspacePath).markdownPath,
      historyJsonPath: chatHistoryFiles(workspacePath).jsonPath
    };
    // A Claude Code member's warm process takes this message while it may
    // still be working on an earlier one (or on a step it started itself), and
    // the member has one app tool token. Its grant names the run and thread the
    // tools act for, so it moves to this run only when the CLI hands this
    // message to a step; until then the earlier work keeps acting for itself.
    const memberKey = `${conversation.id}:${participant.id}`;
    // Claude Code's own modes: the mode the member is in as its message goes
    // in. A mode she picked after this turn read the member is the one (it was
    // set in the live process already); else this turn's own.
    const claudeModeNow = claudeModeForTurn
      ? (): ClaudePermissionMode => {
          const saved = this.chat.claudeModes.savedClaudeMemberModes.get(memberKey);
          return saved !== undefined && saved !== claudeModeRead ? saved : claudeModeForTurn;
        }
      : undefined;
    // The grant goes by that mode too, when it is issued: issued at the reply's
    // start, it must not take back a mode set in the process since.
    const grantNow = (): ChatAppMcpTokenGrant => {
      const mode = claudeModeNow?.();
      if (!mode || mode === claudeModeForTurn) return appMcpGrant;
      const access = applyChatAccessOptionById("claude-code", mode, cliPermissions);
      return { ...appMcpGrant, agentMode: access.agentMode, runPermissions: effectiveChatAgentPermissionsForProvider(participant.kind, access.agentMode, access.permissions) };
    };
    const existingConnection = this.chat.appMcpGrants.appMcpTokens.has(memberKey) ? this.chat.appMcpGrants.appMcpConnections.get(memberKey) : undefined;
    const grantAtReplyStart = (participant.kind === "claude-code" || (participant.kind === "codex-cli" && Boolean(options.steerIntoRunningTurn))) && (!nativeGoal || startsLater) && Boolean(existingConnection);
    const grantThisRun = (): void => {
      const grant = grantNow();
      this.chat.appMcpGrants.issueAppMcpConnection(conversation, participant, grant);
      if (participant.kind === "claude-code") this.chat.appMcpGrants.lastAppMcpGrants.set(memberKey, grant);
    };
    // Its CLI has its message (ActiveRuns.cliHas) and started on it: what it said and the skills it selected are the session's from
    // now. A message withdrawn from its queue, or never written, sets none.
    let replyStarted = false;
    const written = (): boolean => this.chat.activeRuns.promptSentRunIds.has(runId) && !this.chat.activeRuns.waitingRunIds.has(runId);
    const cliHas = (): boolean => this.chat.activeRuns.cliHas(runId);
    const said = { restateKey, compactionsAtStart: restateSince, carriesCurrentAccess, namedSkills, carriedMemoryList: memoryNotesNow.listGiven === true };
    const noteSaid = (): void => {
      delete session.importIntroPending;
      forgetProviderSwitch(session);
      if (memoryNotesNow.fullNotesGiven) session.memoryFullNotesGiven = memoryNotesNow.fullNotesGiven;
      if (carriedMoveNote) delete session.movedHere;
    };
    const cliTook = (): void => {
      if (!replyStarted || !cliHas()) return;
      noteSaid();
      this.chat.turnPrompt.promptReachedCli(conversation, participant, session, promptTriggerMessage, access, said, runId);
    };
    const onReplyStarted = (start?: CliAgentReplyStart): void => {
      if (grantAtReplyStart) grantThisRun();
      if (sharedClaudeTurn && preparedPromptContext.pointerAdvance) {
        this.chat.promptContext.registerInFlightPromptContext(conversation.id, participant.id, preparedPromptContext.pointerAdvance, runId);
      }
      this.chat.activeRuns.waitingRunIds.delete(runId);
      replyStarted = true;
      cliTook();
      if (startsLater) {
        const started = cliStartedReplyStart(conversation, pendingMessage, start);
        if (started) {
          // The run's own copy too: its "Worked for …" is counted from it.
          pendingMessage.metadata = withCliStartedReplyStart(pendingMessage.metadata, started);
          void this.chat.pendingReplies.noteCliStartedReply(conversation, pendingMessage.id, started).catch((error: unknown) => {
            void this.deps.debugLogs.write("chat.cli-started-reply.error", {
              conversationId: conversation.id,
              participantId: participant.id,
              runId,
              error: error instanceof Error ? error.message : String(error)
            });
          });
        }
      }
    };
    const firstGrant = grantAtReplyStart ? undefined : grantNow();
    const appMcp = grantAtReplyStart ? existingConnection : this.chat.appMcpGrants.issueAppMcpConnection(conversation, participant, firstGrant!);
    if (firstGrant && participant.kind === "claude-code") {
      this.chat.appMcpGrants.lastAppMcpGrants.set(memberKey, firstGrant);
    }
    emitProgress(runId, progress, "debate", `@${participant.handle} is responding.`, {
      participantLabel: `@${participant.handle}`,
      agentProgress: {
        participantId: participant.id,
        participantLabel: `@${participant.handle}`,
        state: "running",
        messageId: pendingMessage.id
      }
    });
    // Before the read: a change told while it is read still judges its process.
    const agentEnvGeneration = this.deps.cliRunner.environmentGeneration?.();
    const agentEnvironment = await this.chat.agentEnvironment.agentEnvironmentForParticipant(participant, cliParticipant.model);
    cliParticipant = cliParticipantWithHost(cliParticipant, agentEnvironment);
    // The last session id this turn's CLI reported (a fork's copy, or one
    // Claude Code was given before it made it).
    let reportedHere: string | undefined;
    const persistSessionId = (sessionId: string, roleRuntime?: "prompt-fallback"): void => {
      reportedHere = sessionId.trim() || reportedHere;
      this.chat.memberSessions.persistParticipantSessionId(conversation, session, sessionId, roleRuntime);
    };
    // A turn that cannot start: its reply says why, and the cards it raised close.
    const refuse = (message: string): ChatMessage[] => {
      pendingMessage.status = "error";
      pendingMessage.content = message;
      options.warnings.push(message);
      this.chat.approvalDecisions.markPendingAppToolApprovalsForRunTerminal(conversation, runId, message, true);
      return [pendingMessage];
    };
    let executionLease: ChatExecutionLeaseMetadata | undefined;
    try {
      // Held from here, inside the try its finally ends.
      if (onceEditGrant) this.chat.claudeModes.claudeOnceEditGrants.set(runId, appliedOneTimePermissionApprovalIds.slice());
      progressSink.beginAttempt();
      // A member whose home is a machine never reaches here: it is dispatched to
      // that machine before its turn is prepared. What can still arrive is a
      // member that was set to run on the cloud worker this app no longer has,
      // and it has no machine to run on until the User gives it one.
      const home = chatParticipantHome(participant);
      if (home.kind === "unassigned") {
        return refuse(chatParticipantHomeUnassignedMessage(participant.handle));
      }
      if (runsOnThisComputerOnly(participant) && home.kind !== "this-machine") {
        // Refused here instead of failing on the machine as "provider removed".
        return refuse(`@${participant.handle} cannot start: members on an added provider (${participant.hostLabel ?? "provider"}) run on this computer only. Choose this computer as its machine in the member settings.`);
      }
      if (agentEnvironment.problem) {
        await this.chat.agentEnvironment.closeWarmAgentsForParticipant(conversation.id, participant.id);
        return refuse(`${agentEnvironment.problem}.`);
      }
      // A member's first turn here, on a provider perhaps chosen elsewhere (a
      // chat the phone made from an offer this computer published earlier):
      // the run still decides (readiness can be stale), and a first turn that
      // fails on a CLI that is not ready here says so (firstTurnProviderProblem).
      const firstTurnHere = !session.sessionId && !forkSource;
      executionLease = this.chat.executorLeases.acquireParticipantExecutorLease(conversation, participant, session, "desktop");
      pendingMessage.metadata = {
        ...pendingMessage.metadata,
        executionLease
      };
      if (options.writeGate) {
        await waitForEarlierMessages(options.writeGate, signal);
      }
      // A main session made by Fork to new chat whose member's session is
      // not here starts clean: the chat says so before the turn runs, as the
      // fork's other notices are said (postForkNotice).
      if (sessionState.forkOriginUnavailable) {
        this.chat.forks.postForkNotice(conversation, participant, "origin-unavailable", sessionState.forkOriginUnavailable);
      }
      // `clean`: a fork whose copy could not be made starts a session of its
      // own from the saved chat context, in this same turn (below).
      const runCliOnce = (clean = false): Promise<ParticipantRunResult> => this.deps.cliRunner.run(cliParticipant, clean ? resumeFallbackPrompt ?? prompt : prompt, runPath, undefined, "chat", signal, {
        persistSession: true,
        ...(clean ? {} : {
          sessionId: session.sessionId,
          ...(forkSource ? { forkFromSessionId: forkSource.sessionId, ...this.chat.forks.forkCutRunOption(conversation, participant, forkSource) } : {})
        }),
        extraReadableDirs: [workspacePath],
        memberSkillsDir: memberSkillsLaunchDir(conversation.id, participant.id),
        resumeFallbackPrompt,
        ...(importNotTold ? { resumeOnly: true } : {}),
        ...(turnImages.images ? { images: turnImages.images } : {}),
        role,
        ...(participant.kind === "claude-code" ? { claudeSessionName: claudeMemberSessionName(participant.handle, conversation.id) } : {}),
        appMcp: appMcp
          ? {
              ...appMcp,
              toolNames: appMcpToolNames,
              autoPreauthorizedToolNames: preauthorizedAppMcpToolNamesFor(appMcpToolNames),
              clientGenerationId: appMcpClientGenerationId,
              clientStatus: (clientGenerationId: string) => this.deps.appMcp?.clientStatus?.(clientGenerationId)
            }
          : undefined,
        agentEnv: agentEnvironment.env,
        settingsEnv: agentEnvironment.settingsEnv, claudeEnvDefaults: agentEnvironment.claudeEnvDefaults,
        agentEnvKey: agentEnvironment.version,
        agentEnvGeneration,
        agentMode,
        permissions: cliPermissions,
        nativeGoal, mayEndSilently: owedTo === "user" || nothingNewAllowed || isServerNotice(triggerMessage),
        ...(options.steerIntoRunningTurn ? { steerIntoRunningTurn: options.steerIntoRunningTurn } : {}),
        // Its prompt went to the CLI (Claude Code: onMessageWritten): a cut asked before is made now (RunCancel).
        // Codex, agy over ACP and Grok get the next message only now (TurnQueue's write gate); a steer accepted or a
        // prompt written starts their reply (Claude reports its own, after its queue). ACP says later it took it.
        onPromptSent: (later) => {
          this.chat.activeRuns.promptSent(runId, later);
          if (participant.kind !== "claude-code") { onReplyStarted(); options.writeGate?.markWritten(); }
        },
        onPromptTaken: () => { this.chat.activeRuns.promptTaken(runId); cliTook(); },
        onOutput: progressSink.emit,
        onSessionId: persistSessionId,
        onCodexServerRequest: (request) => this.chat.codexApprovals.requestCodexApprovalFromCli(
          conversation,
          participant,
          session,
          runId,
          triggerMessage.id,
          request
        ),
        warm: {
          conversationId: conversation.id,
          participantId: participant.id,
          contextKey: warmAgentContextKey(conversation, participant, session, runPath, workspacePath, permissions, appMcpToolInventoryKey),
          idleTimeoutMs: CHAT_WARM_AGENT_IDLE_TIMEOUT_MS,
          origin: { runId, messageId: pendingMessage.id, threadId: pendingMessage.metadata?.threadId, chatThreadRootId: pendingMessage.metadata?.chatThreadRootId },
          byUser: triggerMessage.role === "user",
          onSelfResumedTurn: (turn) => this.chat.selfResumedTurns.handleSelfResumedTurn(conversation.id, participant.id, turn),
          onBackgroundTasksChanged: (tasks, environmentPending, lost) => this.chat.backgroundTasks.handleBackgroundTasksChanged(conversation.id, participant.id, tasks, environmentPending, lost),
          onToolSurfaceChanged: (surface, sessionId) => saveLateToolSurface(this.chat, this.deps, { conversationId: conversation.id, participantId: participant.id, sessionId }, surface),
          // Always: a message that waited in the live CLI stops waiting only here
          // (waitingRunIds, its queue marks), whatever else its start does. A goal whose place came starts at once.
          onReplyStarted: nativeGoal && !startsLater ? undefined : onReplyStarted,
          onMessageWritten: () => { this.chat.activeRuns.promptSent(runId, true); cliTook(); options.writeGate?.markWritten(); options.onCliMessageWritten?.(); this.chat.queueEdits.written(runId); },
          onWithdrawable: (withdraw, sendNow) => this.chat.queueEdits.withdrawable(runId, withdraw, sendNow),
          onPromptSuggestion: (text) => this.chat.promptSuggestions.receiveMemberPromptSuggestion({
            conversationId: conversation.id,
            participantId: participant.id,
            runId,
            text
          }),
          permissionMode: claudeModeNow,
          // A mode the CLI moved to itself (a plan she approved, Grok's too):
          // the member's mode follows it.
          onCliPermissionMode: claudeModeForTurn
            ? (mode) => this.chat.claudeModes.followClaudeCliMode(conversation.id, participant.id, mode)
            : participant.kind === "grok-cli" ? () => this.chat.claudeModes.followGrokPlanExit(conversation.id, participant.id) : undefined
        }
      });
      // Its CLI has returned until a retry runs it again (cliReturnedRunIds),
      // whose prompt has to reach it again (promptSentRunIds).
      const runCli = async (clean = false): Promise<ParticipantRunResult> => {
        this.chat.activeRuns.cliRunsAgain(runId);
        try { return await runCliOnce(clean); } finally { this.chat.activeRuns.cliReturnedRunIds.add(runId); }
      };
      // In its place among her messages to the member while she edits one of them (QueueEdits), made again with what she saved.
      let result = await this.chat.queueEdits.runInOrder(conversation.id, participant.id, runId, triggerMessage.id, signal, async (kept) => {
        if (kept) { ({ nativeGoal, promptTriggerMessage, promptConversation } = readTrigger()); preparedPromptContext = await prepareContext(); void turnImages.cleanup(); turnImages = await filesForCli(); [primary, promptFallbackPrompt, resumeFallbackPrompt] = [buildPrimary(), buildFallback(), buildResumeFallback()]; prompt = primary.prompt; if (role) role.promptFallbackPrompt = promptFallbackPrompt; }
        return runCli();
      });
      if (!this.chat.host.machineRuntime) {
        this.chat.promptSuggestions.suggestions.replyEnded(conversation.id, participant.id, runId);
      }
      // A start that failed because the project folder is gone says so,
      // instead of the process error that reads as a missing CLI. Only the
      // project folder can go away under the member: the chat's own workspace
      // is created for every run.
      let missingRunFolderSaid = false;
      if (!result.ok && !signal?.aborted && runPath !== workspacePath && startFailedOnMissingPath(result)) {
        const missing = await this.chat.host.missingRunFolder(conversation, runPath);
        if (missing) {
          missingRunFolderSaid = true;
          result = { ...result, content: missingRunFolderText(participant.handle, missing), error: missing.reason };
          // The computer that made the copy forgets it when it reads this,
          // so the next message copies the project again.
          if (missing.copyOf && this.chat.host.hostMachineId) {
            pendingMessage.metadata = { ...pendingMessage.metadata, missingProjectCopy: { machineId: this.chat.host.hostMachineId, sourcePath: missing.copyOf } };
          }
        }
      }
      // The CLI could not make the copy: her message still gets its reply in
      // this turn. When the CLI says the source session is gone, or Fork from
      // here's copy cannot end at the message, the member starts clean at
      // once; any other failure of the copy is tried once more first. Never
      // a failure that is not the copy's (a project folder gone, a Stop, a
      // turn that failed after the copy was made).
      let forkStartedCleanThisTurn = false;
      const forkCutRefused = forkSource?.cut?.exact && forkCopyFailed(result, signal) ? result.forkCutMissed : undefined;
      if (forkSource && !missingRunFolderSaid && forkCopyFailed(result, signal)) {
        const sourceGone = isForkSourceMissingError(result.error) || Boolean(forkCutRefused);
        void this.deps.debugLogs.write("chat.session.fork-failed", {
          conversationId: conversation.id,
          participantId: participant.id,
          sourceParticipantId: forkSource.participantId,
          sourceGone,
          error: result.error
        });
        // The id this turn's CLI was given (or reported) is no session; one
        // another turn of the member made meanwhile stays.
        const forgetOwnId = (): void => {
          if (session.sessionId === reportedHere) session.sessionId = "";
        };
        // Two messages sent at once share the member's first turn: the other
        // one may have made its session (the copy, or a clean one) meanwhile.
        const madeMeanwhile = (): boolean => Boolean(session.sessionId?.trim()) && !session.forkFrom && session.sessionId !== forkSource.sessionId;
        forgetOwnId();
        if (!sourceGone && !madeMeanwhile()) {
          progressSink.beginAttempt();
          result = await runCli();
          if (forkCopyFailed(result, signal)) forgetOwnId();
        }
        if (forkCopyFailed(result, signal) && madeMeanwhile()) {
          // This message goes into the session the other one made.
          progressSink.beginAttempt();
          result = await runCli();
        } else if (forkCopyFailed(result, signal)) {
          // The retry may be the one that says the source is gone.
          const gone = sourceGone || isForkSourceMissingError(result.error);
          const copyFailure = result;
          const forkedFromParticipantId = session.forkedFromParticipantId;
          delete session.forkFrom;
          delete session.forkedFromParticipantId;
          forkStartedCleanThisTurn = true;
          void this.deps.debugLogs.write("chat.session.fork-starts-clean", {
            conversationId: conversation.id,
            participantId: participant.id,
            sourceParticipantId: forkSource.participantId,
            sourceGone: gone
          });
          // Said before the clean turn runs (it may last hours, and the app
          // may stop during it) when the CLI said the copy cannot be made.
          if (gone) this.chat.forks.postForkNotice(conversation, participant, "started-clean", forkStartedCleanNotice(conversation, participant, forkSource, "turn", forkCutRefused));
          const reportedBeforeClean = reportedHere;
          progressSink.beginAttempt();
          result = await runCli(true);
          // No session started: the CLI exited before it took the message,
          // or nothing reported a session at all (a thread that could not
          // be started, a process that could not be had).
          if (!result.ok && !signal?.aborted && (result.sessionNotStarted === true || reportedHere === reportedBeforeClean)) {
            // The id the clean session was given is no session, and its next
            // turn must not resume it.
            forgetOwnId();
            if (!gone) {
              // Nor was the copy what failed: the member stays a fork, its
              // next turn makes the copy, and the reply says what went wrong.
              session.forkFrom = forkSource;
              if (forkedFromParticipantId) session.forkedFromParticipantId = forkedFromParticipantId;
              forkStartedCleanThisTurn = false;
              result = copyFailure;
            }
          }
        }
      }
      // The CLI could not copy the source session and started the member
      // clean from the saved chat context instead (Claude Code's resume-miss
      // fallback, or the clean start above): it is a member of its own from
      // now on, and the chat says so, once. A fork's notices are lines in
      // the chat as well as warnings here: a warning stays on the device that
      // raised it, and a fork may run on a cloud machine, or have been asked
      // from the phone (postForkNotice).
      const forkStartedClean = forkSource && forkStartedCleanThisTurn
        ? forkStartedCleanNotice(conversation, participant, forkSource, "turn", forkCutRefused)
        : forkSource && result.sessionRestarted
          ? forkStartedCleanNotice(conversation, participant, forkSource, "now")
          : undefined;
      this.chat.pendingReplies.applyCliRunMetadata(session, result, participant, options.warnings, Boolean(forkStartedClean));
      // Its copy was made whole although it was to end where the User
      // tapped Fork: a line in the chat says why, once.
      const forkCutNote = forkSource && !forkStartedClean ? this.chat.forks.forkCutMissedNote(participant, forkSource, session, result) : undefined;
      if (forkCutNote) {
        this.chat.forks.postForkNotice(conversation, participant, "cut-missed", forkCutNote);
      }
      if (forkStartedClean) {
        delete session.forkFrom;
        delete session.forkedFromParticipantId;
        // In the chat, whoever asked for the turn (a member's request keeps
        // no run warnings of its own).
        this.chat.forks.postForkNotice(conversation, participant, "started-clean", forkStartedClean);
        void this.deps.debugLogs.write("chat.session.fork-started-clean", {
          conversationId: conversation.id,
          participantId: participant.id,
          sourceParticipantId: forkSource!.participantId,
          ok: result.ok
        });
        if (forkStartedCleanThisTurn && !result.ok) {
          // Its clean start failed too, or was stopped: its next turn starts
          // as a new session's first, with the chat context from where the
          // source's started (a clean session has seen none of it).
          forgetPromptContextPointers(conversation, participant.id);
          // The member that gave the task reads it in this failed reply (a
          // main session made by Fork to new chat was asked by the User,
          // whose notice it is: its reply does not say it twice).
          if (!signal?.aborted && !otherChatForkOrigin(conversation, participant, forkSource!.participantId)) {
            result = { ...result, content: [result.content.trim(), forkStartedClean].filter(Boolean).join("\n\n") };
          }
        }
      }
      const sentNow = Boolean(signal?.aborted) && this.chat.activeRuns.sentNowRunIds.has(runId);
      // A run Send now cut short used its once-only grants as one that finished.
      if (!signal?.aborted || sentNow) {
        consumeOneTimePermissionApprovals(conversation, participant, appliedOneTimePermissionApprovalIds);
      }
      const now = new Date().toISOString();
      session.updatedAt = new Date(Math.max(Date.parse(now), Date.parse(session.updatedAt ?? "") + 1 || 0)).toISOString(); // newer than a save mid-turn
      updateParticipantContextUsage(conversation, participant.id, result.contextUsage);
      updateParticipantToolSurface(conversation, participant.id, result.toolSurface);
      const writtenBeforeEnd = pendingMessage.content;
      result = resultWithoutNothingNew(participant, result, owedTo);
      pendingMessage.content = result.content;
      if (sentNow) {
        // A card its cut-short step was waiting on is not answered any more,
        // on the chat as saved now (the card was saved on another copy).
        await this.chat.approvalDecisions.retireApprovalsCutBySendNow(conversation, participant, runId);
        // Cut for the message waiting behind it: what it had written stays,
        // never the CLI's cancellation notice.
        if (!(result.ok && result.content.trim())) {
          pendingMessage.content = writtenBeforeEnd.trim() ? writtenBeforeEnd : progressSink.processingTranscript(now)?.content ?? "";
        }
        markParticipantMessageSentNow(pendingMessage);
      } else if (droppedWaitingByMemberStop() && !(result.ok && result.content.trim().length > 0)) { /* discardStoppedTargetRun removes it cleanly */ } else if (signal?.aborted) {
        // A Stop that lands as the reply finishes keeps the reply the member
        // already delivered, as the CLI does.
        markParticipantMessageStoppedByUser(pendingMessage, participant, {
          preserveContent: result.ok && result.content.trim().length > 0,
          archived: signal.reason === ARCHIVE_STOP
        });
      } else if (!result.ok && this.chat.appQuit.endsByQuit(runId) && closedByQuit(result.error)) {
        // Its process closed because the User quits: what the quit says of
        // the turns it ends (endTurnsForQuit), not a failure of the member,
        // keeping what it had written (in the bubble, else as it streamed).
        markStoppedByQuit(pendingMessage, false, writtenBeforeEnd.trim() ? writtenBeforeEnd : progressSink.processingTranscript(now)?.content);
      } else {
        pendingMessage.status = result.ok ? "done" : "error";
      }
      // A reply its CLI never started (it failed or stopped while queued)
      // is not left queued.
      if (!(droppedWaitingByMemberStop() && pendingMessage.status === "pending")) endQueuedReply(pendingMessage, queuedReplyEnd());
      const endedByQuit = !signal?.aborted && !result.ok && this.chat.appQuit.endsByQuit(runId) && closedByQuit(result.error);
      const notReady = !signal?.aborted && !result.ok && !endedByQuit && firstTurnHere ? await this.chat.agentEnvironment.firstTurnProviderProblem(participant) : undefined;
      if (notReady) {
        pendingMessage.content = pendingMessage.content.trim() ? `${notReady}\n\n${pendingMessage.content}` : notReady;
        options.warnings.push(notReady);
      }
      if (!signal?.aborted && !result.ok) {
        await this.chat.approvalDecisions.closeApprovalsOfEndedTurn(
          conversation,
          runId,
          endedByQuit ? INTERRUPTED_REPLY_TEXT : result.error ?? `@${participant.handle} failed before pending approval was resolved.`,
          !endedByQuit
        );
      }
      if (!signal?.aborted && !result.ok && !endedByQuit && result.error) {
        options.warnings.push(`@${participant.handle}: ${result.error}`);
      }
      if ((result.ok && result.turnContinues && !signal?.aborted) || sentNow) {
        endReplyPart(pendingMessage, now);
      } else {
        pendingMessage.metadata = withWorkedTime(pendingMessage.metadata, pendingMessage.createdAt, now);
      }
      const saved = owedTo === "user" && !pendingMessage.content.trim()
        ? (await this.chat.store.readStoredChatStateForRefresh(conversation.id).catch(() => undefined))?.stored : undefined;
      noteNothingNew(participant, pendingMessage, owedTo, saved?.messages.find((message) => message.id === pendingMessage.id));
      recordReplySessionCut(pendingMessage, result);
      await settleReplyFileChanges(progressSink, pendingMessage, runPath, { continues: options.continuesRunIds, machine: this.chat.host.fileChangesMachine() });
      pendingMessage.metadata = progressSink.withActivity(pendingMessage.metadata);
      let processingTranscript = progressSink.processingTranscript(now);
      if (processingTranscript && signal?.aborted && !sentNow) {
        processingTranscript = processingTranscriptWithTerminalMessage(
          processingTranscript,
          pendingMessage.content
        );
      }
      if (processingTranscript) pendingMessage.metadata = { ...pendingMessage.metadata, processingTranscript };
      // A reply Send now cut short read its prompt as one that finished did, and so did one with no words.
      const promptRead = (!signal?.aborted && result.ok) || sentNow;
      if (!signal?.aborted && result.ok && result.content.trim()) {
        this.chat.pendingReplies.logMissingSelectedSkillStatus(triggerMessage, participant, pendingMessage, runId);
        const pendingMentions: ChatPendingMention[] = [];
        const pendingChoice = pendingChoiceFromAgentReply(result.content);
        const requesterContinuationRequested = false;
        if (pendingMentions.length > 0 || pendingChoice) {
          pendingMessage.metadata = {
            ...pendingMessage.metadata,
            mentions: pendingMentions.length > 0 ? pendingMentions.map((mention) => mention.targetHandle) : undefined,
            pendingMentions: pendingMentions.length > 0 ? pendingMentions : undefined,
            pendingChoice,
            requesterContinuationRequested: requesterContinuationRequested || undefined
          };
        }
        session.lastSyncedMessageId = pendingMessage.id;
      }
      // Antigravity ended its turn on its own question: asked on a card.
      if (!signal?.aborted && result.ok) this.chat.questionMessages.afterTurn(conversation, participant.id, result, runId, triggerMessage.id);
      // What it said (where it is now, its access, its instructions) was told once its CLI read the prompt or began on
      // it (then kept in its conversation): a later turn says only a change of it; a compaction of its conversation
      // (by its CLI, in this turn or in a reply nobody waited on) makes the next turn say it again.
      const promptDelivered = cliHas() && !this.chat.activeRuns.waitingRunIds.has(runId);
      const told = promptRead || (replyStarted && promptDelivered);
      if (told) noteSaid();
      // So is the chat it was given, a turn that was stopped or failed on the way included: its session holds it.
      if (promptRead || (told && session.sessionId?.trim() && !(forkStartedClean && forkStartedCleanThisTurn))) commitPromptContextPointerAdvance(conversation, participant.id, preparedPromptContext.pointerAdvance);
      this.chat.turnPrompt.finishTurnCompactionState(conversation, participant, session, promptTriggerMessage, access, {
        ...said, told, promptDelivered, promptWritten: written(), signal, runId,
        replyContent: !signal?.aborted && result.ok ? result.content : undefined, completedCleanly: !signal?.aborted && result.ok
      });
      // Its instructions given again in a message its CLI never had: given again next turn.
      if (!told && includeRefreshedRoleInstructions) session.runtimeConfigVersion = undefined;
      upsertSession(conversation, session);
      lockParticipantRoleVersion(conversation, participant, session.roleConfigVersion);
      return [pendingMessage];
    } catch (error) {
      const delivered = cliHas() && !this.chat.activeRuns.waitingRunIds.has(runId);
      if (this.chat.turnPrompt.noteThrownTurnCompaction(conversation.id, participant, session, promptTriggerMessage, delivered, signal, runId, written())) upsertSession(conversation, session);
      if (signal?.aborted && error instanceof NativeProcessUnavailableError) {
        markParticipantMessageStopUnconfirmed(pendingMessage, participant, error.message);
      }
      throw error;
    } finally {
      if (carriedMoveNote) this.moveNotesInFlight.delete(carriedMoveNote);
      void turnImages.cleanup();
      unregisterRunProgressCallback();
      this.chat.memberSessions.turnEnded(conversation.id, participant.id, runId); // before the next message is let through
      options.writeGate?.markWritten();
      // A turn that ran in another mode by a once-only grant ("Allow once" of
      // file edits: Accept edits): the member's live process goes back to its
      // own mode, so what it does on its own afterwards (background tasks)
      // runs in that.
      if (claudeModeForTurn && claudeModeRead && claudeModeForTurn !== claudeModeRead) {
        void this.chat.claudeModes.restoreClaudeMemberMode(conversation.id, participant.id, claudeModeRead);
      }
      this.chat.promptContext.releaseInFlightPromptContext(runId);
      this.chat.claudeModes.claudeOnceEditGrants.delete(runId);
      for (const [approvalId, claimRunId] of this.chat.permissionRequests.oneTimeApprovalClaims) {
        if (claimRunId === runId) {
          this.chat.permissionRequests.oneTimeApprovalClaims.delete(approvalId);
        }
      }
      if (pendingMessage.status === "pending" && !droppedWaitingByMemberStop()) {
        const sentNow = Boolean(signal?.aborted) && this.chat.activeRuns.sentNowRunIds.has(runId);
        if (sentNow) {
          markParticipantMessageSentNow(pendingMessage);
        } else if (signal?.aborted) {
          markParticipantMessageStoppedByUser(pendingMessage, participant, { archived: signal.reason === ARCHIVE_STOP });
        } else {
          pendingMessage.status = "error";
        }
        if (!pendingMessage.content && sentNow) {
          // What it had streamed stays as its words.
          pendingMessage.content = progressSink.processingTranscript(new Date().toISOString())?.content ?? "";
        } else if (!pendingMessage.content) {
          pendingMessage.content = `@${participant.handle} run was interrupted before a response was produced.`;
        }
        // Stopped while its message waited in the member's live CLI (behind
        // earlier messages there): taken back unless cancelled by member Stop.
        endQueuedReply(pendingMessage, queuedReplyEnd());
      }
      // A turn that failed or was stopped: what it changed is on disk all the same.
      await settleReplyFileChanges(progressSink, pendingMessage, runPath, { continues: options.continuesRunIds, machine: this.chat.host.fileChangesMachine() })
        .catch(() => undefined);
      const selfCompaction = this.chat.selfCompactionResumes.selfCompactionMarkFor(conversation.id, participant.id, runId,
        Boolean(signal?.aborted) && !this.chat.activeRuns.sentNowRunIds.has(runId));
      if (selfCompaction) pendingMessage.metadata = { ...pendingMessage.metadata, selfCompaction };
      await this.chat.requestSettling.turnEnded(conversation, participant, triggerMessage, pendingMessage, runId, signal);
      // Skip the snapshot push for two cases:
      //   1. The run was cancelled — caller (`discardStoppedTargetRun`) will
      //      preserve a finalized stopped bubble (including captured output),
      //      or replace a never-started queued bubble with a system note.
      //   2. This run came from `runParticipantBatch` (identified by the
      //      pre-created `existingPendingMessage`) — that caller emits the final
      //      snapshot under `withChatMutation` via `appendCompletedTurn`.
      // The legacy path (mention approval continuation, choice continuation,
      // auto-resume) still needs an immediate snapshot of the finalized pending
      // message, but it must run under `withChatMutation` so concurrent background
      // dispatches' state isn't clobbered by a stale clone.
      if (signal?.aborted && !options.existingPendingMessage) {
        this.chat.executorLeases.releaseParticipantExecutorLease(conversation, executionLease);
        await this.chat.approvalDecisions.closeApprovalsOfEndedTurn(
          conversation,
          runId,
          `@${participant.handle} stopped before pending approval was resolved.`
        );
        await this.chat.pendingReplies.finalizePendingParticipantMessage(conversation, participant, pendingMessage);
      } else if (!signal?.aborted && !options.existingPendingMessage) {
        this.chat.executorLeases.releaseParticipantExecutorLease(conversation, executionLease);
        await this.chat.pendingReplies.finalizePendingParticipantMessage(conversation, participant, pendingMessage);
      } else {
        this.chat.executorLeases.releaseParticipantExecutorLease(conversation, executionLease);
      }
      progressSink.finish();
    }
  }
}
