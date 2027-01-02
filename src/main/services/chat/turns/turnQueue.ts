import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { CHAT_PROMPT_SUGGESTION_LOCAL_SOURCE } from "../../chatPromptSuggestions";
import { agentContextUsageByParticipant } from "../compaction/contextUsage";
import { agentToolSurfaceByParticipant } from "../members/toolSurfaces";
import { chatParticipants } from "../members/identity";
import { deliversNow, isPostFromOutside, memberDeliveryWay, takesTaskNoticeMidTurn } from "../members/roleRuntime";
import { CardAnswerTurns } from "./cardAnswerTurns";
import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { canLeaveQueue } from "../../../../shared/waitingMessages";
import { turnSegmentKey } from "../requests/delegationGroups";
import { isRequestWithdrawal } from "../requests/requestAnswers";
import { abortableWait } from "../runs/abortableWait";
import { turnShown } from "../runs/runOwnerRecords";
import { chainParticipantTurn, offersPromptSuggestionAfter, waitForParticipantTurnReservation } from "./turnOrder";
import type { MessageWriteGate } from "./types";
import { mayWaitAsRequest, noteRequestTakenBack, showWaitingRequest } from "./waitingRequests";
import { goOnTurn, ownCompaction, setOf, wentIntoRunningTurn, CombinedTurnStopped, type CombinedReply, type HeldTurn, type TurnPriority } from "./heldTurn";
import { earlierRequests, inSendOrder, isUrgent, otherPosts, requestItemFor, requestsBehind, turnWaitsOnCard, type HeldRun } from "./sentTogether";
import type { ChatPromptContextScope, ParticipantTurnReservation, ProgressCallback, ServerTurnOpen } from "../types";
import type { ChatModules } from "../modules";

/** How a member's turn runs (runParticipantTurnSerialized). */
interface SerializedTurnOptions {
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
  existingPendingMessage?: ChatMessage;
  turnReservation?: ParticipantTurnReservation;
  writeGate?: MessageWriteGate;
  /** A Claude Code member's write gate is opened as the turn takes its place
   *  (the turn a member goes on in after its own compaction, which takes it
   *  only as it runs): her message sent as it starts is written to the CLI
   *  after it, and nothing queued behind it holds it, not even her message
   *  whose gate was opened before (it waits for this turn in the queue once
   *  it is placed: the User's message the turn lets go first has ended). */
  writeGateWhenPlaced?: boolean;
  /** A turn of its own on the server, named after this run, even when its
   *  trigger is a User's message to this member, whose own turn is over
   *  (a permission approval's resume). */
  ownServerTurn?: boolean;
  /** A request from another member (participantRequests): it may go out
   *  with the requests waiting next to it, all within `maxChars`. */
  combine?: { chars: number; maxChars: number };
  /** The requests that go out with this turn's trigger, taken here or by the
   *  device that asked for this turn. */
  combinedTriggers?: ChatMessage[];
  /** It has its place among the member's turns here (heldRuns). */
  onPlaced?: () => void;
}

/** A request taken into another's turn that did not answer it. */
class NotAnsweredTogether extends Error {}

/** The reply of the turn a request went out with, or a Stop of its own run first. */
async function abortableReply(reply: Promise<CombinedReply>, signal: AbortSignal): Promise<CombinedReply> {
  let ended: CombinedReply = [];
  await abortableWait(reply.then((value) => { ended = value; }), signal);
  return ended;
}

/** The order of one member's turns, and where each runs. */
export class TurnQueue {
  private readonly participantTurnQueues = new Map<string, Promise<void>>();
  /** Operations on a member's session only (a compaction, a restart, a move,
   *  a native goal): the User's message into its live CLI waits for these. */
  private readonly participantOperationTurnQueues = new Map<string, Promise<void>>();
  /** Reserved turns that have not started, by member. */
  private readonly pendingTurns = new Map<string, Set<HeldTurn>>();
  /** Turns whose place in the line has come, waiting only for turns put
   *  first (blockingPriorityTurns), by member. */
  private readonly readyTurns = new Map<string, Set<HeldTurn>>();
  /** Turns that run now (their wait is over), by member. */
  private readonly runningTurns = new Map<string, Set<HeldTurn>>();
  /** Turns put before the waiting ones, until they end, in their order. */
  private readonly priorityTurns = new Map<string, Set<HeldTurn>>();
  /** The run ids of member turns that run now (runParticipantTurnSerialized). */
  private readonly runningTurnRuns = new Map<string, Set<string>>();
  private readonly heldOf = new WeakMap<ParticipantTurnReservation, HeldTurn>();
  /** Runs whose request a request's turn before it answered (takeAnsweredTogether). */
  private readonly answeredTogether = new Set<string>();
  /** Runs of requests taken into another request's turn, until they end:
   *  a Stop of one ends only its request (isJoinedRun). */
  private readonly joinedRuns = new Set<string>();
  /** Each member turn's place, by its run, while it waits or runs here (joinRunningTurn). */
  private readonly heldRuns = new Map<string, HeldRun>();

