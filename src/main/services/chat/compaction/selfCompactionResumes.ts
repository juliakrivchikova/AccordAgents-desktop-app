import type {
  ChatAppToolApproval, ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatSelfCompactionMark, Conversation
} from "../../../../shared/types";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { isTakenBackReply } from "../../../../shared/waitingMessages";
import { APP_CHAT_SEND_MESSAGE_TOOL } from "../../appMcp";
import { repliesOfRun, selfCompactionRequestMessage, selfCompactionResumeKey, selfCompactionResumeText } from "./compactionText";
import {
  furthestSelfCompactionMark, runIdBase, type SelfCompactionEnd, type SelfCompactionResume, selfCompactionResumeFrom,
  selfCompactionResumeRunId
} from "./selfCompactionMarks";
import { chatParticipants } from "../members/identity";
import { requestAnswerNotContinued } from "../requests/requestAnswers";
import { participantRequestResumeDepth } from "../requests/requestRecords";
import { createChatMessage } from "../store/messages";
import { emitChatRunFailure } from "../turns/replyMessages";
import type { ChatModules } from "../modules";
import type { ParticipantTurnReservation } from "../types";
import type { ChatDependencies } from "../dependencies";
import { isSelfCompactionRequest } from "../approvals/approvalRecords";

/** The turn a member goes on in after its compaction answers the request its
 *  asking turn answered (the User's next message waits for it), or follows
 *  (her next message joins it as it joins a turn of her own). */
function goOnTurnMode(conversation: Conversation, participantId: string, resume: SelfCompactionResume): "exclusive" | "following" {
  const asksIn = selfCompactionRequestMessage(conversation, resume)?.metadata?.participantRequest;
  return asksIn?.items.some((item) => item.targetParticipantId === participantId) === true ? "exclusive" : "following";
}

/**
 * The replies of a run that asked to compact, once nobody goes on from them
 * and the turn it was to go on in wrote nothing: each is marked with how it
 * answers the request its turn answered (requestAnswerNotContinued), so that
 * request's item ends instead of waiting until a Stop. True when one was.
 */
export function markAnswersNotContinued(conversation: Conversation, participantId: string, runId: string): boolean {
  const answers = repliesOfRun(conversation, participantId, runId).flatMap((message) => {
    const requestAnswer = requestAnswerNotContinued(conversation, message);
    return requestAnswer ? [{ message, requestAnswer }] : [];
  });
  if (answers.length === 0 || repliesOfRun(conversation, participantId, selfCompactionResumeRunId(runId)).length > 0) return false;
  for (const { message, requestAnswer } of answers) message.metadata = { ...message.metadata, requestAnswer };
  return true;
}

/** A run's mark among those said here (selfCompactionMarks). */
function selfCompactionMarkKey(participantId: string, runId: string): string {
  return `${participantId}\u0000${runIdBase(runId)}`;
}

/** The turn a member goes on with after its own compaction. */
export class SelfCompactionResumes {
  /** Turns members went on in after their own compaction, begun here. */
  readonly selfCompactionResumeRuns = new Set<string>();
  // --- going on after a member's own compaction -----------------------------

