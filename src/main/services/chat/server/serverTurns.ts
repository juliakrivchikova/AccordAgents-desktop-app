import { newOpId, serverSeqOf } from "../../chatServerOps";
import { ARCHIVE_STOP, isRequestWithdrawal, MEMBER_STOP, REQUEST_WITHDRAWN } from "../requests/requestAnswers";
import { hubTurnOfRun, hubTurnRunId, isHubTurnRunId, type HubOp, type HubTurn } from "../../../../shared/hubOps";
import { isRequestTo } from "../../../../shared/waitingMessages";
import { isMemberSessionExportTurnRequest } from "../../../../shared/memberSessionMove";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import type { AgentToolSurface } from "../../../../shared/agentToolSurface";
import type { AgentContextUsage, ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { isMemberRestartTurnRequest } from "../../../../shared/memberRestart";
import { markStopUnconfirmed, memberStoppedText } from "../../machineTurnOutcome";
import { advanceAutoWatchCursorForDirectTargets } from "../autoWatch/watchers";
import { bareCompactCommand, parseCompactCommand } from "../compaction/compactionText";
import { agentContextUsageByParticipant } from "../compaction/contextUsage";
import { type SelfCompactionEnd, selfCompactionResumeFrom } from "../compaction/selfCompactionMarks";
import { participantForMentionHandle } from "../choices/mentions";
import { assertParticipantProvidersEnabled, chatParticipants } from "../members/identity";
import { abortableWait } from "../runs/abortableWait";
import { INTERRUPTED_REPLY_TEXT } from "../runs/interruptions";
import { endAbortedServerTurn, turnShown } from "../runs/runOwnerRecords";
import { createChatMessage } from "../store/messages";
import { hasTakenBackLine } from "../turns/takenBackMessages";
import { TurnClaimRefusedError } from "./remoteTurnErrors";
import { deliveryTargetsOf } from "../turns/deliveryTargets";
import type { ServerTurnOpen } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";
import { takePaperOutcomes } from "./paperOutcomes";

/** How long the end of a turn run here waits for the save that writes its
 *  member's last bubble before it is sent anyway. */
const DEFERRED_SERVER_FINISH_MS = 10_000;

/** How long a turn asked of a member here waits for the ones asked before it
 *  to take their place in the member's queue. */
const EARLIER_TURNS_PLACED_MS = 5_000;

/** Members' turns the server asks for, and their ends told to it. */
export class ServerTurns {
  /** This machine knows which turns wait for it on the server (resumeServerTurns). */
  serverTurnsRead = false;
  /** Machine side: runs before a server turn asked of a member here starts
   *  (the machine's settings are made current first); false leaves the turn
   *  waiting on the server (an idle stop is under way). */
  private serverTurnPreparation?: (turn: HubTurn) => Promise<boolean>;
  // --- the User's server owns the chat (agreements Д1–Д13) -----------------

  /** Server turns this process runs or waits for itself (its own sends):
   *  the feed's executor leaves them alone. */
  readonly inProcessServerTurns = new Set<string>();
  /** A local run's server turn (and its chat), and back (Stop from another device). */
  private readonly serverRunOfLocal = new Map<string, { runId: string; conversationId: string; participantId: string }>();
  /** Ends of turns run here, held until the save that writes the member's
   *  last bubble of the run, so the server hears the end after the reply
   *  (whoever waits for the end reads the reply then). */
  readonly deferredServerFinishes = new Map<string, { conversationId: string; participantId: string; op: HubOp; timer: ReturnType<typeof setTimeout> }>();
  private readonly remoteRuns = new Set<string>();
  private readonly awaitingTerminalEcho = new Set<string>();
  private readonly localRunOfServer = new Map<string, string>();
  /** How each local run's turn was opened on the server (memoized per run). */
  readonly serverTurnOpens = new Map<string, Promise<ServerTurnOpen>>();
  /** Waiting for a turn's state to change (a member running elsewhere). */
  private readonly serverTurnWaiters = new Map<string, Array<(turn: HubTurn) => void>>();
  /** The newest state heard of each recent turn, so a wait that starts late
   *  does not miss what already happened. */
  readonly serverTurnStates = new Map<string, HubTurn>();
  /** Turns the feed asked this device to run, while they are being started. */
  private readonly pendingServerTurns = new Map<string, AbortController>();
  /** By member: when every turn asked of it here so far has its place in its
   *  queue, needs none, or was waited for EARLIER_TURNS_PLACED_MS. */
  private readonly turnsPlaced = new Map<string, Promise<void>>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "appQuit" | "compaction" | "crossChat" | "host" | "memberMoves" | "memberRestart" | "members" | "participantBatch" | "queueEdits"
      | "runCancel" | "selfCompaction" | "selfCompactionResumes" | "serverChat" | "serverLink" | "store" | "titles" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress" | "settings" | "storage">
  ) {}

  /** Turns the server asked of members here that this device took and that
   *  are not over: from before they become a run (reading the chat,
   *  preparing the machine) to their end. */
  serverTurnsStarting(): number {
    return this.pendingServerTurns.size;
  }

  /** Machine side: what must happen before a turn the server asked of a
   *  member here starts (see serverTurnPreparation). */
  setServerTurnPreparation(prepare: ((turn: HubTurn) => Promise<boolean>) | undefined): void {
    this.serverTurnPreparation = prepare;
  }

  /** The server turn a run of this chat belongs to: as the server last said,
   *  as a message's turn marks keep it, or as the member's bubble names it. */
  knownServerTurn(conversation: Conversation, runId: string, row: ChatMessage | undefined): Pick<HubTurn, "runId" | "messageId" | "participantId"> | undefined {
    const known = this.serverTurnStates.get(runId);
    if (known && known.conversationId === conversation.id) return known;
    for (const message of conversation.messages) {
      for (const [participantId, mark] of Object.entries(message.metadata?.serverTurns ?? {})) {
        if (mark?.runId === runId) return { runId, messageId: message.id, participantId };
      }
    }
    const trigger = row?.metadata?.sourceMessageId ?? row?.metadata?.parentMessageId;
    if (row?.participantId && trigger && isHubTurnRunId(runId)) return { runId, messageId: trigger, participantId: row.participantId };
    return undefined;
  }

  /** How a run's turn was stopped where its member runs, or before that
   *  device took it: with its member, or its message alone (its ×). */
  stoppedElsewhere(localRunId: string): "member" | "message" | undefined {
    const turn = this.serverTurnStates.get(hubTurnOfRun(localRunId));
    return turn?.outcome === "stopped" ? (turn.memberStop ? "member" : "message") : undefined;
  }

  /** The server's turn of a run of this device, once it is asked for there. */
  serverRunIdOfLocalRun(localRunId: string): string | undefined {
    return this.serverRunOfLocal.get(localRunId)?.runId;
  }

  /** A turn changed on the server: start it here when it is this device's
   *  to run, stop it when it was asked to stop, and tell whoever waits. */
  noteServerTurn(turn: HubTurn): void {
    try { this.applyServerTurn(turn); }
    finally {
      if (turn.state === "finished" || turn.state === "stopped") {
        this.inProcessServerTurns.delete(turn.runId);
        this.awaitingTerminalEcho.delete(turn.runId);
        const local = this.localRunOfServer.get(turn.runId);
        if (local && this.remoteRuns.delete(local)) this.forgetServerMapping(local);
      }
    }
  }

  /** This device's run of a server's turn. A request that waits here for its
   *  member's turn has no turn on the server yet (it is opened as its place
   *  comes): other devices name it by the run its item says (waitsAsRunId). */
  private localRun(serverRunId: string): string {
    const waiting = serverRunId.slice("turn-".length);
    return this.localRunOfServer.get(serverRunId) ?? (this.chat.activeRuns.messageWaits(waiting) ? waiting : serverRunId);
  }

  private rememberServerTurn(turn: HubTurn): void {
    this.serverTurnStates.delete(turn.runId);
    this.serverTurnStates.set(turn.runId, turn);
    while (this.serverTurnStates.size > 2_000) {
      const oldest = this.serverTurnStates.keys().next().value;
      if (oldest === undefined) break;
      this.serverTurnStates.delete(oldest);
    }
  }

  private applyServerTurn(turn: HubTurn): void {
    this.rememberServerTurn(turn);
    const waiters = this.serverTurnWaiters.get(turn.runId);
    if (waiters) for (const resolve of [...waiters]) resolve(turn);
    if (turn.state === "finished" || turn.state === "stopped") {
      for (const listener of [...this.chat.store.chatSavedListeners.get(turn.conversationId) ?? []]) listener(undefined);
    }
    const me = this.chat.serverLink.current?.deviceId();
    // Stopped here before this device knew it was taken: stopped as it stands.
    if (this.chat.selfCompaction.remoteSelfCompactionsStopped.has(turn.runId) && (turn.state === "requested" || turn.state === "claimed") && !turn.stopRequestedAt) {
      void this.chat.serverLink.current?.enqueue([{ opId: newOpId(), kind: "turn.stop", conversationId: turn.conversationId, runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId }]).catch(() => undefined);
    }
    this.chat.selfCompaction.observeServerCompaction(turn);
    if (turn.state === "finished" || turn.state === "stopped") this.chat.selfCompaction.remoteSelfCompactionsStopped.delete(turn.runId);
    if (turn.state === "requested") {
      void this.startServerTurn(turn).catch((error) => {
        void this.deps.debugLogs.write("chat.server-turn.start-error", { runId: turn.runId, message: error instanceof Error ? error.message : String(error) });
      });
      return;
    }
    if (turn.state === "claimed" && turn.sendNowRequestedAt && !turn.stopRequestedAt && turn.executorDeviceId === me) {
      const waiting = turn.sendNowWaitingRunId;
      void this.chat.runCancel.sendNow(this.localRun(turn.runId), waiting ? this.localRun(waiting) : undefined);
      return;
    }
    // Send now, asked on another device, of a request that waits here for a member elsewhere (RunCancel.askedOfItsDevice).
    if (turn.state === "claimed" && turn.sendNowRequestedAt && turn.sendNowWaitingRunId && !turn.stopRequestedAt) {
      const waiting = this.localRun(turn.sendNowWaitingRunId);
      if (this.chat.turnQueue.waitsForPlace(waiting)) void this.chat.runCancel.sendNow(turn.runId, waiting);
      return;
    }
    if (turn.state === "claimed" && turn.editRequest && !turn.stopRequestedAt && turn.executorDeviceId === me) {
      void this.chat.queueEdits.editFromServer(turn).catch(() => undefined);
      return;
    }
    if (turn.state === "claimed" && turn.withdrawRequestedAt && !turn.stopRequestedAt && turn.executorDeviceId === me) {
      this.withdrawTakenTurn(turn);
      return;
    }
    if (turn.state === "claimed" && turn.stopRequestedAt && turn.executorDeviceId === me) {
      // Asked by the device that archived the chat: its reply says so.
      const archived = this.chat.store.lastSavedSnapshots.get(turn.conversationId)?.snapshot.metadata.archived === true;
      this.chat.runCancel.cancelRun(
        this.localRunOfServer.get(turn.runId) ?? turn.runId,
        archived ? ARCHIVE_STOP : turn.memberStop ? MEMBER_STOP : undefined
      );
      return;
    }
    // Withdrawn by its requester before anyone took it: a start waiting here
    // never begins, and nobody was stopped (nothing is said in the chat; the
    // request says it was withdrawn).
    if (turn.state === "stopped" && !turn.executorDeviceId && turn.outcome === "withdrawn") {
      this.pendingServerTurns.get(turn.runId)?.abort(REQUEST_WITHDRAWN);
      return;
    }
    if (turn.state === "stopped" && !turn.executorDeviceId) {
      // A request taken back on another device while it waits here (localRun).
      const waiting = this.localRun(turn.runId);
      if (waiting !== turn.runId && this.chat.activeRuns.messageWaits(waiting)) {
        this.chat.runCancel.cancelRun(waiting, turn.memberStop ? MEMBER_STOP : undefined);
        return;
      }
      this.chat.selfCompactionResumes.noteMemberStopped(turn.conversationId, turn.participantId, Date.parse(turn.finishedAt ?? ""));
      // Stopped before anyone took it: a start waiting here never begins, and
      // the member's own device says so in the chat, once.
      this.pendingServerTurns.get(turn.runId)?.abort(turn.memberStop ? MEMBER_STOP : undefined);
      void this.noteServerTurnStoppedBeforeStart(turn).catch(() => undefined);
    }
  }

  /**
   * A request's requester withdrew it while this device had taken its turn
   * (turn.withdraw): withdrawn only while it still waits for the member's
   * turn here, as on the device that asked for a member there
   * (RequestChanges): its run ends withdrawn (no "stopped" line, its waiting
   * bubble goes) and its turn ends so on the server. A turn that runs goes
   * on: the requester gets its reply as usual.
   */
  private withdrawTakenTurn(turn: HubTurn): void {
    const runId = this.localRunOfServer.get(turn.runId) ?? turn.runId;
    const runs = this.chat.turnQueue.runningTurnRunIds(turn.conversationId, turn.participantId).includes(runId) || this.chat.turnQueue.isJoinedRun(runId);
    const controllers = [...this.chat.activeRuns.chatRunControllers.get(runId) ?? []];
    const pending = this.pendingServerTurns.get(turn.runId);
    void this.deps.debugLogs.write("chat.server-turn.withdraw", {
      conversationId: turn.conversationId, runId: turn.runId, participantId: turn.participantId, withdrawn: !runs && (controllers.length > 0 || Boolean(pending))
    });
    if (runs) return;
    for (const controller of controllers) controller.abort(REQUEST_WITHDRAWN);
    if (controllers.length === 0) pending?.abort(REQUEST_WITHDRAWN);
  }

  private async noteServerTurnStoppedBeforeStart(turn: HubTurn): Promise<void> {
    // A compaction that never started is said by the device that asked for
    // it (compactParticipantOnMachine), with a compaction's own words.
    // A restart asked of a machine says nothing in the chat unless it ran.
    if (this.inProcessServerTurns.has(turn.runId) || turn.request?.kind === "compaction" || isMemberRestartTurnRequest(turn.request) || isMemberSessionExportTurnRequest(turn.request)) return;
    const conversation = await this.deps.storage.getConversation(turn.conversationId);
    if (!conversation || conversation.kind !== "chat") return;
    const participant = chatParticipants(conversation).find((item) => item.id === turn.participantId);
    const message = conversation.messages.find((item) => item.id === turn.messageId);
    if (!participant || !message || !this.chat.host.runsHere(participant)) return;
    // Never asked of this device: a request taken back while it waited on the device that asked, which says so itself.
    if (!turn.request && isRequestTo(message, participant.id)) return;
    if (turnShown(conversation, message, participant, turn.runId)) return;
    await this.noteTurnStoppedBeforeStart(conversation, message, participant);
  }

  /** Runs, here, a turn the server asked of one of this device's members
   *  (a User's message from any device, a request from a member elsewhere). */
  async startServerTurn(turn: HubTurn): Promise<void> {
    // Quitting: the turn waits on the server for this device's next start.
    if (!this.chat.serverLink.current || turn.state !== "requested" || this.chat.appQuit.quitting) return;
    const runId = turn.runId;
    if (this.inProcessServerTurns.has(runId) || this.pendingServerTurns.has(runId) || this.chat.activeRuns.conversationIdForRun(runId)) return;
    // Taken here before anything awaits: the feed and a resume after a
    // restart can both offer the same turn, and it runs once.
    const controller = new AbortController();
    this.pendingServerTurns.set(runId, controller);
    const release = (): void => { if (this.pendingServerTurns.get(runId) === controller) this.pendingServerTurns.delete(runId); };
    // The member it asks for cannot be removed from here until this turn
    // ends; a removal that passed its check just before is caught where the
    // turn starts (startServerTurnNow).
    const releaseMemberClaim = this.chat.members.claimMemberWork(turn.conversationId, [turn.participantId]);
    let started = false;
    // The server's order is the order they were sent: a later one never takes its place first.
    const member = `${turn.conversationId}:${turn.participantId}`;
    const earlier = this.turnsPlaced.get(member) ?? Promise.resolve();
    let placed!: () => void;
    const own = new Promise<void>((resolve) => { placed = resolve; });
    const last = earlier.then(() => Promise.race([own, new Promise<void>((resolve) => { setTimeout(resolve, EARLIER_TURNS_PLACED_MS).unref?.(); })]));
    this.turnsPlaced.set(member, last);
    void last.then(() => { if (this.turnsPlaced.get(member) === last) this.turnsPlaced.delete(member); });
    try {
      started = await this.startServerTurnNow(turn, controller, { earlier, placed });
    } finally {
      placed();
      releaseMemberClaim();
      if (!started) release();
    }
  }

  /** Whether a run the server asked for is an operation on the member (a
   *  compaction, a restart, a move): the message it stands on is not its to give. */
  isOperationRun(runId: string): boolean {
    const kind = this.serverTurnStates.get(runId)?.request?.kind;
    return kind !== undefined && kind !== "turn";
  }

  /** Until every turn asked of the member here so far has its place in its
   *  queue: what piled up while this device was off is there together. */
  turnsOfMemberPlaced(conversationId: string, participantId: string): Promise<void> | undefined {
    return this.turnsPlaced.get(`${conversationId}:${participantId}`);
  }

  /** startServerTurn once the turn is reserved here; false when it was not
   *  started (not this device's, or this device takes nothing now). */
  private async startServerTurnNow(turn: HubTurn, controller: AbortController, order: { earlier: Promise<void>; placed: () => void }): Promise<boolean> {
    const runId = turn.runId;
    let conversation = await this.deps.storage.getConversation(turn.conversationId);
    // A chat (or the message it answers) this device has not read yet (it is
    // reading the server's chats for the first time): read it now.
    if ((!conversation || !conversation.messages.some((item) => item.id === turn.messageId)) && this.chat.serverChat.serverChatReader &&
        !await this.deps.storage.conversationTombstones?.().isDeleted(turn.conversationId)) {
      await this.chat.serverChat.reloadChatFromServer(turn.conversationId);
      conversation = await this.deps.storage.getConversation(turn.conversationId);
    }
    if (!conversation || conversation.kind !== "chat" || conversation.metadata.archived === true) return false;
    const participant = chatParticipants(conversation).find((item) => item.id === turn.participantId);
    if (!participant || !this.chat.host.runsHere(participant)) return false;
    // Moving: on a machine that handed its session over, its turns wait on
    // the server for its new device (or for the hold to end); on the
    // computer, they wait for the move and go where it runs then.
    const moving = isMemberSessionExportTurnRequest(turn.request) ? undefined : this.chat.memberMoves.memberMoveGate(conversation.id, participant.id);
    if (moving && this.chat.host.machineRuntime) return false;
    if (moving) {
      await abortableWait(moving, controller.signal);
      return this.startServerTurnNow(turn, controller, order);
    }
    if (isMemberSessionExportTurnRequest(turn.request) && !this.chat.host.machineRuntime) return false;
    const message = conversation.messages.find((item) => item.id === turn.messageId);
    if (!message) return false;
    // A machine makes its settings current first, and takes nothing while it
    // stops (the turn waits on the server for its next start).
    const prepared = await (this.serverTurnPreparation?.(turn) ?? Promise.resolve(true)).catch((error) => {
      void this.deps.debugLogs.write("chat.server-turn.prepare-error", { conversationId: turn.conversationId, runId, message: error instanceof Error ? error.message : String(error) });
      return true;
    });
    if (!prepared || controller.signal.aborted) return false;
    const warnings: string[] = [];
    const chat = await this.chat.store.requireChat(turn.conversationId);
    // A Stop acts on what runs now; every other operation keeps the server's
    // order too: a compaction never overtakes the work asked before it.
    if (isMemberRestartTurnRequest(turn.request) && turn.request?.stop) order.placed();
    else await order.earlier;
    try {
      if (isMemberRestartTurnRequest(turn.request)) {
        // Before the provider check: closing a process needs no provider, and
        // a refusal there would leave the asking device waiting for a turn
        // nobody ends.
        await this.chat.memberRestart.runServerRestartTurn(turn, chat, participant, controller);
        return true;
      }
      if (isMemberSessionExportTurnRequest(turn.request)) {
        // Handing a session over needs no provider either.
        await this.chat.memberMoves.runServerSessionExportTurn(turn, chat, participant, controller);
        return true;
      }
      const settings = await this.deps.settings.getPublicSettings();
      assertParticipantProvidersEnabled([participant], settings.providers ?? []);
      if (participant.autoWatch === true) {
        await this.chat.store.withChatMutation(chat, async () => {
          advanceAutoWatchCursorForDirectTargets(chat, [participant], message);
          this.chat.store.queueSnapshot(chat);
        });
      }
      // `@handle /compact`, or `/compact` with no handle written to this
      // member (as sendMessage does it), never with pictures, skills or files:
      // then it is a message.
      const command = message.role === "user" &&
        !message.metadata?.imageAttachments?.length && !message.metadata?.fileAttachments?.length && !message.metadata?.skillMentions?.length && !message.metadata?.repoFileMentions?.length;
      const bareCompact = command ? bareCompactCommand(message.content) : undefined;
      const compact = command
        ? parseCompactCommand(message.content) ?? (bareCompact ? { handle: participant.handle, instructions: bareCompact.instructions } : undefined)
        : undefined;
      const request = turn.request ?? {};
      // The handle as sendMessage reads it (an administrator alias such as @assistant included).
      if (request.kind === "compaction" || (compact && participantForMentionHandle(chatParticipants(chat), compact.handle)?.id === participant.id)) {
        // The main session's compaction of a member holds the member's turns
        // from before it is taken: the work it gives that member a moment
        // later runs after it (app_chat_compact_participant).
        // A member's own compaction asked here holds its place from when it
        // asked: right after the reply that asked, before what waited
        // (startQueuedSelfCompaction).
        const heldOwn = request.kind === "compaction" ? this.chat.selfCompaction.takeHeldCompactionTurn(turn.runId) : undefined;
        const heldEarly = heldOwn
          ?? (request.kind === "compaction" && typeof request.requestedByParticipantId === "string"
            ? this.chat.turnQueue.reserveParticipantTurn(chat.id, participant.id, "exclusive", { operation: true }) : undefined);
        if (heldEarly) order.placed();
        // A member's own compaction not taken here this time only because
        // the server could not be reached keeps its place for when it is
        // offered again: the turn it goes on in waits behind it. Stopped
        // meanwhile, refused by the server, or another device's, it is not
        // offered here again: its place goes.
        const giveBack = (reofferable: boolean): void => {
          if (heldOwn && reofferable && !controller.signal.aborted) this.chat.selfCompaction.holdCompactionTurn(turn.runId, heldOwn);
          else heldEarly?.release();
        };
        // A member's own compaction: it goes on from it here.
        const resume = request.kind === "compaction" && request.triggeredBy === "agent" ? selfCompactionResumeFrom(request.resume) : undefined;
        // Taken on the server first, like any turn (Д5); a Stop from any
        // device reaches it by its run id.
        let claimed: Awaited<ReturnType<ServerTurns["claimServerTurnHere"]>>;
        try {
          claimed = await this.claimServerTurnHere(turn, controller.signal);
        } catch (error) {
          const refused = error instanceof TurnClaimRefusedError;
          giveBack(!refused);
          // It cannot run here: the member goes on, told its compaction failed.
          if (refused && resume) {
            void this.chat.selfCompactionResumes.continueAfterSelfCompaction(chat.id, participant.id, resume, { kind: "failed", reason: error.message },
              typeof request.instructions === "string" ? request.instructions : undefined);
          }
          throw error;
        }
        if (claimed !== "claimed") {
          giveBack(claimed === "unlinked");
          return true;
        }
        const run = this.chat.participantBatch.registerBackgroundRunController(runId, controller.signal);
        let outcome: "done" | "error" | "stopped" = "error";
        let usage: AgentContextUsage | undefined;
        let end: SelfCompactionEnd = { kind: "failed" };
        const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
        try {
          const compacted = await this.chat.compaction.compactParticipant({
            conversationId: chat.id, participantId: participant.id, handle: participant.handle,
            instructions: typeof request.instructions === "string" ? request.instructions : compact?.instructions,
            triggeredBy: request.triggeredBy === "agent" ? "agent" : "user", runId,
            // The chat's main session asked for it (app_chat_compact_participant).
            ...(request.kind === "compaction" && typeof request.requestedByParticipantId === "string"
              ? { requestedByParticipantId: request.requestedByParticipantId } : {}),
            // Asked as a compaction: in the thread it was asked from (none for
            // a member's own); typed as a message: under that message.
            ...(request.kind === "compaction"
              ? { threadId: text(request.threadId), parentMessageId: text(request.parentMessageId), chatThreadRootId: text(request.chatThreadRootId) }
              : { threadId: message.metadata?.threadId ?? message.id, parentMessageId: message.id, chatThreadRootId: message.metadata?.chatThreadRootId })
          }, run.signal, this.deps.onReviewProgress, (ended) => { end = ended; }, undefined, heldEarly);
          usage = agentContextUsageByParticipant(compacted.conversation)[participant.id];
          outcome = run.signal.aborted ? "stopped" : "done";
        } catch (error) {
          outcome = run.signal.aborted ? "stopped" : "error";
          end = { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
          throw error;
        } finally {
          run.cleanup();
          this.finishServerTurn(runId, outcome, usage);
          if (resume && outcome !== "stopped") {
            void this.chat.selfCompactionResumes.continueAfterSelfCompaction(chat.id, participant.id, resume, end,
              typeof request.instructions === "string" ? request.instructions : undefined);
          } else if (resume) {
            void this.chat.selfCompactionResumes.endSelfCompaction(chat.id, participant.id, resume.runId, this.chat.appQuit.quitting ? "interrupted" : "stopped");
          }
        }
        return true;
      }
      const stillMember = await this.chat.store.withChatMutation(chat, async () => {
        // A removal saved before this turn was claimed here (startServerTurn)
        // is in the chat this mutation refreshed: its member does not run.
        if (!chatParticipants(chat).some((item) => item.id === participant.id)) return false;
        if (this.chat.titles.armServerChatTitle(chat, message)) this.chat.store.queueSnapshot(chat);
        return true;
      });
      if (!stillMember) return false;
      // Requests that waited for the member and go out with this one, as the
      // device that asked put them together (TurnQueue takeCombinableTurns);
      // one not here is not answered by this reply, and runs on its own there.
      // Only requests to this member (the server let only those through that
      // the asking device may ask; their state here is not this device's to
      // judge: a request made elsewhere is not running here).
      const combinedTriggers = Array.isArray(request.combined)
        ? request.combined.flatMap((id) => chat.messages.filter((item) => item.id === id && item.id !== message.id && item.metadata?.participantRequest?.items
          .some((candidate) => candidate.targetParticipantId === participant.id)))
        : [];
      // A request to this member is answered in the request's thread, as on
      // the device that asked (ParticipantRequests): its requester's resume
      // reads that thread.
      const trigger = message.metadata?.participantRequest?.items.some((item) => item.targetParticipantId === participant.id)
        ? { ...message, metadata: { ...message.metadata, chatThreadRootId: participantRequestVisibleRootId(chat.messages, message) } }
        : message;
      await this.chat.participantBatch.runParticipantBatch(chat, [participant], trigger, runId, controller.signal, this.deps.onReviewProgress, warnings, {
        targetRunIds: new Map([[participant.id, runId]]),
        onTurnPlaced: order.placed,
        ...(turn.pendingMessageId ? { pendingMessageIds: new Map([[participant.id, turn.pendingMessageId]]) } : {}),
        ...(combinedTriggers.length > 0 ? { combinedTriggers } : {})
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        const reason = error instanceof Error ? error.message : String(error);
        void this.deps.debugLogs.write("chat.server-turn.error", { conversationId: chat.id, runId, message: reason });
        warnings.push(`@${participant.handle} could not start: ${reason}`);
      }
    } finally {
      if (this.pendingServerTurns.get(runId) === controller) this.pendingServerTurns.delete(runId);
      if (warnings.length > 0) await this.chat.store.appendConversationWarnings(chat, warnings).catch(() => undefined);
    }
    return true;
  }

  /** After a start or a reconnect: every turn this device took and that
   *  nothing runs any more is closed (it stopped or restarted in the middle
   *  of it), and every turn asked of its members that nobody took yet starts
   *  (the computer or machine was off). */
  async resumeServerTurns(): Promise<void> {
    const link = this.chat.serverLink.current;
    if (!link) return;
    this.chat.serverChat.repairRepliesLeftRunningOnce(link);
    const before = [...this.awaitingTerminalEcho];
    const remoteBefore = [...this.remoteRuns];
    const { requested, claimed } = await link.waitingTurns();
    const waiting = new Set([...requested, ...claimed].map(turn => turn.runId));
    for (const id of before) if (!waiting.has(id) && this.awaitingTerminalEcho.delete(id)) this.inProcessServerTurns.delete(id);
    for (const id of remoteBefore) {
      const server = this.serverRunOfLocal.get(id);
      if (server && !waiting.has(server.runId) && !this.serverTurnOpens.has(id) && !this.serverTurnWaiters.has(server.runId)) {
        this.remoteRuns.delete(id);
        this.forgetServerMapping(id);
      }
    }
    // What waits is known before the chats are looked through for replies a
    // restart left waiting (recoverSelfCompactions).
    for (const turn of [...claimed, ...requested]) if (!this.serverTurnStates.has(turn.runId)) this.rememberServerTurn(turn);
    this.serverTurnsRead = true;
    for (const turn of claimed) {
      await this.closeOrphanedServerTurn(turn).catch((error) => {
        void this.deps.debugLogs.write("chat.server-turn.orphan-error", { runId: turn.runId, message: error instanceof Error ? error.message : String(error) });
      });
    }
    // All of them, in the server's order: none waits for another member's
    // turn to end, and one member's posts go out together (turnsOfMemberPlaced).
    await Promise.all(requested.map((turn) => this.startServerTurn(turn).catch(() => undefined)));
    void this.chat.crossChat.resumeQueued().catch((error) => {
      void this.deps.debugLogs.write("chat.new-chat.resume-error", { message: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Takes a turn the server asked of a member here, for a run that has no
   *  turn of its own to open it (a compaction). */
  async claimServerTurnHere(turn: HubTurn, signal: AbortSignal): Promise<"claimed" | "stopped" | "skip" | "unlinked"> {
    const link = this.chat.serverLink.current;
    if (!link) return "unlinked";
    this.inProcessServerTurns.add(turn.runId);
    this.serverRunOfLocal.set(turn.runId, { runId: turn.runId, conversationId: turn.conversationId, participantId: turn.participantId });
    this.localRunOfServer.set(turn.runId, turn.runId);
    const forget = () => this.forgetServerMapping(turn.runId);
    try {
      const opId = newOpId();
      await link.enqueue([{ opId, kind: "turn.claim", conversationId: turn.conversationId, runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId }]);
      const answer = await link.opAnswered(opId, signal);
      if (answer.status === "rejected") throw new TurnClaimRefusedError(`The server did not give this turn: ${answer.reason}`);
      void this.deps.debugLogs.write("chat.server-turn.claim", { conversationId: turn.conversationId, runId: turn.runId, participantId: turn.participantId, claim: answer.claim });
      if (answer.claim === "claimed" || answer.claim === "already-yours") return "claimed";
      forget();
      return answer.claim === "stopped" ? "stopped" : "skip";
    } catch (error) {
      forget();
      // Not taken: offered again (a reconnect, the feed), it is claimed again.
      this.inProcessServerTurns.delete(turn.runId);
      throw error;
    }
  }

  /**
   * A turn this device took that nothing here runs any more: this device
   * stopped or restarted while it ran. Its bubble here is closed (never as
   * "stopped": a Stop asked meanwhile was not confirmed, the parity
   * exception's "restarted before confirming the stop") and the turn is
   * finished on the server as interrupted, so whoever waits for it stops
   * waiting.
   */
  private async closeOrphanedServerTurn(turn: HubTurn): Promise<void> {
    const link = this.chat.serverLink.current;
    if (!link || turn.state !== "claimed" || turn.executorDeviceId !== link.deviceId()) return;
    if (this.inProcessServerTurns.has(turn.runId) || this.pendingServerTurns.has(turn.runId) || this.localRunOfServer.has(turn.runId) ||
        this.chat.activeRuns.activeRunIds.has(turn.runId) || this.chat.activeRuns.chatRunControllers.has(turn.runId)) return;
    this.inProcessServerTurns.add(turn.runId);
    try {
      const conversation = await this.chat.store.requireChat(turn.conversationId).catch(() => undefined);
      if (conversation) {
        const participant = chatParticipants(conversation).find((item) => item.id === turn.participantId);
        const handle = participant?.handle ?? "member";
        await this.chat.store.withChatMutation(conversation, async () => {
          let changed = false;
          for (const message of conversation.messages) {
            if (message.role !== "participant" || message.participantId !== turn.participantId || message.metadata?.runId !== turn.runId) continue;
            const swept = message.metadata?.staleRunRecovery?.runId === turn.runId;
            if (message.status !== "pending" && !swept) continue;
            if (turn.stopRequestedAt) {
              markStopUnconfirmed(message, handle, `${this.chat.host.machineRuntime ? "The machine" : "This computer"} restarted before confirming the stop.`);
            } else if (message.status === "pending") {
              message.status = "error";
              if (!message.content) message.content = INTERRUPTED_REPLY_TEXT;
            }
            changed = true;
          }
          if (changed) {
            conversation.updatedAt = new Date().toISOString();
            this.chat.store.queueSnapshot(conversation);
          }
        });
        await this.chat.store.waitForQueuedSave(conversation.id);
      }
      void this.deps.debugLogs.write("chat.server-turn.orphan-closed", { conversationId: turn.conversationId, runId: turn.runId, stopRequested: Boolean(turn.stopRequestedAt) });
      await link.enqueue([{ opId: newOpId(), kind: "turn.finish", conversationId: turn.conversationId, runId: turn.runId, outcome: "interrupted" }]);
      this.awaitTerminalEcho(turn.runId);
    } catch (error) {
      this.inProcessServerTurns.delete(turn.runId);
      throw error;
    }
  }

  /** Opens a member's turn on the server before anything of it is shown or
   *  run (Д4, Д5, Д13): the message it answers must be on the server first,
   *  then the turn is taken here (a member that runs here) or asked of the
   *  device it runs on. Memoized per local run. `ownTurn`: never the turn
   *  the User's message asked of the member (see runParticipantTurnSerialized). */
  openServerTurn(conversation: Conversation, participant: ChatParticipant, triggerMessage: ChatMessage, localRunId: string, signal?: AbortSignal, ownTurn = false): Promise<ServerTurnOpen> {
    const known = this.serverTurnOpens.get(localRunId);
    if (known) return known;
    const opening = this.openServerTurnNow(conversation, participant, triggerMessage, localRunId, signal, ownTurn);
    this.serverTurnOpens.set(localRunId, opening);
    void opening.then(opened => {
      if (opened.kind === "remote") {
        const last = this.serverTurnStates.get(opened.serverRunId);
        if (last?.state !== "finished" && last?.state !== "stopped") { this.remoteRuns.add(localRunId); return; }
      }
      if (opened.kind !== "local") this.forgetServerMapping(localRunId);
    }, () => { this.serverTurnOpens.delete(localRunId); this.forgetServerMapping(localRunId); });
    return opening;
  }

  private async openServerTurnNow(conversation: Conversation, participant: ChatParticipant, triggerMessage: ChatMessage, localRunId: string, signal?: AbortSignal, ownTurn = false): Promise<ServerTurnOpen> {
    const link = this.chat.serverLink.current;
    if (!link) return { kind: "none" };
    const targets = deliveryTargetsOf(triggerMessage);
    const canonical = !ownTurn && triggerMessage.role === "user" && targets.includes(participant.id);
    const serverRunId = canonical ? hubTurnRunId(triggerMessage.id, participant.id) : localRunId.startsWith("turn-") ? localRunId : `turn-${localRunId}`;
    this.inProcessServerTurns.add(serverRunId);
    this.serverRunOfLocal.set(localRunId, { runId: serverRunId, conversationId: conversation.id, participantId: participant.id });
    this.localRunOfServer.set(serverRunId, localRunId);
    let claimOpId: string | undefined;
    try {
      // A member that is moving is routed once it moved, by its new home; a
      // Stop meanwhile ends the turn on the server like any Stop before it starts.
      const moving = this.chat.memberMoves.memberMoveGate(conversation.id, participant.id);
      if (moving) await abortableWait(moving, signal);
      participant = await this.chat.memberMoves.memberWhereItRunsNow(conversation, participant);
      // Д13: the message this turn answers is on the server before the
      // member starts — with no server reachable, it waits, visibly unsent.
      await this.chat.store.waitForQueuedSave(conversation.id);
      const stored = conversation.messages.find((message) => message.id === triggerMessage.id) ?? triggerMessage;
      let seq = serverSeqOf(stored);
      if (seq === undefined) {
        const answer = await link.messageAccepted(conversation.id, triggerMessage.id, signal);
        if (answer?.status === "rejected") {
          // A message of hers that is shown says it itself, with the reason (messageDelivery.ts).
          if (triggerMessage.role === "user" && !triggerMessage.metadata?.hiddenFromTimeline) return { kind: "skip", serverRunId, reason: answer.reason };
          throw new Error(`The server did not accept the message this turn answers: ${answer.reason}`);
        }
        seq = answer?.seq;
      }
      await takePaperOutcomes(conversation.id, triggerMessage, seq, link, this.deps.storage);
      if (!this.chat.host.runsHere(participant)) return { kind: "remote", serverRunId, canonical };
      const opId = newOpId();
      claimOpId = opId;
      await link.enqueue([{ opId, kind: "turn.claim", conversationId: conversation.id, runId: serverRunId, messageId: triggerMessage.id, participantId: participant.id }]);
      const answer = await link.opAnswered(opId, signal);
      if (answer.status === "rejected") throw new Error(`The server did not give @${participant.handle} this turn: ${answer.reason}`);
      void this.deps.debugLogs.write("chat.server-turn.claim", { conversationId: conversation.id, runId: serverRunId, participantId: participant.id, claim: answer.claim });
      if (answer.claim === "claimed" || answer.claim === "already-yours") return { kind: "local", serverRunId };
      if (answer.claim === "stopped") return { kind: "stopped", serverRunId, ...(answer.turn?.outcome === "withdrawn" ? { withdrawn: true } : {}) };
      return { kind: "skip", serverRunId, reason: answer.claim ?? "unknown" };
    } catch (error) {
      if (signal?.aborted) {
        // Stopped while waiting for the server: the turn never starts anywhere.
        void endAbortedServerTurn(link, { conversationId: conversation.id, runId: serverRunId, messageId: triggerMessage.id, participantId: participant.id }, claimOpId,
          isRequestWithdrawal(signal.reason)).catch(() => undefined);
      }
      throw error;
    }
  }

  private forgetServerMapping(localRunId: string): void {
    const server = this.serverRunOfLocal.get(localRunId);
    if (!server) return;
    this.serverRunOfLocal.delete(localRunId);
    this.inProcessServerTurns.delete(server.runId);
    if (this.localRunOfServer.get(server.runId) === localRunId) this.localRunOfServer.delete(server.runId);
  }

  private awaitTerminalEcho(serverRunId: string): void {
    // Until the server receives the queued finish, a replayed claim must not
    // start a second turn. Only these completed fences are evictable.
    const state = this.serverTurnStates.get(serverRunId)?.state;
    if (state === "finished" || state === "stopped") {
      this.inProcessServerTurns.delete(serverRunId);
      return;
    }
    this.inProcessServerTurns.add(serverRunId);
    this.awaitingTerminalEcho.add(serverRunId);
    if (this.awaitingTerminalEcho.size > 2_000) {
      const oldest = this.awaitingTerminalEcho.values().next().value!;
      this.awaitingTerminalEcho.delete(oldest);
      this.inProcessServerTurns.delete(oldest);
    }
  }

  /** The end of a turn this device ran, said on the server. */
  finishServerTurn(localRunId: string, outcome: "done" | "error" | "stopped" | "interrupted" | "withdrawn", contextUsage?: AgentContextUsage,
    toolSurface?: AgentToolSurface): void {
    const queue = this.chat.serverLink.serverQueue();
    const server = this.serverRunOfLocal.get(localRunId);
    this.serverTurnOpens.delete(localRunId);
    this.forgetServerMapping(localRunId);
    if (!queue || !server) return;
    this.awaitTerminalEcho(server.runId);
    const op: HubOp = { opId: newOpId(), kind: "turn.finish", conversationId: server.conversationId, runId: server.runId, outcome,
      ...(contextUsage ? { contextUsage: contextUsage as unknown as Record<string, unknown> } : {}),
      ...(toolSurface ? { toolSurface: toolSurface as unknown as Record<string, unknown> } : {}) };
    // The member's last bubble of the run is saved by the caller right after
    // this: the end goes with that save (persistConversationSnapshotNow), or
    // at once when nothing of the run is still pending here.
    const timer = setTimeout(() => this.releaseDeferredServerFinish(server.runId), DEFERRED_SERVER_FINISH_MS);
    timer.unref?.();
    this.deferredServerFinishes.set(server.runId, { conversationId: server.conversationId, participantId: server.participantId, op, timer });
    void (async () => {
      await this.chat.store.waitForQueuedSave(server.conversationId);
      const stored = await this.deps.storage.getConversation(server.conversationId);
      const pending = stored?.messages.some((message) => message.participantId === server.participantId && message.metadata?.runId === server.runId && message.status === "pending");
      if (!pending) this.releaseDeferredServerFinish(server.runId);
    })().catch(() => this.releaseDeferredServerFinish(server.runId));
  }

  private releaseDeferredServerFinish(serverRunId: string): void {
    const deferred = this.deferredServerFinishes.get(serverRunId);
    if (!deferred) return;
    this.deferredServerFinishes.delete(serverRunId);
    clearTimeout(deferred.timer);
    void this.chat.serverLink.serverQueue()?.enqueue([deferred.op]).catch(() => undefined);
  }

  /** Waits for a turn on the server to reach one of `states`. */
  waitForServerTurn(runId: string, done: (turn: HubTurn) => boolean, signal?: AbortSignal): Promise<HubTurn> {
    return new Promise((resolve, reject) => {
      const list = this.serverTurnWaiters.get(runId) ?? [];
      const onAbort = () => { remove(); reject(signal?.reason ?? new Error("Chat run cancelled.")); };
      const remove = () => {
        const current = (this.serverTurnWaiters.get(runId) ?? []).filter((item) => item !== check);
        if (current.length) this.serverTurnWaiters.set(runId, current); else this.serverTurnWaiters.delete(runId);
        signal?.removeEventListener("abort", onAbort);
      };
      const check = (turn: HubTurn) => {
        if (!done(turn)) return;
        remove();
        resolve(turn);
      };
      this.serverTurnWaiters.set(runId, [...list, check]);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const known = this.serverTurnStates.get(runId);
      if (known) check(known);
    });
  }

  /** A member stopped before its turn started (on the server, from any
   *  device, or while its device or machine got the turn ready): the line a
   *  member stopped while queued gets. Nothing of it waited in the member's
   *  queue (a device takes a turn before it waits there): a message taken
   *  back so is said where it waited (ParticipantBatch). Said once. */
  async noteTurnStoppedBeforeStart(conversation: Conversation, message: ChatMessage, participant: ChatParticipant): Promise<void> {
    await this.chat.store.withChatMutation(conversation, async () => {
      const stoppedText = memberStoppedText(participant.handle, conversation.metadata.archived === true);
      if (hasTakenBackLine(conversation.messages, participant.id, message.id) || conversation.messages.some((item) =>
        item.role === "system" && item.content === stoppedText && item.metadata?.parentMessageId === message.id)) return;
      conversation.messages.push(createChatMessage("system", stoppedText, undefined, {
        threadId: message.metadata?.threadId ?? message.id,
        parentMessageId: message.id,
        chatThreadRootId: message.metadata?.chatThreadRootId
      }));
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
  }
}
