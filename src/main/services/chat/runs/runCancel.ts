import { newOpId } from "../../chatServerOps";

/** How long Send now looks for a just-sent message (Cmd+Enter) to take its
 *  place for the member (40 x 100 ms). */
const SEND_NOW_WAIT_TRIES = 40;
const SEND_NOW_WAIT_MS = 100;
/** How long a cut for a message taken now waits for the running turn's
 *  prompt to reach the member's CLI: a turn whose start hangs longer is cut
 *  anyway, as one whose prompt went, so the message is not held behind it. */
const PROMPT_SENT_WAIT_MS = 30_000;
import type { ChatMessage, Conversation } from "../../../../shared/types";
import { hubTurnOfRun, isHubTurnRunId } from "../../../../shared/hubOps";
import { readActiveRunIds, withParticipantCompactionsForRunRemoved } from "../../../../shared/chatRunState";
import { chatParticipants } from "../members/identity";
import { memberDeliveryWay, type DeliveryWay } from "../members/roleRuntime";
import { MEMBER_STOP } from "../requests/requestAnswers";
import { chatRunId, markStoredParticipantRunStoppedByUser } from "./runOwnerRecords";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Stop, wherever the run is. */
export class RunCancel {
  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "approvalDecisions" | "autoWatch" | "host" | "mainApprovals" | "runOwners" | "selfCompactionResumes" | "serverLink"
      | "serverTurns" | "store" | "titles" | "turnQueue" | "queueEdits"
    >,
    private readonly deps: Pick<ChatDependencies, "cliRunner" | "debugLogs" | "storage">
  ) {}

  /** PROMPT_SENT_WAIT_MS; tests shorten it. */
  promptSentWaitMs = PROMPT_SENT_WAIT_MS;

  /**
   * Send now on a message waiting behind a member's running reply: it goes
   * into the member's running turn as a message delivered now does, and
   * nothing is cut (the User, 2026-12-02: plain send waits for the end of the
   * turn, Send now joins the running work, the same for every CLI): into a
   * Claude Code member's live CLI (read at its next tool result), a Codex
   * member's steer, an Antigravity member's second prompt, a Grok member's
   * interject (TurnQueue.joinRunningTurn). A member whose CLI cannot take it
   * there (it refuses it: TurnQueue then asks `interrupt-and-restart` of
   * deliverNow; always a CLI that runs a process per turn, Antigravity on a
   * Gemini API key) has its running reply cut for it, so Send now always
   * takes effect (the User, 2026-12-02): it keeps what it wrote and goes on
   * in that message's reply, never "stopped by user"
   * (ActiveRuns.sentNowRunIds). A member on another
   * device does the same there, asked through the User's server
   * (`turn.sendNow`).
   */
  async sendNow(runId: string, waitingRunId?: string): Promise<void> {
    const targetRunId = runId.trim();
    if (!targetRunId) return;
    const named = waitingRunId?.trim() || undefined;
    const waitingRun = named && await this.askedOfItsDevice(named);
    const controllers = this.chat.activeRuns.chatRunControllers.get(targetRunId);
    if (!controllers || controllers.size === 0) {
      void this.cancelStoredRun(targetRunId, { sendNow: true, waitingRunId: waitingRun }).catch((error) => {
        void this.deps.debugLogs.write("chat.send-now.stored-run.error", { runId: targetRunId, message: error instanceof Error ? error.message : String(error) });
      });
      return;
    }
    // Whose turn it is: by its run, or by its place in the member's queue.
    const meta = this.chat.activeRuns.chatRunMeta.get(targetRunId) ?? this.chat.turnQueue.memberOfRun(targetRunId);
    const running = (): boolean => [...(this.chat.activeRuns.chatRunControllers.get(targetRunId) ?? [])].some((controller) => !controller.signal.aborted);
    // A member on another device: its device takes the message into the
    // member's running turn, asked through the User's server; the turn this
    // device follows for that message stops waiting here too.
    const open = await this.chat.serverTurns.serverTurnOpens.get(targetRunId)?.catch(() => undefined);
    if (open?.kind === "remote") {
      if (meta) this.chat.turnQueue.joinRunningTurn(meta.conversationId, meta.participantId, waitingRun);
      await this.cancelStoredRun(targetRunId, { sendNow: true, waitingRunId: waitingRun });
      return;
    }
    if (!meta) {
      void this.deps.debugLogs.write("chat.send-now.requested", { runId: targetRunId, way: "no-member-turn" });
      return;
    }
    const conversation = await this.chat.store.requireChat(meta.conversationId).catch(() => undefined);
    const member = conversation ? chatParticipants(conversation).find((participant) => participant.id === meta.participantId) : undefined;
    if (!member) {
      void this.deps.debugLogs.write("chat.send-now.requested", { runId: targetRunId, way: "member-gone" });
      return;
    }
    if (memberDeliveryWay(member) === "into-running-turn") {
      // A message sent with Cmd+Enter (or pressed as it is sent) takes its place a moment after this: looked for again while the
      // reply runs. A Claude Code CLI takes each now (its own send-now) as it goes into the turn, or is found in the CLI already.
      const there = new Set<string>(), asked = new Set<string>();
      const askCli = (): void => { if (member.kind === "claude-code") for (const runId of [...joined, ...there]) if (!asked.has(runId) && asked.add(runId)) this.chat.queueEdits.sendNow(runId); };
      let joined = this.chat.turnQueue.joinRunningTurn(meta.conversationId, meta.participantId, waitingRun, there);
      askCli();
      for (let tries = 0; joined.length === 0 && tries < SEND_NOW_WAIT_TRIES && running(); tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, SEND_NOW_WAIT_MS));
        joined = this.chat.turnQueue.joinRunningTurn(meta.conversationId, meta.participantId, waitingRun, there);
        askCli();
      }
      void this.deps.debugLogs.write("chat.send-now.requested", { runId: targetRunId, way: "into-running-turn", joinedRunIds: joined });
      return;
    }
    // Still worth acting on: the reply runs and was not stopped meanwhile, and
    // the message pressed on still waits (not taken back, not failed).
    const waits = (): boolean => waitingRun
      ? this.chat.activeRuns.chatRunControllers.has(waitingRun)
      // The composer's send-now names no message: one of this member's waits.
      : [...this.chat.activeRuns.chatRunMeta.entries()].some(([runId, other]) => runId !== targetRunId &&
        other.conversationId === meta.conversationId && other.participantId === meta.participantId);
    // A message just sent (Cmd+Enter, or a turn a machine is still preparing)
    // is not registered yet and still counts as waiting; once seen, its going
    // away means it was taken back or failed, and nothing is cut for it.
    let seenWaiting = false;
    const stillWaits = (): boolean => {
      const now = waits();
      if (now) seenWaiting = true;
      return now || !seenWaiting;
    };
    const stillWanted = (): boolean => running() && stillWaits();
    for (let tries = 0; !waits() && tries < SEND_NOW_WAIT_TRIES && stillWanted(); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, SEND_NOW_WAIT_MS));
    }
    void this.deps.debugLogs.write("chat.send-now.requested", { runId: targetRunId, way: "interrupt-and-restart" });
    // A reply is cut only for a message that really waits behind it.
    if (!stillWanted() || !waits()) return;
    this.cutForMessageTakenNow(targetRunId, () => stillWanted() && waits());
  }

  /** A request waits here even for a member on another device: sent now, it
   *  leaves the queue here, and Send now is asked of that device once it has
   *  the request's turn. The run it names the message by there. */
  private async askedOfItsDevice(waitingRunId: string): Promise<string> {
    const turn = this.chat.turnQueue.waitsForPlace(waitingRunId) ? this.chat.turnQueue.memberOfRun(waitingRunId) : undefined;
    const conversation = turn && await this.chat.store.requireChat(turn.conversationId).catch(() => undefined);
    const member = conversation && chatParticipants(conversation).find((participant) => participant.id === turn?.participantId);
    if (!turn || !member || this.chat.host.runsHere(member)) return waitingRunId;
    this.chat.turnQueue.joinRunningTurn(turn.conversationId, turn.participantId, waitingRunId);
    const serverRunId = hubTurnOfRun(waitingRunId);
    await this.chat.serverTurns.waitForServerTurn(serverRunId, ({ state }) => state !== "requested", AbortSignal.timeout(this.promptSentWaitMs)).catch(() => undefined);
    return serverRunId;
  }

  /** A steer waits for the original turn to start. Recover a hung start
   *  using the same deadline as Send now, but let a successful start be steered. */
  cutIfPromptStalls(runId: string, waiting: AbortSignal): void {
    const sent = this.chat.activeRuns.promptSentRunIds;
    if (!sent.has(runId)) this.cutForMessageTakenNow(runId, () => !waiting.aborted && !sent.has(runId));
  }

  /**
   * Cuts a member's running turn for a message it takes now (Send now, a
   * request delivered now): it keeps what it wrote and goes on in that
   * message's reply (ActiveRuns.sentNowRunIds). A turn whose prompt has not
   * gone to its CLI yet is cut as it goes, never before: an interrupt in the
   * member's own CLI never takes back a message it was not given, and a cut
   * then would leave the member without it. A start that hangs is cut after
   * promptSentWaitMs. `stillWanted`: asked again then.
   */
  private cutForMessageTakenNow(runId: string, stillWanted: () => boolean): "cut" | "when-sent" {
    const cut = (): void => {
      if (!stillWanted() || ![...(this.chat.activeRuns.chatRunControllers.get(runId) ?? [])].some((controller) => !controller.signal.aborted)) return;
      this.chat.activeRuns.sentNowRunIds.add(runId);
      this.cancelRun(runId);
    };
    if (this.chat.activeRuns.promptSentRunIds.has(runId)) {
      cut();
      return "cut";
    }
    this.chat.activeRuns.cutWhenSent(runId, cut, this.promptSentWaitMs);
    return "when-sent";
  }

  /**
   * A request asked with `deliver: "now"` (app_chat_request_participants), or
   * a message the User sent now (TurnQueue.joinRunningTurn: no
   * `requestMessageId`), reaches the member here now, as a message typed into
   * its CLI mid-turn does. `into-running-turn`: in the Claude Code CLI's
   * queue, which hands it to the running step at its next tool result.
   * `steered`: Codex, Antigravity over ACP or Grok took it into the running
   * turn. `not-steered`: only said (TurnQueue asks `interrupt-and-restart`
   * when the CLI could not take it there). `after-turn`: the running turn waits
   * on a card. `interrupt-and-restart` (a CLI that runs a process per turn):
   * the member's running turn is cut as Send now cuts it (it keeps what it
   * wrote and ends as a turn that goes on, never "stopped by user"), and the
   * request runs next in the same session (TurnQueue `next`).
   */
  async deliverNow(
    conversationId: string, participantId: string, waitingRunId: string, way: DeliveryWay | "steered" | "not-steered" | "after-turn", requestMessageId?: string
  ): Promise<void> {
    // Taken into the running turn, or it runs right after it: only said.
    if (way === "steered" || way === "not-steered") {
      void this.deps.debugLogs.write("chat.deliver-now", { conversationId, participantId, runId: waitingRunId, way, ...(requestMessageId ? {} : { sentNow: true }) });
      return;
    }
    // A card the member's running turn waits on is answered "No, and tell it
    // what to do differently" for a request first, as the User does it in
    // the member's CLI before she types what to do instead (the User,
    // 2026-11-30): the member goes on with the request at once, never waits
    // for her answer. A message she sent now leaves her cards to her.
    const declined = requestMessageId
      ? await this.chat.mainApprovals.declineCardsForDeliverNow(conversationId, participantId, waitingRunId, requestMessageId).catch(() => 0)
      : 0;
    // Its turn waited on the card, which the "No" ends (or the User answers):
    // it runs right after that turn, or goes into it in the live CLI. Nothing
    // is cut.
    if (way === "after-turn" || way === "into-running-turn") {
      void this.deps.debugLogs.write("chat.deliver-now", { conversationId, participantId, runId: waitingRunId, way, declined, ...(requestMessageId ? {} : { sentNow: true }) });
      return;
    }
    // The request was stopped (or ended) meanwhile: nothing is cut for it.
    const alive = [...(this.chat.activeRuns.chatRunControllers.get(waitingRunId) ?? [])].some((controller) => !controller.signal.aborted);
    if (!alive) {
      void this.deps.debugLogs.write("chat.deliver-now", { conversationId, participantId, runId: waitingRunId, way, cutRunIds: [], skipped: "request-ended" });
      return;
    }
    const cut: string[] = [];
    const cutWhenSent: string[] = [];
    const requestWaits = (): boolean => [...(this.chat.activeRuns.chatRunControllers.get(waitingRunId) ?? [])].some((controller) => !controller.signal.aborted);
    for (const runId of this.chat.turnQueue.runningTurnRunIds(conversationId, participantId)) {
      // A turn whose CLI has answered already is finished, not cut.
      if (runId === waitingRunId || this.chat.activeRuns.cliReturnedRunIds.has(runId)) continue;
      const controllers = this.chat.activeRuns.chatRunControllers.get(runId);
      if (!controllers || [...controllers].every((controller) => controller.signal.aborted)) continue;
      (this.cutForMessageTakenNow(runId, requestWaits) === "cut" ? cut : cutWhenSent).push(runId);
    }
    void this.deps.debugLogs.write("chat.deliver-now", {
      conversationId, participantId, runId: waitingRunId, way, cutRunIds: cut, ...(cutWhenSent.length > 0 ? { cutWhenSentRunIds: cutWhenSent } : {})
    });
  }

  /** `reason`: why it stops, as its run reads it (ARCHIVE_STOP: the
   *  archiving of the chat; MEMBER_STOP or `{ memberStop: true }`: stopping
   *  the member rather than taking one waiting message back by its ×). */
  cancelRun(runId: string, reason?: string | { memberStop?: boolean }): boolean {
    const resolvedReason = typeof reason === "string" ? reason : reason?.memberStop ? MEMBER_STOP : undefined;
    const targetRunId = runId.trim();
    if (!targetRunId) {
      return false;
    }
    const controllers = this.chat.activeRuns.chatRunControllers.get(targetRunId);
    const stopped = this.chat.activeRuns.chatRunMeta.get(targetRunId);
    // A request taken into another's turn does not run the member: its Stop
    // ends only that request. A message taken back before its turn began (its
    // ×, while it waits for its place, or waits in the member's live CLI)
    // stops nothing either: the member's own compaction goes on as it would
    // have. Any other run of the member stops it (a turn it resumed itself
    // included).
    if (stopped && !this.chat.activeRuns.sentNowRunIds.has(targetRunId) && !this.chat.turnQueue.isJoinedRun(targetRunId) &&
        (resolvedReason === MEMBER_STOP || !this.chat.activeRuns.messageWaits(targetRunId))) {
      this.chat.selfCompactionResumes.noteMemberStopped(stopped.conversationId, stopped.participantId);
    }
    void this.deps.debugLogs.write("chat.cancel.requested", {
      runId: targetRunId,
      localControllers: controllers?.size ?? 0
    });
    let cancelled = false;
    if (controllers && controllers.size > 0) {
      for (const controller of controllers) {
        controller.abort(resolvedReason);
      }
      cancelled = true;
    }
    if (!cancelled) {
      void this.cancelStoredRun(targetRunId, resolvedReason === MEMBER_STOP ? { memberStop: true } : undefined).catch((error) => {
        void this.deps.debugLogs.write("chat.cancel-stored-run.error", {
          runId: targetRunId,
          message: error instanceof Error ? error.message : String(error)
        });
      });
      return true;
    }
    return true;
  }

  private async cancelStoredRun(runId: string, options: { sendNow?: boolean; waitingRunId?: string; memberStop?: boolean } = {}): Promise<boolean> {
    const targetRunId = runId.trim();
    if (!targetRunId) {
      return false;
    }
    const summaries = await this.deps.storage.listConversations();
    for (const summary of summaries) {
      if (summary.kind !== "chat") {
        continue;
      }
      const conversation = await this.deps.storage.getConversation(summary.id);
      if (!conversation || conversation.kind !== "chat") {
        continue;
      }
      const activeRunIds = readActiveRunIds(conversation.metadata);
      // A row here is evidence about the run, not the authority over it. The
      // machine owns its own runs: one it has started but not yet replicated
      // here, and one whose row this copy has already settled, are both still
      // alive there. Requiring a *pending* row meant such a Stop was never
      // published to the machine at all, while cancelRun still reported it as
      // requested -- the User pressed Stop and nothing happened.
      // A run can own several rows (a resumed reply, a message the member posted
      // through an app tool, a cloud preparation row): the pending one is the
      // one Stop feedback belongs on, and a preparation row must not hide a
      // reply row that names the member.
      const runRows = conversation.messages.filter((message) => message.role === "participant" && message.metadata?.runId === targetRunId);
      const pending = runRows.find((message) => message.status === "pending");
      const runRow = pending ?? runRows.find((message) => !message.metadata?.cloudRunPreparation) ?? runRows[0];
      const knownHere = runRows.length > 0 || activeRunIds.includes(targetRunId) || chatRunId(conversation) === targetRunId;
      const participant = runRow && chatParticipants(conversation).find((member) => member.id === runRow.participantId);
      // A row that names a member settles where the run lives: a local member's
      // run stays local even when the chat also has a machine member. The
      // single-machine fallback is only for a run this copy cannot attribute at
      // all -- no row replicated yet, or a member since removed.
      const homeMachineId = participant ? participant.homeMachineId : this.chat.host.soleMachineMemberHome(conversation);
      // A run of a member on another device: its Stop is asked on the User's
      // server, which the member's own device obeys (Д2, Д4).
      if (knownHere && !runRow?.metadata?.cloudRunPreparation && this.chat.serverLink.current &&
          (participant ? !this.chat.host.runsHere(participant) : Boolean(homeMachineId && homeMachineId !== this.chat.host.hostMachineId)) &&
          await this.requestServerStop(conversation, targetRunId, runRow, options.sendNow === true, options.waitingRunId, options.memberStop === true)) {
        return true;
      }
      // A copied pending row is not evidence that this process owns its
      // provider. Never sweep another host's run into a false stopped state.
      if (participant && !this.chat.host.ownsParticipant(participant) && !pending?.metadata?.cloudRunPreparation
        && !(participant.cloudRun && !participant.homeMachineId)) return false;
      if (!activeRunIds.includes(targetRunId) && chatRunId(conversation) !== targetRunId) {
        continue;
      }
      const ownerState = this.chat.runOwners.localRunOwnerState(conversation.metadata, targetRunId);
      if (ownerState === "external-live") {
        // Another live app instance owns this run (instances can share this
        // userData, e.g. a second dev/QA instance). Sweeping its stored state
        // here would strand the owner's CLI process, so record a cancel
        // request that the owning instance consumes on its run-owner
        // heartbeat.
        await this.deps.storage.requestRunCancel(conversation.id, targetRunId);
        void this.deps.debugLogs.write("chat.cancel.cross-instance-requested", {
          conversationId: conversation.id,
          runId: targetRunId
        });
        return true;
      }
      void this.deps.debugLogs.write("chat.cancel.stored-run-swept", {
        conversationId: conversation.id,
        runId: targetRunId,
        ownerState
      });
      await this.cancelStoredOrphanedRun(conversation, targetRunId);
      return true;
    }
    return false;
  }

  /**
   * Asks the User's server to stop a turn that another device runs, and
   * shows the Stop as waiting on its bubble until that device confirms (the
   * approved parity exception: a machine that cannot be reached shows
   * waiting, never "stopped"); with `sendNow`, asks for Send now instead
   * (`turn.sendNow`), which stops nothing. False when this device cannot
   * name the turn.
   */
  private async requestServerStop(
    conversation: Conversation, runId: string, row: ChatMessage | undefined, sendNow = false, waitingRunId?: string, memberStop = false
  ): Promise<boolean> {
    const link = this.chat.serverLink.current;
    if (!link) return false;
    const turn = this.chat.serverTurns.knownServerTurn(conversation, runId, row);
    if (!turn) return false;
    // The message Send now was pressed on, by its turn on the server.
    const waitingRow = waitingRunId ? conversation.messages.find((message) => message.role === "participant" && message.metadata?.runId === waitingRunId) : undefined;
    const waitingTurn = waitingRunId ? this.chat.serverTurns.knownServerTurn(conversation, waitingRunId, waitingRow)?.runId ?? (isHubTurnRunId(waitingRunId) ? waitingRunId : undefined) : undefined;
    const named = { conversationId: conversation.id, runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId };
    if (sendNow) {
      // Send now is a command of its own, never a Stop: the member's device
      // takes the message into its running turn (RunCancel.sendNow there).
      // A server of an older program knows it only as a mark on a Stop
      // (`turn.stop` `sendNow`, which it never took for a Stop either).
      const waiting = waitingTurn ? { waitingRunId: waitingTurn } : {};
      // (HubOpsClient asks it so, from its queue, which outlives a restart.)
      await link.enqueue([{ opId: newOpId(), kind: "turn.sendNow", ...named, ...waiting }]);
      void this.deps.debugLogs.write("chat.send-now.server", { conversationId: conversation.id, runId: turn.runId, participantId: turn.participantId });
      // A Send now stops nothing: its bubble does not wait for a stop.
      return true;
    }
    await link.enqueue([{ opId: newOpId(), kind: "turn.stop", ...named, ...(memberStop ? { memberStop: true } : {}) }]);
    void this.deps.debugLogs.write("chat.cancel.server-stop", { conversationId: conversation.id, runId: turn.runId, participantId: turn.participantId });
    const member = chatParticipants(conversation).find((item) => item.id === turn.participantId);
    const machineName = member?.homeMachineId ? link.machineName(member.homeMachineId) ?? "the machine" : "this computer";
    const mark = async (stopPending: { machineName: string; at: string } | undefined): Promise<void> => {
      await this.chat.store.withChatMutation(conversation, async () => {
        let changed = false;
        for (const message of conversation.messages) {
          if (message.role !== "participant" || message.metadata?.runId !== turn.runId) continue;
          if (stopPending && message.status === "pending") {
            message.metadata = { ...message.metadata, stopPending };
            changed = true;
          } else if (!stopPending && message.metadata?.stopPending) {
            const { stopPending: _waiting, ...rest } = message.metadata;
            message.metadata = rest;
            changed = true;
          }
        }
        if (changed) this.chat.store.queueSnapshot(conversation);
      });
    };
    await mark({ machineName, at: new Date().toISOString() });
    void this.chat.serverTurns.waitForServerTurn(turn.runId, (item) => item.state === "finished" || item.state === "stopped")
      .then(() => mark(undefined))
      .catch(() => undefined);
    return true;
  }

  private async cancelStoredOrphanedRun(conversation: Conversation, runId: string): Promise<void> {
    await this.chat.store.withChatMutation(conversation, async () => {
      this.chat.activeRuns.forgetAllActiveChatRunRefs(conversation.id, runId);
      const activeBefore = readActiveRunIds(conversation.metadata);
      conversation.metadata = this.chat.activeRuns.metadataWithLiveRunState(conversation.id, conversation.metadata, runId);
      const activeAfter = new Set(readActiveRunIds(conversation.metadata));
      const removedRunIds = activeBefore.filter((activeRunId) => !activeAfter.has(activeRunId));
      for (const removedRunId of removedRunIds) {
        markStoredParticipantRunStoppedByUser(conversation, removedRunId);
        this.chat.approvalDecisions.markPendingAppToolApprovalsForRunTerminal(conversation, removedRunId, "Stopped by user.");
        conversation.metadata = withParticipantCompactionsForRunRemoved(conversation.metadata, removedRunId);
        conversation.metadata = this.chat.titles.metadataAfterAutoTitleRunTerminal(conversation.id, conversation.metadata, removedRunId);
      }
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    if (!this.chat.activeRuns.chatHasLiveWork(conversation.id)) {
      this.chat.autoWatch.scheduleAutoWatchEvaluation(conversation.id, "stored-orphaned-run-cancelled");
    }
  }
}