  /** Answers to cards that block a task: into the running turn, or after it. */
  readonly cardAnswers = new CardAnswerTurns((conversationId, participantId) => this.runningTurnRunIds(conversationId, participantId));

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "delegation" | "host" | "memberSessions" | "participantBatch" | "participantTurn" | "pendingReplies" | "promptContext" | "promptSuggestions" | "queueEdits" | "questionMessages"
      | "remoteTurns" | "requesterResumes" | "runCancel" | "serverLink" | "serverTurns" | "store"
    >
  ) {}

  async runParticipantTurnSerialized(
    conversation: Conversation,
    participant: ChatParticipant,
    triggerMessage: ChatMessage,
    runId: string,
    signal: AbortSignal | undefined,
    progress: ProgressCallback | undefined,
    options: SerializedTurnOptions
  ): Promise<ChatMessage[]> {
    try {
      return await this.runTurnSerialized(conversation, participant, triggerMessage, runId, signal, progress, options);
    } catch (error) {
      if (!(error instanceof NotAnsweredTogether)) throw error;
      // Taken into another request's turn that did not answer it (that turn
      // ended before it ran, or the member's device did not take it in): it
      // runs on its own, as it would have, in the place it had (right after
      // that turn, before what was asked of the member since).
      // The bubble that showed it waiting went as it was taken in: it gets one of its own.
      const { combine: _combine, turnReservation: _reservation, existingPendingMessage: _waiting, ...own } = options;
      return this.runTurnSerialized(conversation, participant, triggerMessage, runId, signal, progress, {
        ...own,
        turnReservation: this.reserveParticipantTurn(conversation.id, participant.id, "exclusive", { priority: "next" })
      });
    }
  }

  /** Whether this run's request was answered by the turn of a request
   *  before it, which it went out with (asked once, after the run). */
  takeAnsweredTogether(runId: string): boolean {
    return this.answeredTogether.delete(runId);
  }

  private async runTurnSerialized(
    conversation: Conversation,
    participant: ChatParticipant,
    triggerMessage: ChatMessage,
    runId: string,
    signal: AbortSignal | undefined,
    progress: ProgressCallback | undefined,
    options: SerializedTurnOptions
  ): Promise<ChatMessage[]> {
    const turnSegmentId = randomUUID();
    const liveTurnKey = turnSegmentKey(conversation.id, turnSegmentId);
    this.chat.delegation.liveTurnSegments.add(liveTurnKey);
    const reservation = options.turnReservation ?? this.reserveTurnFor(conversation, participant, triggerMessage);
    if (options.combine) this.markCombinable(reservation, triggerMessage, options.combine.chars, runId);
    const held = this.heldOf.get(reservation);
    if (held) {
      this.heldRuns.set(runId, {
        held, conversationId: conversation.id, participantId: participant.id, sendable: triggerMessage.role === "user" || isPostFromOutside(triggerMessage),
        takeable: canLeaveQueue(triggerMessage, participant.id), trigger: triggerMessage,
        // Asked here, or of this member by a device that runs its requester.
        goesAlong: Boolean(options.combine || (options.existingPendingMessage && requestItemFor(triggerMessage, participant.id)))
      });
    }
    // A request says that it waits, as the reply her message has from the start does.
    const isRequest = !options.existingPendingMessage && mayWaitAsRequest(triggerMessage, participant, options.continuation);
    const waitShown = isRequest && reservation.queued ? showWaitingRequest(this.chat, conversation, participant.id, triggerMessage.id, runId).catch(() => undefined) : undefined;
    options.onPlaced?.();
    // The requests that go out with this one, and the end of this turn for
    // them (its reply, or none when it did not run).
    let combinedTriggers = options.combinedTriggers ?? [];
    let settleCombined: ((ended: CombinedReply) => void) | undefined;
    let answered: ChatMessage[] | undefined;
    const runKey = `${conversation.id}:${participant.id}`;
    // A request delivered now to a member here: a CLI that cannot take it in
    // the middle of a turn has its running turn cut now, and this turn runs
    // next; one that can takes it into its running turn (below), as a message
    // sent now (joinRunningTurn) goes there.
    const delivery = this.deliveryPriority(participant, triggerMessage, conversation);
    // A comment under its task to a Claude Code member: typed into its
    // running turn, never its send-now, never a cut, never a card answered
    // for it. Any other member takes it after its turn (takesTaskNoticeMidTurn).
    const taskNotice = takesTaskNoticeMidTurn(participant, triggerMessage);
    // The member's turns running as it is delivered now, or as its message
    // goes into the CLI behind a running step (a Claude Code CLI hands it to
    // that step): the one it joins (or cuts) goes on in its reply
    // (ChatMessageMetadata.continuesRunIds).
    const continuesRunIds = delivery === "live" || delivery === "next"
      ? this.runningTurnRunIds(conversation.id, participant.id).filter((id) => id !== runId)
      : [];
    let turnController: { signal: AbortSignal; cleanup: () => void } | undefined;
    // Whether the turn this run took on the server was ended there.
    let serverTurnEnded = false;
    // Stopped with the turn it went out in.
    let stoppedWithOther = false;
    let runningHere = false;
    let placedGate: MessageWriteGate | undefined;
    // It went out with another message to the member: that turn's reply
    // answers it. Its place is given up now (what waits behind it still
    // waits for that turn).
    const replyOfOther = async (combinedInto: Promise<CombinedReply>, signal: AbortSignal): Promise<ChatMessage[]> => {
      reservation.release();
      for (const gate of [placedGate, options.writeGate]) gate?.markWritten();
      this.runningTurnRuns.get(runKey)?.delete(runId);
      if (options.existingPendingMessage) await this.chat.pendingReplies.dropWaitingBubble(conversation, options.existingPendingMessage.id);
      const messages = await abortableReply(combinedInto, signal);
      if (messages === "stopped") {
        stoppedWithOther = true;
        throw new CombinedTurnStopped();
      }
      if (!messages[0]?.metadata?.combinedRequestMessageIds?.includes(triggerMessage.id)) {
        // It runs on its own: a run of the member like any other, in the
        // turn it took on the server.
        this.joinedRuns.delete(runId);
        serverTurnEnded = true;
        throw new NotAnsweredTogether();
      }
      this.answeredTogether.add(runId);
      return messages;
    };
    try {
      turnController = this.chat.participantBatch.ensureChatTurnController(conversation, participant, runId, signal, triggerMessage);
      // She wrote to a member whose question waits for her: the question is
      // declined, as its CLI's Esc declines it, and her message goes to the
      // member (the User, 2026-12-01). On the device the member runs on.
      if (triggerMessage.role === "user" && triggerMessage.metadata?.hiddenFromTimeline !== true) {
        void this.chat.questionMessages.declineForMessage(conversation.id, participant, triggerMessage.id, runId).catch(() => undefined);
      }
      // The running turn is cut, the one that asked for the member's own
      // compaction too (it was told to end): this request runs right after
      // that compaction, before the turn the member goes on in.
      if (delivery === "next" && !turnController.signal.aborted) {
        void this.chat.runCancel.deliverNow(conversation.id, participant.id, runId, "interrupt-and-restart", triggerMessage.id).catch(() => undefined);
      }
      await waitForParticipantTurnReservation(reservation, turnController.signal);
      // Her message held for an edit keeps the member's place until she saves or cancels (queueEdits.ts); one to a
      // Claude Code member whose messages were taken out of its CLI's queue for that waits for them, behind its turn.
      if (await this.chat.queueEdits.waitWhileHeld(conversation.id, participant.id, runId, triggerMessage, turnController.signal) && held?.joinNow) {
        held.joinedBehind = [...(this.runningTurns.get(runKey) ?? [])].some((turn) => turn !== held && !turn.operation);
      }
      await waitShown;
      if (turnController.signal.aborted) {
        throw new Error("Chat run cancelled.");
      }
      // Into the member's running turn: a request delivered now, or a message
      // sent now while it waited (joinRunningTurn), or a comment under its
      // task to a Claude Code member. Only a request declines the cards of
      // the turn it joins (RunCancel.deliverNow), never a task comment.
      const joins = delivery === "live" || held?.joinNow === true;
      const requestId = delivery === "live" && !taskNotice ? triggerMessage.id : undefined;
      const combinedInto = this.combinedInto(reservation);
      if (combinedInto) return await replyOfOther(combinedInto, turnController.signal);
      // Capture the running turns again when the message reaches the CLI.
      if (reservation.behindMemberTurn || held?.joinNow || delivery === "live") {
        for (const id of this.runningTurnRunIds(conversation.id, participant.id)) {
          if (id !== runId && !continuesRunIds.includes(id)) continuesRunIds.push(id);
        }
      }
      setOf(this.runningTurnRuns, runKey).add(runId);
      // Its turn begins, unless it goes into the member's live CLI here behind
      // its running turn: it waits there until the CLI starts its reply
      // (participantTurn onReplyStarted; a member elsewhere says so itself).
      if (reservation.behindMemberTurn && this.chat.host.runsHere(participant) && canLeaveQueue(triggerMessage, participant.id)) {
        this.chat.activeRuns.waitingRunIds.add(runId);
      } else {
        this.chat.activeRuns.waitingRunIds.delete(runId);
      }
      runningHere = true;
      // A member whose CLI takes a message into its running turn by a
      // request of its own (Codex's steer, agy's second prompt, Grok's
      // interject) gets its messages in the order sent: one joins a turn
      // only once that turn's prompt is in the CLI.
      const steersHere = participant.kind !== "claude-code" && memberDeliveryWay(participant) === "into-running-turn" &&
        this.chat.host.runsHere(participant);
      if (steersHere || (options.writeGateWhenPlaced && participant.kind === "claude-code")) {
        placedGate = this.chat.promptContext.openMessageWriteGate(conversation.id, participant.id, steersHere);
        if (steersHere) {
          for (const earlierRun of continuesRunIds) {
            if (this.runningTurnRuns.get(runKey)?.has(earlierRun) && !held?.postJoin) {
              this.chat.runCancel.cutIfPromptStalls(earlierRun, turnController.signal);
            }
          }
          await abortableWait(placedGate.previous, turnController.signal);
        }
        options = { ...options, writeGate: placedGate };
      }
      // The posts that piled up while this device was off go out in one turn: the first waits until each has its place.
      const placed = triggerMessage.role === "script" && !held?.combinedInto ? this.chat.serverTurns.turnsOfMemberPlaced(conversation.id, participant.id) : undefined;
      if (placed) await abortableWait(placed, turnController.signal);
      // Another post took it along while it waited to be let into the CLI.
      const takenMeanwhile = this.combinedInto(reservation);
      if (takenMeanwhile) return await replyOfOther(takenMeanwhile, turnController.signal);
      if (held) held.letGo = true;
      const together = new Promise<CombinedReply>((resolve) => { settleCombined = resolve; });
      if (triggerMessage.role === "script" && this.chat.host.runsHere(participant)) {
        combinedTriggers = inSendOrder(this.takeRuns(otherPosts(triggerMessage, participant.id, this.heldRuns, conversation.id), together));
      } else if (isUrgent(triggerMessage, participant.id) && delivery && !taskNotice) {
        combinedTriggers = inSendOrder([...combinedTriggers, ...this.takeRuns(earlierRequests(triggerMessage, participant.id, this.heldRuns, conversation.id), together)]);
      } else if (options.combine && !options.combinedTriggers) {
        combinedTriggers = this.takeCombinableTurns(reservation, conversation.id, participant.id, together, options.combine.maxChars);
      }
      // The member's settings as they are when its turn starts, not when the
      // turn was asked for: a continuation waits for other members' turns,
      // and the User may change the member's model or permissions meanwhile,
      // which the dedicated CLI applies to its next turn.
      // The turn may have waited for a switch of its provider: this copy of
      // the chat would run it on the old one, over the session just moved. Read
      // again in the chat's own queue, so a change being made now is not lost.
      // A member removed while its turn waited does not run at all.
      await this.chat.store.withChatMutation(conversation, () => undefined);
      const current = chatParticipants(conversation).find((item) => item.id === participant.id);
      if (!current) {
        throw new Error(`@${participant.handle} was removed from this chat.`);
      }
      participant = current;
      if (!this.chat.host.machineRuntime) {
        this.chat.promptSuggestions.suggestions.replyStarted(conversation.id, participant.id, runId);
      }
      // Every path that runs a member's turn (first turn, continuations,
      // request runners, resumes) goes through here: the User's server first
      // (Д4, Д13), then here or on the member's own device.
      const opened: ServerTurnOpen = this.chat.serverLink.current
        ? await this.chat.serverTurns.openServerTurn(conversation, participant, triggerMessage, runId, turnController.signal, options.ownServerTurn === true)
        : { kind: "none" };
      // Where it runs was decided there (after any move of it): as the chat
      // has it now.
      participant = chatParticipants(conversation).find((item) => item.id === participant.id) ?? participant;
      if (opened.kind !== "local") serverTurnEnded = true;
      if (opened.kind === "stopped" || opened.kind === "skip") {
        this.chat.serverTurns.serverTurnOpens.delete(runId);
        // A request withdrawn before its member took it says so on itself:
        // no line that the member was stopped.
        if (opened.kind === "stopped" && !opened.withdrawn && !options.existingPendingMessage &&
          !turnShown(conversation, triggerMessage, participant, opened.serverRunId)) {
          await this.chat.serverTurns.noteTurnStoppedBeforeStart(conversation, triggerMessage, participant);
        }
        return [];
      }
      // A member that runs on another device is reached only through the
      // User's server (Д4, Д13): without a link to it, it does not start.
      if (opened.kind === "none" && !this.chat.host.runsHere(participant)) {
        throw new Error(participant.homeMachineId || participant.cloudRun
          ? `@${participant.handle} runs on a cloud machine, which this device reaches only through your server; it is not linked to it yet.`
          : `@${participant.handle} runs on your computer, which this machine reaches only through your server; it is not linked to it yet.`);
      }
      let messages: ChatMessage[];
      if (opened.kind === "remote") {
        messages = await this.chat.remoteTurns.runParticipantTurnRemote(conversation, participant, triggerMessage, runId, opened, turnController.signal, progress, {
          warnings: options.warnings,
          existingPendingMessage: options.existingPendingMessage,
          continuation: options.continuation,
          turnSegmentId,
          ...(combinedTriggers.length > 0 ? { combinedTriggerIds: combinedTriggers.map((message) => message.id) } : {})
        });
        this.chat.serverTurns.serverTurnOpens.delete(runId);
        // Its device gave it to the member with an urgent request made after it.
        if (messages[0]?.metadata?.combinedRequestMessageIds?.includes(triggerMessage.id)) this.answeredTogether.add(runId);
      } else {
        let outcome: "done" | "error" | "stopped" = "error";
        try {
          messages = await this.chat.participantTurn.runParticipantTurn(conversation, participant, triggerMessage, runId, turnController.signal, progress, {
            ...options,
            turnSegmentId,
            combinedTriggers,
            queuedInCli: Boolean(reservation.behindMemberTurn),
            ...(continuesRunIds.length > 0 ? { continuesRunIds } : {}),
            ...(joins && participant.kind !== "claude-code" ? {
              // Codex steers its running turn with it, agy takes it into its
              // running turn (a second prompt), Grok too (its interject). When
              // the CLI cannot take it there, its running turn is cut and this
              // one runs next, in its session: Send now always takes effect
              // (the User, 2026-12-02).
              // A scheduled task's post is never a reason to cut: not taken,
              // it runs after that turn, unless she presses Send now on it.
              steerIntoRunningTurn: (outcome: "steered" | "not-steered" | "after-turn") => {
                if (outcome === "not-steered" && held?.postJoin) {
                  held.cutForSendNow = () => void this.chat.runCancel.deliverNow(conversation.id, participant.id, runId, "interrupt-and-restart").catch(() => undefined);
                  return;
                }
                const way = outcome === "not-steered" ? "interrupt-and-restart" : outcome;
                void this.chat.runCancel.deliverNow(conversation.id, participant.id, runId, way, requestId).catch(() => undefined);
              }
            } : joins ? {
              // Into the live Claude Code CLI, which hands it to the running
              // step at its next tool result.
              onCliMessageWritten: () => {
                void this.chat.runCancel.deliverNow(conversation.id, participant.id, runId, "into-running-turn", requestId).catch(() => undefined);
              }
            } : {})
          });
          outcome = turnController.signal.aborted && !this.chat.activeRuns.sentNowRunIds.has(runId) ? "stopped" : "done";
        } catch (error) {
          outcome = turnController.signal.aborted ? (this.chat.activeRuns.sentNowRunIds.has(runId) ? "done" : "stopped") : "error";
          throw error;
        } finally {
          // Its context use and what its CLI can use go with the turn's end,
          // for every other device.
          if (opened.kind === "local") this.chat.serverTurns.finishServerTurn(runId, outcome, agentContextUsageByParticipant(conversation)[participant.id],
            agentToolSurfaceByParticipant(conversation)[participant.id]);
          serverTurnEnded = true;
        }
      }
      if (!this.chat.host.machineRuntime && offersPromptSuggestionAfter(participant, triggerMessage, messages, turnController.signal)) {
        // A cloud member's machine is chosen while its turn is prepared.
        const machineId = chatParticipants(conversation).find((item) => item.id === participant.id)?.homeMachineId
          ?? participant.homeMachineId;
        const source = opened.kind === "remote" ? machineId : CHAT_PROMPT_SUGGESTION_LOCAL_SOURCE;
        if (source) {
          this.chat.promptSuggestions.suggestions.replyFinished(conversation.id, participant.id, runId, source);
        }
      }
      answered = messages;
      return messages;
    } finally {
      // The requests that went out with it get its reply; stopped by the
      // User before it gave one, they end stopped with it; otherwise (it did
      // not run, or she took it alone back while it waited in the member's
      // CLI) they run on their own.
      const stoppedByUser = Boolean(turnController?.signal.aborted) && !this.chat.activeRuns.sentNowRunIds.has(runId);
      const takenBack = this.chat.activeRuns.takenBackRunIds.has(runId) || (!answered?.length && this.chat.serverTurns.stoppedElsewhere(runId) === "message");
      settleCombined?.(takenBack ? [] : stoppedByUser && !answered?.length ? "stopped" : answered ?? []);
      this.chat.memberSessions.turnEnded(conversation.id, participant.id, runId); // before the next message is let through
      placedGate?.markWritten();
      if (runningHere) {
        this.runningTurnRuns.get(runKey)?.delete(runId);
        if (this.runningTurnRuns.get(runKey)?.size === 0) this.runningTurnRuns.delete(runKey);
      }
      this.chat.activeRuns.cliReturnedRunIds.delete(runId);
      if (isRequest && !runningHere && this.chat.activeRuns.takenBackRunIds.has(runId)) {
        void noteRequestTakenBack(this.chat, conversation, participant, triggerMessage).catch(() => undefined);
      }
      if (held && this.heldRuns.get(runId)?.held === held) this.heldRuns.delete(runId);
      reservation.release();
      const stopped = turnController?.signal.aborted ?? false;
      turnController?.cleanup();
      // Taken on the server before it waited its turn here (a send takes it
      // first), and stopped or failed before it ran: ended there too, never
      // left taken with every device showing it busy.
      if (!serverTurnEnded) {
        await this.endServerTurnNotRun(runId, this.answeredTogether.has(runId) ? "done" : stopped ? (isRequestWithdrawal(signal?.reason) ? "withdrawn" : "stopped")
          : stoppedWithOther ? "stopped" : "error");
      }
      this.chat.delegation.liveTurnSegments.delete(liveTurnKey);
      this.chat.requesterResumes.resumeDelegationsOfEndedTurn(liveTurnKey);
    }
  }

  /** `withdrawn`: its requester withdrew the request while it waited here
   *  (ServerTurns.withdrawTakenTurn). */
  private async endServerTurnNotRun(runId: string, outcome: "done" | "stopped" | "withdrawn" | "error"): Promise<void> {
    const opening = this.chat.serverTurns.serverTurnOpens.get(runId);
    if (!opening) return;
    const opened = await opening.catch(() => undefined);
    if (opened?.kind === "local") this.chat.serverTurns.finishServerTurn(runId, outcome);
    else this.chat.serverTurns.serverTurnOpens.delete(runId);
  }

  /** Same-participant turns are serialized, except that a Claude Code member
   *  takes a message while it is working or while its background work runs,
   *  exactly as its dedicated CLI does: the CLI queues the message itself and
   *  hands it to the running step (`shared` turns). Exclusive operations such
   *  as compaction still wait for every earlier turn, and shared turns wait for
   *  an earlier exclusive one. A `following` turn (a member going on after its
   *  own compaction) waits for every earlier turn too, but the User's next
   *  message joins it as it joins a turn of her own.
   *
   *  `priority` puts a turn before the turns already waiting (TurnPriority);
   *  those wait for it. `operation` marks work on the member's session itself
   *  (a compaction, a restart, a move): a message delivered into the member's
   *  live CLI waits for it while it runs. */
  reserveParticipantTurn(
    conversationId: string,
    participantId: string,
    mode: "exclusive" | "shared" | "following" = "exclusive",
    options: {
      operation?: boolean;
      priority?: TurnPriority;
      /** A turn for the User's own message (see blockingPriorityTurns). */
      byUser?: boolean;
      /** The turn a member goes on in after its own compaction: the User's
       *  messages that are ready when it may start go first, as her words
       *  come first in it. */
      userFirst?: boolean;
      /** A request the chat's main session delivered now (reserveTurnFor). */
      deliveredNow?: boolean;
      /** It runs already (a reply the member's CLI began on its own). */
      startsNow?: boolean;
      /** The User's own message into the member's live CLI (HeldTurn.userLive). */
      userLive?: boolean;
      /** Sent now as it is asked: a scheduled task's post (HeldTurn.postJoin). */
      joinNow?: boolean;
    } = {}
  ): ParticipantTurnReservation {
    const key = `${conversationId}:${participantId}`;
    let finish!: () => void;
    const held: HeldTurn = {
      done: new Promise<void>((resolve) => { finish = resolve; }),
      operation: options.operation === true,
      mode,
      byUser: options.byUser === true,
      userFirst: options.userFirst === true,
      deliveredNow: options.deliveredNow === true,
      running: false,
      ended: false,
      after: [],
      ...(options.priority ? { priority: options.priority } : {}),
      // Into the turn that runs from the start, as a message sent now is.
      ...(options.userLive && mode === "shared" && !options.priority ? { userLive: true, joinNow: true } : options.joinNow && !options.priority ? { joinNow: true, postJoin: true } : {})
    };
    let ended = false;
    const begin = (): void => {
      if (ended || held.running) return;
      held.running = true;
      for (const map of [this.pendingTurns, this.readyTurns]) map.get(key)?.delete(held);
      setOf(this.runningTurns, key).add(held);
    };
    // A turn put first is not in the chains: the turns waiting wait for it
    // through blockingPriorityTurns.
    const base = options.priority ? undefined : this.chainedReservation(key, mode, held.operation);
    const release = (): void => {
      base?.release();
      if (ended) return;
      ended = true;
      held.ended = true;
      held.after = [];
      for (const map of [this.pendingTurns, this.readyTurns, this.runningTurns, this.priorityTurns]) {
        map.get(key)?.delete(held);
        if (map.get(key)?.size === 0) map.delete(key);
      }
      finish();
    };
    setOf(this.pendingTurns, key).add(held);
    if (options.startsNow) begin();
    if (options.priority) {
      const earlier = [...(this.priorityTurns.get(key) ?? [])];
      const runningNow = [...(this.runningTurns.get(key) ?? [])];
      setOf(this.priorityTurns, key).add(held);
      held.after = this.priorityWaitsFor(held, earlier, runningNow);
      const waitsFor = held.after.map((turn) => turn.done);
      // Its CLI holds the message until the running step's next tool result
      // (Claude Code), or its step or its card ends (Grok, Antigravity, a
      // Codex turn that waits on the User): as the member works when it
      // begins.
      let behindMemberTurn = runningNow.length > 0;
      // Its place: what it waits for as it was asked, then what goes first
      // since (the member's own compaction asked after a request delivered
      // now; the User's messages and requests delivered now before the turn
      // the member goes on in; what went into the member's running turn
      // before its own compaction). `take`: it begins as its place comes, in
      // the same step as the last look, so nothing decided on what runs
      // begins in between.
      const place = async (take: boolean): Promise<void> => {
        await Promise.all(waitsFor);
        for (let first = this.priorityTurnsFirst(key, held); !ended && !held.running && first.length > 0; first = this.priorityTurnsFirst(key, held)) {
          await Promise.all(first.map((turn) => turn.done));
        }
        if (!take || ended || held.running) return;
        behindMemberTurn = (this.runningTurns.get(key)?.size ?? 0) > 0;
        begin();
      };
      const reservation: ParticipantTurnReservation = {
        queued: waitsFor.length > 0,
        wait: async () => {
          // Waited for again by whoever it was handed to: it runs already.
          if (ended || held.running) return;
          await place(true);
        },
        place: async () => {
          if (ended || held.running) return;
          await place(false);
        },
        release
      };
      if (options.priority === "live") {
        Object.defineProperty(reservation, "behindMemberTurn", { enumerable: true, get: () => behindMemberTurn });
      }
      return this.heldReservation(held, reservation);
    }
    const chained = base!;
    // Nothing before it in the line: its place has come already (a go-on
    // turn lets it go first even before its wait has run).
    if (!chained.queued) setOf(this.readyTurns, key).add(held);
    const reservation: ParticipantTurnReservation = {
      queued: chained.queued || (this.priorityTurns.get(key)?.size ?? 0) > 0,
      wait: async () => {
        // Its wait ends as it is taken into another turn, or sent now
        // (joinRunningTurn): then it does not wait for the turn it joins.
        let woken = new Promise<void>((resolve) => { held.wake = resolve; });
        // A post whose member's turn ended meanwhile has nothing to join: it waits in line.
        if (held.postJoin && !this.memberTurnRuns(key)) held.joinNow = held.postJoin = false;
        // The User's message into a live CLI waits in the chain only for the
        // operations asked before it (chainedReservation).
        if (!held.combinedInto && (!held.joinNow || held.userLive)) await Promise.race([chained.wait(), woken]);
        if (ended || held.running || held.combinedInto) return;
        setOf(this.readyTurns, key).add(held);
        const first = (): HeldTurn[] => held.joinNow ? this.joinWaitsFor(key, held) : this.blockingPriorityTurns(key, held);
        for (let waiting = first(); waiting.length > 0 && !ended && !held.combinedInto; waiting = first()) {
          // Sent now while it waits behind other turns: it stops waiting for them.
          woken = new Promise<void>((resolve) => { held.wake = resolve; });
          await Promise.race([Promise.all(waiting.map((turn) => turn.done)), woken]);
        }
        if (ended || held.combinedInto) return;
        if (held.joinNow) held.joinedBehind = this.memberTurnRuns(key);
        begin();
      },
      release
    };
    Object.defineProperty(reservation, "behindMemberTurn", {
      enumerable: true,
      // The User's message into a live CLI, before it begins: behind whatever
      // of the member runs, or an operation asked before it.
      get: () => held.joinNow
        ? held.joinedBehind ?? (held.userLive && !held.running ? (this.runningTurns.get(key)?.size ?? 0) > 0 || chained.queued : undefined)
        : chained.behindMemberTurn
    });
    return this.heldReservation(held, reservation);
  }

  /** What a message sent now waits for before it goes into the member's
   *  running turn (joinRunningTurn), as one delivered into its live CLI does
   *  (priorityWaitsFor, priorityTurnsFirst): an operation on the member's
   *  session that runs, and its own compaction while no turn of the member
   *  runs (it goes right after it); a compaction waiting for the running turn
   *  waits for it too (wentIntoRunningTurn). */
  private joinWaitsFor(key: string, self: HeldTurn): HeldTurn[] {
    const operations = [...(this.runningTurns.get(key) ?? [])].filter((turn) => turn !== self && turn.operation);
    const compactions = [...(this.priorityTurns.get(key) ?? [])].filter((turn) =>
      turn !== self && !turn.running && ownCompaction(turn) && !this.memberTurnRuns(key) && !this.waitsOn(key, turn, self));
    return [...operations, ...compactions];
  }

  /**
   * Send now on a message waiting for the member's running turn: it goes into
   * that turn as a message delivered now does (`live`): into a Claude Code
   * member's live CLI, a Codex member's steer, an Antigravity member's second
   * prompt, a Grok member's interject; the turn is cut only when its CLI
   * cannot take the message there (runTurnSerialized). `waitingRunId`
   * names the message's run, else every message of the User's (or a
   * scheduled task's) waiting for the member counts (the composer's send-now).
   * The runs that go into the member's running turn now, or are there already
   * (a message in a Claude Code member's live CLI); none when no such message
   * waits here yet. `there`: the composer's send-now also gets those there already.
   */
  joinRunningTurn(conversationId: string, participantId: string, waitingRunId?: string, there?: Set<string>): string[] {
    const joined: string[] = [];
    for (const [runId, entry] of this.heldRuns) {
      if (entry.conversationId !== conversationId || entry.participantId !== participantId) continue;
      if (waitingRunId ? runId !== waitingRunId : !entry.sendable) continue;
      const held = entry.held;
      if (held.ended || held.combinedInto || held.operation) continue;
      // The User's message into a live CLI that waits for an operation asked
      // before it: sent now, it waits for that no longer.
      if (held.userLive && !held.running) {
        held.userLive = false;
        held.wake?.();
        joined.push(runId);
        continue;
      }
      // Running already (the member's running turn itself, or a message in
      // its live CLI), or delivered into it: a message named is there.
      if (held.running || held.joinNow || held.priority === "live") {
        if (waitingRunId) joined.push(runId); else there?.add(runId);
        held.cutForSendNow?.();
        held.cutForSendNow = undefined;
        continue;
      }
      // Put first as it was asked (after the member's own compaction, or on
      // the member's own device): decided on there.
      if (held.priority) continue;
      held.joinNow = true;
      held.wake?.();
      joined.push(runId);
    }
    return joined;
  }

  /** What a turn put first waits for as it is asked: what runs now and the
   *  turns put first before it, except that
   *  - the member's own compaction does not wait for a request delivered now
   *    that has not begun, nor for what was asked after one (it waits for that
   *    request): the request waits for the compaction (priorityTurnsFirst);
   *  - a request delivered now does not wait for the turn the member goes on
   *    in after its own compaction while that has not begun (that turn waits
   *    for it), and a message into a live CLI not for one that runs either (it
   *    goes into it, as into any running turn);
   *  - a message into a live CLI waits only for an operation on the member's
   *    session and for turns put next (the member's own compaction that has
   *    not begun is decided on as its place comes: priorityTurnsFirst).
   *  Nothing waits here for a turn that waits for it. */
  private priorityWaitsFor(held: HeldTurn, earlier: HeldTurn[], runningNow: HeldTurn[]): HeldTurn[] {
    if (held.priority === "live") {
      // The member's own compaction that has not begun is decided on as the
      // message's place comes (priorityTurnsFirst): into the turn that runs
      // before it, or right after it.
      return [...runningNow.filter((turn) => turn.operation), ...earlier.filter((turn) => turn.priority === "next" && !goOnTurn(turn) && !(ownCompaction(turn) && !turn.running))];
    }
    if (held.priority !== "next") return [];
    if (ownCompaction(held)) {
      const request = earlier.findIndex((turn) => turn.deliveredNow && !turn.running);
      return [...runningNow, ...(request < 0 ? earlier : earlier.slice(0, request))];
    }
    if (held.deliveredNow) return [...runningNow, ...earlier.filter((turn) => !(goOnTurn(turn) && !turn.running))];
    return [...runningNow, ...earlier];
  }

  /** What goes before a turn put first that was not there when it was asked:
   *  the member's own compaction asked after a request delivered now that
   *  has not begun; the User's messages whose place has come and the
   *  requests delivered now, before the turn the member goes on in after its
   *  compaction (her words come first in it, and nothing delivered now waits
   *  for it to end); the messages that went into the member's running turn,
   *  before its own compaction. */
  private priorityTurnsFirst(key: string, self: HeldTurn): HeldTurn[] {
    const priority = [...(this.priorityTurns.get(key) ?? [])].filter((turn) => turn !== self);
    // The messages that went into the member's running turn while its own
    // compaction waited for that turn to end: the compaction waits for them.
    if (ownCompaction(self)) return [...(this.runningTurns.get(key) ?? [])].filter((turn) => turn !== self && wentIntoRunningTurn(turn));
    // A message into the member's live CLI (a request delivered now, a
    // comment under a task) goes into the turn that runs, as it goes into
    // any, while the member's own compaction waits for that turn to end; with
    // nothing running, it goes right after the compaction (a turn on the
    // near-full context it was about to compact helps nobody).
    if (self.priority === "live") {
      return priority.filter((turn) => ownCompaction(turn) && (turn.running || !this.memberTurnRuns(key)) && !this.waitsOn(key, turn, self));
    }
    if (self.deliveredNow) return priority.filter((turn) => ownCompaction(turn) && !this.waitsOn(key, turn, self));
    if (!goOnTurn(self)) return [];
    return [...this.userTurnsFirst(key, self), ...priority.filter((turn) => turn.deliveredNow && !this.waitsOn(key, turn, self))];
  }

  /** Whether a turn of the member runs now (not an operation on its session):
   *  a message into its live CLI goes into it. */
  private memberTurnRuns(key: string): boolean {
    return [...(this.runningTurns.get(key) ?? [])].some((turn) => !turn.operation);
  }

  /** Whether `turn` waits for `target`, at once or through what it waits for
   *  (as it was asked; a request delivered now also for the member's own
   *  compaction): a turn never waits for one that waits for it. */
  private waitsOn(key: string, turn: HeldTurn, target: HeldTurn, seen = new Set<HeldTurn>()): boolean {
    if (turn === target) return true;
    if (turn.ended || turn.running || seen.has(turn)) return false;
    seen.add(turn);
    const compactions = turn.deliveredNow ? [...(this.priorityTurns.get(key) ?? [])].filter(ownCompaction) : [];
    return [...turn.after, ...compactions].some((next) => this.waitsOn(key, next, target, seen));
  }

  /** The turns put first that a waiting turn waits for, in their order. A
   *  message to a Claude Code member's live CLI does not wait for one
   *  delivered there too. The User's own message goes before a go-on turn
   *  that has not begun, and before every turn put first after it (they wait
   *  for it) except a request delivered now (it goes before that turn too);
   *  it joins a running one that follows her (a Claude Code member's CLI
   *  takes both), as it joins a turn of her own, and the member's running
   *  turn while its own compaction waits for that turn to end. */
  private blockingPriorityTurns(key: string, self: HeldTurn): HeldTurn[] {
    const blocking: HeldTurn[] = [];
    let goOn: HeldTurn | undefined;
    for (const turn of this.priorityTurns.get(key) ?? []) {
      if (turn === self) continue;
      if (self.mode === "shared" && turn.priority === "live") continue;
      // Into the turn that runs, while the member's own compaction waits for
      // that turn to end (the compaction waits for it).
      if (self.mode === "shared" && ownCompaction(turn) && !turn.running && this.memberTurnRuns(key)) continue;
      if (self.byUser && turn.userFirst && !turn.running) {
        goOn ??= turn;
        continue;
      }
      if (goOn && !(turn.deliveredNow && !this.waitsOn(key, turn, goOn))) continue;
      if (self.byUser && self.mode === "shared" && turn.userFirst && turn.mode === "following") continue;
      blocking.push(turn);
    }
    if (self.mode === "shared") {
      // A message before it that she made a goal (takeEdit): not in the line of operations it waited for.
      blocking.push(...[...(this.runningTurns.get(key) ?? [])].filter((turn) => turn !== self && turn.operation && !blocking.includes(turn)));
    } else {
      // A message sent now (joinRunningTurn) jumped ahead of the queue into
      // the running turn: when that earlier turn finishes and releases its
      // chained slot, exclusive turns behind it still wait for the joined
      // turn to finish instead of starting concurrently and holding its
      // writeGate open behind it.
      const seen = new Set(blocking);
      for (const map of [this.runningTurns, this.readyTurns, this.pendingTurns]) {
        for (const turn of map.get(key) ?? []) {
          if (turn === self || !turn.joinNow || turn.ended || seen.has(turn)) continue;
          // The User's message still waiting for an operation asked before
          // it (which may wait for this turn): nothing waits for it yet.
          if (turn.userLive && !turn.running && !this.readyTurns.get(key)?.has(turn)) continue;
          seen.add(turn);
          blocking.push(turn);
        }
      }
    }
    return blocking;
  }

  /** The User's own messages a go-on turn lets go first: those whose place
   *  in the line has come (ready or running). */
  private userTurnsFirst(key: string, self: HeldTurn): HeldTurn[] {
    return [...(this.readyTurns.get(key) ?? []), ...(this.runningTurns.get(key) ?? [])].filter((turn) => turn !== self && turn.byUser);
  }

  /** A request from another member that waits for its turn and may go out
   *  together with the requests waiting next to it, as the member's
   *  dedicated CLI sends what was queued while it worked in one message. */
  markCombinable(reservation: ParticipantTurnReservation, trigger: ChatMessage, chars: number, runId: string): void {
    const held = this.heldOf.get(reservation);
    if (held && !held.running && !held.priority && held.mode === "exclusive") held.combinable = { trigger, chars, runId };
  }

  /** A run of a request taken into another request's turn: it does not run
   *  the member, and its Stop ends only its own request (not, say, the
   *  member going on after a compaction it asked for in that turn). */
  isJoinedRun(runId: string): boolean {
    return this.joinedRuns.has(runId);
  }

  /** Whether a run's message the User can take back (canLeaveQueue)
   *  still waits for its turn's place here (not begun). */
  waitsForPlace(runId: string): boolean {
    const entry = this.heldRuns.get(runId);
    return Boolean(entry?.takeable && !entry.held.running && !entry.held.ended);
  }

  /** Her queued message as she saved it (QueueEdits.edit), in every run it waits as: that text goes, and the turn is a
   *  goal's or an ordinary one by it (reserveTurnFor `operation`), whenever its place comes. */
  takeEdit(conversationId: string, edited: ChatMessage): void {
    const { editedAt, nativeCommand, imageAttachments, fileAttachments } = edited.metadata ?? {};
    for (const entry of this.heldRuns.values()) {
      if (entry.conversationId !== conversationId || entry.trigger.id !== edited.id) continue;
      entry.trigger.content = edited.content;
      entry.trigger.metadata = { ...entry.trigger.metadata, editedAt, nativeCommand, imageAttachments, fileAttachments };
      entry.held.operation = nativeCommand?.name === "goal";
    }
  }

  /** The run of a request taken into another's turn has ended. */
  endJoinedRun(runId: string): void {
    this.joinedRuns.delete(runId);
  }

  /** The requests waiting right behind a request whose turn begins, taken
   *  into it in the order they were made (requestsBehind), none into one she
   *  sent now: it alone goes into the member's running turn. Each taken
   *  turn's wait ends; its reply is `result`'s. */
  takeCombinableTurns(reservation: ParticipantTurnReservation, conversationId: string, participantId: string, result: Promise<CombinedReply>, maxChars: number): ChatMessage[] {
    const lead = this.heldOf.get(reservation);
    if (!lead?.combinable || lead.joinNow) return [];
    const key = `${conversationId}:${participantId}`;
    return requestsBehind(lead, this.pendingTurns.get(key) ?? [], maxChars).map((turn) => {
      this.takeInto(key, turn, turn.combinable!.runId, result);
      return turn.combinable!.trigger;
    });
  }

  /** What a message takes along as its turn begins (earlierRequests,
   *  otherPosts), taken as takeCombinableTurns takes them. */
  private takeRuns(runs: Array<[string, HeldRun]>, result: Promise<CombinedReply>): ChatMessage[] {
    return runs.map(([runId, run]) => {
      this.takeInto(`${run.conversationId}:${run.participantId}`, run.held, runId, result);
      return run.trigger;
    });
  }

  private takeInto(key: string, turn: HeldTurn, runId: string, result: Promise<CombinedReply>): void {
    turn.combinedInto = result;
    this.joinedRuns.add(runId);
    for (const map of [this.pendingTurns, this.readyTurns]) map.get(key)?.delete(turn);
    turn.wake?.();
  }

  /** The reply of the turn this one was taken into, if it was. */
  combinedInto(reservation: ParticipantTurnReservation): Promise<CombinedReply> | undefined {
    return this.heldOf.get(reservation)?.combinedInto;
  }

  private heldReservation(held: HeldTurn, reservation: ParticipantTurnReservation): ParticipantTurnReservation {
    this.heldOf.set(reservation, held);
    return reservation;
  }

  /** The turn this run took, wherever it runs, by the reservation's order:
   *  a turn delivered now goes before the waiting ones (deliveryPriority).
   *  `sentNow`: into the member's running turn, if one runs here (CardAnswerTurns.joins). */
  reserveTurnFor(conversation: Conversation, participant: ChatParticipant, triggerMessage: ChatMessage, sentNow = false): ParticipantTurnReservation {
    // A post for a member elsewhere waits, joins and goes out with others where the member runs: asked of its device at once.
    const mode = isPostFromOutside(triggerMessage) && !this.chat.host.runsHere(participant) ? "shared"
      : this.cardAnswers.mode(conversation, participant, triggerMessage);
    const priority = this.deliveryPriority(participant, triggerMessage, conversation);
    // A comment under a task goes into a Claude Code member's running turn
    // without being a request delivered now: nothing is cut or answered for
    // it, and it does not go before the turn the member goes on in after its
    // compaction.
    const taskNotice = takesTaskNoticeMidTurn(participant, triggerMessage);
    return this.reserveParticipantTurn(conversation.id, participant.id, mode, {
      ...(priority ? { priority } : {}),
      // The User's own message to a Claude Code member goes into its live CLI
      // at once, as one typed there mid-turn (taken at the next tool result):
      // it never waits for a turn that waits (another member's request or
      // answer), which goes after it (the User, 2026-12-13). A scheduled
      // task's post goes there the same way (participantTurnMode, 2026-12-14).
      ...(mode === "shared" && triggerMessage.role === "user" && !priority ? { userLive: true } : {}),
      ...((priority === "live" || priority === "next") && !taskNotice ? { deliveredNow: true } : {}),
      ...(triggerMessage.role === "user" ? { byUser: true } : {}),
      // A post joins the turn that runs where the member runs; its device decides for a member elsewhere.
      ...(sentNow && mode === "exclusive" && this.chat.host.runsHere(participant) && this.memberTurnRuns(`${conversation.id}:${participant.id}`) &&
        !turnWaitsOnCard(conversation, participant.id, this.runningTurnRunIds(conversation.id, participant.id)) ? { joinNow: true } : {}),
      // A native goal runs in a process of its own: a message delivered now
      // waits for it.
      ...(triggerMessage.metadata?.nativeCommand?.name === "goal" ? { operation: true } : {})
    });
  }

  /** How a request asked with `deliver: "now"` takes its place: into the
   *  member's live CLI (a Claude Code member takes it mid-turn), next after
   *  its running turn (which is cut for it), or, for a member on another
   *  device, as that device orders it. */
  deliveryPriority(participant: ChatParticipant, triggerMessage: ChatMessage, conversation?: Conversation): TurnPriority | undefined {
    // A comment under its task: into a Claude Code member's live CLI, as a
    // message typed there (takesTaskNoticeMidTurn); others take it after
    // their turn, as her plain send.
    if (takesTaskNoticeMidTurn(participant, triggerMessage)) return this.chat.host.runsHere(participant) ? "live" : "elsewhere";
    if (!deliversNow(triggerMessage, participant.id, conversation ? mainSessionParticipantId(conversation.metadata) ?? "" : undefined)) return undefined;
    if (!this.chat.host.runsHere(participant)) return "elsewhere";
    return memberDeliveryWay(participant) === "into-running-turn" ? "live" : "next";
  }

  /** Whose turn a run is (one in this queue, waiting or running). */
  memberOfRun(runId: string): { conversationId: string; participantId: string } | undefined {
    const entry = this.heldRuns.get(runId);
    return entry ? { conversationId: entry.conversationId, participantId: entry.participantId } : undefined;
  }

  /** What a run here answers (one in this queue, waiting or running). */
  triggerIdOf(runId: string): string | undefined {
    return this.heldRuns.get(runId)?.trigger.id;
  }

  /** The runs of a member's turns that run now (not those waiting). */
  runningTurnRunIds(conversationId: string, participantId: string): string[] {
    return [...(this.runningTurnRuns.get(`${conversationId}:${participantId}`) ?? [])];
  }

  /** What the member does now: an operation on its session, a turn, or
   *  nothing; `compacting` while its own compaction waits or runs (a request
   *  delivered now runs right after it, before the turn it goes on in; a
   *  message into a live CLI goes into the turn that runs while it waits). */
  memberActivity(conversationId: string, participantId: string): { running: "operation" | "turn" | "none"; waiting: number; compacting: boolean } {
    const key = `${conversationId}:${participantId}`;
    const running = [...(this.runningTurns.get(key) ?? [])];
    return {
      running: running.some((turn) => turn.operation) ? "operation" : running.length > 0 ? "turn" : "none",
      waiting: this.pendingTurns.get(key)?.size ?? 0,
      compacting: [...(this.priorityTurns.get(key) ?? [])].some(ownCompaction)
    };
  }

  /** Whether turns of the member wait (other than `except`'s). */
  hasWaitingTurns(conversationId: string, participantId: string, except?: ParticipantTurnReservation): boolean {
    const exceptHeld = except ? this.heldOf.get(except) : undefined;
    return [...(this.pendingTurns.get(`${conversationId}:${participantId}`) ?? [])].some((turn) => turn !== exceptHeld);
  }

  private chainedReservation(key: string, mode: "exclusive" | "shared" | "following", operation = false): ParticipantTurnReservation {
    if (mode === "following") {
      const all = chainParticipantTurn(this.participantTurnQueues, key);
      return { queued: all.queued, wait: async () => { await all.previousReady; }, release: all.release };
    }
    if (mode === "shared") {
      // A shared turn (the User's message into a live CLI, a reply the CLI
      // began on its own) waits only for the operations on the member's
      // session asked before it; the turns that wait do not hold it.
      const operationTail = this.participantOperationTurnQueues.get(key);
      const operationsReady = (operationTail ?? Promise.resolve()).catch(() => undefined);
      const all = chainParticipantTurn(this.participantTurnQueues, key);
      return {
        queued: Boolean(operationTail),
        behindMemberTurn: all.queued,
        wait: async () => {
          await operationsReady;
        },
        release: all.release
      };
    }
    const all = chainParticipantTurn(this.participantTurnQueues, key);
    const operations = operation ? chainParticipantTurn(this.participantOperationTurnQueues, key) : undefined;
    return {
      queued: all.queued,
      wait: async () => {
        await all.previousReady;
      },
      release: () => {
        all.release();
        operations?.release();
      }
    };
  }
}