  /** Compactions members asked for here and did not go on from yet, by the
   *  run that asked: a member that asked to compact its own context ended its
   *  reply for it, and its next turn is asked by the app, so work goes on
   *  without the User (2026-11-25). `card`: it waits for her answer. */
  readonly selfCompactionResumes = new Map<string, { card: boolean }>();
  /** When the User last stopped something of a member's here. */
  private readonly memberStoppedAt = new Map<string, number>();
  /** The turn each member goes on in after its own compaction, held from when
   *  it asked (holdGoOnTurn), by its resume key. */
  private readonly heldGoOnTurns = new Map<string, ParticipantTurnReservation>();
  /** How the work of replies that asked stands, as last said here: carried by
   *  every later save of the chat, so a reply whose own end is saved after it
   *  (with "waiting") has it too. */
  readonly selfCompactionMarks = new Map<string, Map<string, { participantId: string; runId: string; mark: ChatSelfCompactionMark }>>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "appQuit" | "chatHistory" | "host" | "participantRequests" | "pendingReplies" | "promptContext"
      | "selfCompaction" | "store" | "turnQueue" | "workingMembers"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress">
  ) {}

  /** The turn a member goes on in after the compaction it asked for takes its
   *  place when it asks, right behind the compaction (TurnQueue `next`): it
   *  starts as soon as the compaction ends, before the turns that waited. */
  holdGoOnTurn(conversation: Conversation, participantId: string, resume: SelfCompactionResume): void {
    const key = selfCompactionResumeKey(conversation.id, participantId, resume.runId);
    if (this.heldGoOnTurns.has(key)) return;
    this.heldGoOnTurns.set(key, this.chat.turnQueue.reserveParticipantTurn(conversation.id, participantId, goOnTurnMode(conversation, participantId, resume), { priority: "next", userFirst: true }));
  }

  private takeGoOnTurn(key: string): ParticipantTurnReservation | undefined {
    const held = this.heldGoOnTurns.get(key);
    this.heldGoOnTurns.delete(key);
    return held;
  }

  openSelfCompactionResume(conversationId: string, participantId: string, runId: string, card: boolean): void {
    this.selfCompactionResumes.set(selfCompactionResumeKey(conversationId, participantId, runId), { card });
    this.chat.workingMembers.changed();
  }

  /** The runs whose member goes on by itself after a compaction it asked
   *  for, without an answer of the User's. */
  goingOn(): Array<{ conversationId: string; participantId: string; runId: string }> {
    return [...this.selfCompactionResumes].flatMap(([key, { card }]) => {
      const [conversationId = "", participantId = "", runId = ""] = key.split("\u0000");
      return card ? [] : [{ conversationId, participantId, runId }];
    });
  }

  /** The mark a reply takes as it ends: its member goes on after it. A Stop
   *  of the reply ends what it asked for while that is only a card. */
  selfCompactionMarkFor(conversationId: string, participantId: string, runId: string, stopped: boolean): ChatSelfCompactionMark | undefined {
    const key = selfCompactionResumeKey(conversationId, participantId, runId);
    const open = this.selfCompactionResumes.get(key);
    if (!open) {
      // It ended before this reply did (a Stop of the compaction while it
      // waited for its place): the reply says so as it ends.
      const noted = this.selfCompactionMarks.get(conversationId)?.get(selfCompactionMarkKey(participantId, runId))?.mark;
      return noted?.state === "ended" ? { ...noted } : undefined;
    }
    if (stopped) {
      if (open.card) this.selfCompactionResumes.delete(key);
      return undefined;
    }
    return { state: open.card ? "card" : "waiting" };
  }

  /** Writes on the reply that asked how its work stands now. */
  async markSelfCompaction(conversationId: string, participantId: string, runId: string, mark: ChatSelfCompactionMark): Promise<void> {
    this.noteSelfCompactionMark(conversationId, participantId, runId, mark);
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation) return;
    await this.chat.store.withChatMutation(conversation, async () => {
      if (!this.withSelfCompactionMarks(conversation)) return;
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
  }

  private noteSelfCompactionMark(conversationId: string, participantId: string, runId: string, mark: ChatSelfCompactionMark): void {
    const marks = this.selfCompactionMarks.get(conversationId) ?? new Map();
    const key = selfCompactionMarkKey(participantId, runId);
    const before = marks.get(key)?.mark;
    // Gone on, and it came to nothing: both are said.
    const next = before?.state === "resumed" && mark.reason ? { ...mark, state: "resumed" as const } : furthestSelfCompactionMark(mark, before)!;
    marks.delete(key);
    marks.set(key, { participantId, runId, mark: next });
    this.selfCompactionMarks.delete(conversationId);
    this.selfCompactionMarks.set(conversationId, marks);
    while (this.selfCompactionMarks.size > 200) {
      this.selfCompactionMarks.delete(this.selfCompactionMarks.keys().next().value as string);
    }
  }

  /** Puts what was said here on the replies that asked; true when one changed.
   *  A reply nobody goes on from is the answer to the request its turn
   *  answers, and is marked so (markAnswersNotContinued). */
  withSelfCompactionMarks(conversation: Conversation): boolean {
    const marks = this.selfCompactionMarks.get(conversation.id);
    if (!marks) return false;
    let changed = false;
    for (const [key, { participantId, runId, mark }] of marks) {
      const replies = repliesOfRun(conversation, participantId, runId);
      let changedHere = false;
      for (const message of replies) {
        const current = message.metadata?.selfCompaction;
        const next = current && furthestSelfCompactionMark(mark, current);
        if (!current || !next || (next.state === current.state && next.reason === current.reason)) continue;
        message.metadata = { ...message.metadata, selfCompaction: { ...next } };
        changedHere = true;
      }
      const final = mark.state === "ended" || (mark.state === "resumed" && Boolean(mark.reason));
      // Only once nobody goes on from it (each save would scan for nothing).
      if (final && markAnswersNotContinued(conversation, participantId, runId)) changedHere = true;
      changed ||= changedHere;
      // A last mark the chat already holds on every reply that asked (and on
      // what they answer) is not looked for again: what is saved keeps it
      // (mergeStoredChat), and every save of a long chat would scan it. Not
      // while a reply has no mark yet (still pending): it gets this one later.
      if (final && replies.length > 0 && !changedHere && replies.every((message) => message.metadata?.selfCompaction)) marks.delete(key);
    }
    if (marks.size === 0) this.selfCompactionMarks.delete(conversation.id);
    return changed;
  }

  /** Nobody goes on from this run's compaction. */
  async endSelfCompaction(
    conversationId: string,
    participantId: string,
    runId: string,
    reason: NonNullable<ChatSelfCompactionMark["reason"]>,
    error?: string
  ): Promise<void> {
    this.selfCompactionResumes.delete(selfCompactionResumeKey(conversationId, participantId, runId));
    this.chat.workingMembers.changed();
    // Its place behind the compaction is given up: what waits runs.
    this.takeGoOnTurn(selfCompactionResumeKey(conversationId, participantId, runId))?.release();
    void this.deps.debugLogs.write("chat.self-compaction.not-resumed", { conversationId, participantId, askingRunId: runId, reason, ...(error ? { message: error } : {}) });
    await this.markSelfCompaction(conversationId, participantId, runId, { state: "ended", reason, ...(error ? { error } : {}) }).catch((markError) => {
      void this.deps.debugLogs.write("chat.self-compaction.mark-error", { conversationId, participantId, message: markError instanceof Error ? markError.message : String(markError) });
    });
  }

  /** The User answered a member's compaction card, and it was not compacted
   *  from it. */
  continueFromCompactionCard(conversationId: string, approval: ChatAppToolApproval, end: SelfCompactionEnd): void {
    const asked = selfCompactionResumeFrom(approval.resumeContext);
    if (!asked) return;
    const workDone = isSelfCompactionRequest(approval.request) && approval.request.workDone === true;
    const resume: SelfCompactionResume = { ...asked, since: new Date().toISOString(), ...(workDone ? { workDone: true } : {}) };
    const instructions = isSelfCompactionRequest(approval.request) ? approval.request.instructions : undefined;
    void this.continueAfterSelfCompaction(conversationId, approval.requesterParticipantId, resume, end, instructions, approval.createdAt);
  }

  /**
   * Calls a member again after the compaction it asked for ended: compacted,
   * failed, or declined on its card. Once per asking run. Not after a Stop of
   * anything of the member's since (the turn that asked, the compaction, what
   * the User sent meanwhile), not in an archived chat, and not while the app
   * quits. `cardRaisedAt` (its card answered with no compaction): a member
   * that had another turn since went on already.
   */
  async continueAfterSelfCompaction(
    conversationId: string,
    participantId: string,
    resume: SelfCompactionResume,
    end: SelfCompactionEnd,
    instructions: string | undefined,
    cardRaisedAt?: string
  ): Promise<void> {
    const runId = selfCompactionResumeRunId(resume.runId);
    if (this.selfCompactionResumeRuns.has(runId)) return;
    this.selfCompactionResumeRuns.add(runId);
    while (this.selfCompactionResumeRuns.size > 1_000) {
      this.selfCompactionResumeRuns.delete(this.selfCompactionResumeRuns.values().next().value as string);
    }
    // Known until it goes on: an asking reply still running says so as it ends.
    this.openSelfCompactionResume(conversationId, participantId, resume.runId, false);
    try {
      const ended = await this.runAfterSelfCompaction(conversationId, participantId, resume, runId, end, instructions, cardRaisedAt);
      if (ended) await this.endSelfCompaction(conversationId, participantId, resume.runId, ended);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void this.deps.debugLogs.write("chat.self-compaction.resume-error", { conversationId, participantId, askingRunId: resume.runId, message });
      // Stopped while it waited to be taken: no reply says so.
      await this.endSelfCompaction(conversationId, participantId, resume.runId, message === "Chat run cancelled." ? (this.chat.appQuit.quitting ? "interrupted" : "stopped") : "failed", message);
    }
  }

  /** The turn itself; why it did not start when it did not. */
  private async runAfterSelfCompaction(
    conversationId: string,
    participantId: string,
    resume: SelfCompactionResume,
    runId: string,
    end: SelfCompactionEnd,
    instructions: string | undefined,
    cardRaisedAt: string | undefined
  ): Promise<NonNullable<ChatSelfCompactionMark["reason"]> | undefined> {
    const progress = this.deps.onReviewProgress;
    const key = selfCompactionResumeKey(conversationId, participantId, resume.runId);
    // It said its work is done: nothing to go on with; what waits runs next.
    if (resume.workDone) {
      this.takeGoOnTurn(key)?.release();
      void this.deps.debugLogs.write("chat.self-compaction.work-done", { conversationId, participantId, askingRunId: resume.runId, end: end.kind });
      return "not-continued";
    }
    // Right behind the compaction, held since it was asked (holdGoOnTurn):
    // before the turns that waited for the member. Her next message joins it
    // as it joins a turn of her own, unless it answers another member's
    // request, as the turn it goes on from did.
    const before = this.chat.store.lastSavedSnapshots.get(conversationId)?.snapshot ?? await this.chat.store.requireChat(conversationId);
    const reservation = this.takeGoOnTurn(key)
      ?? this.chat.turnQueue.reserveParticipantTurn(conversationId, participantId, goOnTurnMode(before, participantId, resume), { priority: "next", userFirst: true });
    let handedOff = false;
    try {
      // Its place is taken only as its turn runs (runParticipantTurnSerialized
      // waits for it again): a request delivered now while it decides goes
      // first, never into a turn that has not reached the member's CLI yet,
      // nor behind the whole of it.
      await (reservation.place ?? reservation.wait)();
      await this.chat.selfCompaction.askingReplyEnded(conversationId, participantId, resume.runId);
      const ingest = await this.chat.activeRuns.withChatRunLock(conversationId, async () => {
        const conversation = await this.chat.store.requireChat(conversationId);
        // Decided on the chat as saved now, behind whatever its queue holds (a
        // stopped reply's own save).
        const begun = await this.chat.store.withChatMutation(conversation, async (): Promise<NonNullable<ChatSelfCompactionMark["reason"]> | { participant: ChatParticipant; event: ChatMessage; batch: ChatParticipantRequestBatch | undefined }> => {
          if (this.chat.appQuit.quitting) return "interrupted";
          const participant = chatParticipants(conversation).find((item) => item.id === participantId);
          // It left, or (a machine's) it moved: its new device takes its turns.
          if (!participant || conversation.metadata.archived === true || (this.chat.host.machineRuntime && !this.chat.host.runsHere(participant))) return "not-continued";
          if (this.chat.selfCompaction.selfCompactionsCancelled.has(runId) || this.memberStoppedSince(conversation, participantId, resume)) return "stopped";
          const asked = repliesOfRun(conversation, participantId, resume.runId);
          if (cardRaisedAt && conversation.messages.some((message) => message.role === "participant" && message.participantId === participantId &&
            message.createdAt > cardRaisedAt && !asked.includes(message) && message.metadata?.appMessageSource !== APP_CHAT_SEND_MESSAGE_TOOL)) {
            return "not-continued";
          }
          const trigger = conversation.messages.find((message) => message.id === resume.triggerMessageId);
          const requestMessage = selfCompactionRequestMessage(conversation, resume);
          const requestRootId = requestMessage ? participantRequestVisibleRootId(conversation.messages, requestMessage) : undefined;
          const event = createChatMessage("system", selfCompactionResumeText(participant, end, instructions), undefined, trigger
            ? {
                threadId: trigger.metadata?.threadId ?? trigger.id,
                parentMessageId: trigger.id,
                chatThreadRootId: requestRootId ?? trigger.metadata?.chatThreadRootId,
                sourceMessageId: trigger.id
              }
            : undefined);
          conversation.messages.push(event);
          this.noteSelfCompactionMark(conversationId, participantId, resume.runId, { state: "resumed" });
          conversation.updatedAt = new Date().toISOString();
          await this.chat.store.saveConversation(conversation);
          return { participant, event, batch: requestMessage?.metadata?.participantRequest };
        });
        if (typeof begun === "string") return begun;
        await this.chat.activeRuns.beginChatRun(conversation, runId, [begun.participant.id]);
        return { conversation, ...begun };
      });
      if (typeof ingest === "string") return ingest;
      this.selfCompactionResumes.delete(selfCompactionResumeKey(conversationId, participantId, resume.runId));
      const { conversation, participant, event, batch } = ingest;
      void this.deps.debugLogs.write("chat.self-compaction.resumed", { conversationId, participantId, askingRunId: resume.runId, runId, end: end.kind });
      try {
        handedOff = true;
        const messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, participant, event, runId, undefined, progress, {
          continuation: true,
          warnings: [],
          turnReservation: reservation,
          // Her message sent as this turn starts is written to the CLI after
          // it (a Claude Code member's write gate, opened as it takes its place).
          writeGateWhenPlaced: true,
          participantRequestDepth: batch ? participantRequestResumeDepth(batch, participant.id) : undefined,
          participantRequestBatchId: batch?.id,
          chainRootId: batch?.chainRootId
        });
        const participantRequestsToRun = await this.chat.store.withChatMutation(conversation, async () => {
          const toRun = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, participant, messages);
          conversation.updatedAt = new Date().toISOString();
          this.chat.store.queueSnapshot(conversation);
          return toRun;
        });
        this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, participantRequestsToRun);
        await this.chat.chatHistory.ensureHistoryFiles(conversation);
        // Stopped on the server before anyone took it: it has no reply.
        return messages.length > 0 ? undefined : "stopped";
      } catch (error) {
        emitChatRunFailure(runId, progress, error);
        throw error;
      } finally {
        await this.chat.activeRuns.endChatRun(conversation, runId);
      }
    } finally {
      if (!handedOff) reservation.release();
    }
  }

  /** Whether the User stopped the turn that asked to compact, or anything of
   *  the member's since: the work it would go on with waits for her. */
  private memberStoppedSince(conversation: Conversation, participantId: string, resume: SelfCompactionResume): boolean {
    const asked = repliesOfRun(conversation, participantId, resume.runId);
    const since = resume.since ?? asked[0]?.createdAt;
    const stoppedAt = this.memberStoppedAt.get(`${conversation.id}\u0000${participantId}`);
    if (stoppedAt !== undefined && since !== undefined && stoppedAt >= Date.parse(since)) return true;
    // A message taken back before its turn began stopped nothing.
    return conversation.messages.some((message) => message.role === "participant" && message.participantId === participantId && !isTakenBackReply(message) &&
      (message.metadata?.terminalReason === "user-stopped" || message.metadata?.terminalReason === "stop-unconfirmed") &&
      (asked.includes(message) || (since !== undefined && message.createdAt >= since)));
  }

  /** `at`: when it was stopped (a turn the server tells again keeps its time). */
  noteMemberStopped(conversationId: string, participantId: string, at = Date.now()): void {
    const key = `${conversationId}\u0000${participantId}`;
    if (!Number.isFinite(at) || at <= (this.memberStoppedAt.get(key) ?? 0)) return;
    this.memberStoppedAt.delete(key);
    this.memberStoppedAt.set(key, at);
    while (this.memberStoppedAt.size > 1_000) this.memberStoppedAt.delete(this.memberStoppedAt.keys().next().value as string);
  }
}
