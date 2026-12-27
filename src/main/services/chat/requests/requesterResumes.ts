import { randomUUID } from "node:crypto";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, Conversation } from "../../../../shared/types";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION } from "../constants";
import { chatParticipants } from "../members/identity";
import { delegationGroupResumeText, delegationTurnGroup, turnSegmentKey } from "./delegationGroups";
import {
  markParticipantRequestAutoResumeFailed, participantRequestBatchRequesterDepth, participantRequestHasUnfinishedItems,
  updateParticipantRequestBatch
} from "./requestRecords";
import { isWithdrawnItem } from "./requestAnswers";
import { deepestRequest, requestsOfTheSameReply } from "./sharedReplies";
import { createChatMessage } from "../store/messages";
import { emitChatRunFailure } from "../turns/replyMessages";
import type { ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How long a resume waits for the other requests its reply ended to be
 *  written ended (requestsOfTheSameReply): their runs look again every 2 s. */
const SHARED_REPLY_WAIT_MS = 5_000;

/** The turn that gives a requester its answers back. */
export class RequesterResumes {
  readonly participantRequestAutoResumes = new Set<string>();
  /** Requests asked to resume while a look at them was under way. */
  private readonly autoResumeRechecks = new Set<string>();
  /** Groups of the main session's tasks being resumed now, by chat and turn. */
  readonly delegationGroupResumes = new Set<string>();
  /** Requests being given back to their requester now, those that came
   *  back with another's reply (requestsOfTheSameReply) included. */
  private readonly resuming = new Set<string>();
  /** Requests that come back with one asked in a turn of their requester
   *  that still runs, by that turn: looked at again when it ends. */
  private readonly waitingForTurn = new Map<string, Map<string, () => void>>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "activeRuns" | "appQuit" | "chatHistory" | "cutMembers" | "delegation" | "host" | "participantRequests" | "pendingReplies" | "store" | "tasks"
      | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress">
  ) {}

  /** `groupCheck`: a look at the main session's tasks of one turn after
   *  their turn ended or a restart ended one of them; it goes ahead while a
   *  look at the same request is under way (the tasks' own guard, under the
   *  chat's run lock, keeps it to one resume). */
  async autoResumeParticipantRequest(
    conversationId: string,
    requestMessageId: string,
    progress?: ProgressCallback,
    options: { groupCheck?: boolean } = {}
  ): Promise<void> {
    const resumeProgress = progress ?? this.deps.onReviewProgress;
    // Quitting: the requester is resumed at the next start (its recovery,
    // requesterResumeRecoveryKey: the main session's tasks and requests made
    // with app_chat_request_participants; an inferred request is not), or
    // once the quit turns out not to happen (endQuit).
    if (this.chat.appQuit.quitting) {
      this.chat.appQuit.resumesSkippedWhileQuitting.set(requestMessageId, { conversationId, options });
      void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "quitting");
      return;
    }
    const ownsEntry = !this.participantRequestAutoResumes.has(requestMessageId);
    if (!ownsEntry && !options.groupCheck) {
      // The look under way may have read it unfinished a moment before it
      // ended: it looks again when it is done (a request that went out with
      // another ends when that one does).
      this.autoResumeRechecks.add(requestMessageId);
      void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "already-auto-resuming");
      return;
    }
    if (ownsEntry) this.participantRequestAutoResumes.add(requestMessageId);
    let backgroundStarted = false;
    let claimedGroupKey: string | undefined;
    let claimedRequestIds: string[] = [];
    // The requests that went out in one turn with this one ended with it
    // (settleRequestsAnsweredWith): their requesters are resumed too.
    let answeredWith: string[] = [];
    try {
      // Which answered tasks still stand in their board's work column is
      // the server's to say, and may take it a few seconds: read with the
      // chat's run lock let go, then everything is looked at again on the
      // chat as it is by then.
      let stillInWork: ReadonlyMap<string, string> | undefined;
      let tasksToRead: { ids: string[]; requesterId: string } | undefined;
      let waitsForEnding = false;
      let waitedForEnding = false;
      const cutNote = await this.chat.cutMembers.notesFor(conversationId);
      const look = () => this.chat.activeRuns.withChatRunLock(conversationId, async () => {
        // Read as saved: a task of the same turn that ended a moment ago
        // must be seen ended.
        await this.chat.store.waitForQueuedSave(conversationId);
        const conversation = await this.chat.store.requireChat(conversationId);
        answeredWith = conversation.messages.filter((message) => message.metadata?.participantRequest?.items
          .some((item) => item.answeredWith?.requestMessageId === requestMessageId)).map((message) => message.id);
        const requestMessage = conversation.messages.find((message) => message.id === requestMessageId);
        const batch = requestMessage?.metadata?.participantRequest;
        if (!requestMessage || !batch) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "missing-request-message-or-batch");
          return;
        }
        if (!batch.resumeRequester) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "resume-requester-false", batch);
          return;
        }
        if (batch.completedInToolCall) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "completed-in-tool-call", batch);
          return;
        }
        // Closed for its requester (the request it served ended, its run was
        // stopped, the chat archived): nobody is resumed with it.
        if (batch.requesterResumeEnded) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "requester-resume-ended", batch);
          return;
        }
        // Never resumed with these answers, now or after an unarchive: written
        // so, and a request one of them serves ends by that (settleWaitingItems)
        // instead of waiting for ever.
        if (conversation.metadata.archived === true) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "chat-archived", batch);
          await this.endResumes(conversation, delegationTurnGroup(conversation, requestMessage, batch), "archived");
          return;
        }
        if (!ownsEntry && !batch.delegation?.turnId) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "already-auto-resuming", batch);
          return;
        }
        if (this.resuming.has(requestMessageId)) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "already-auto-resuming", batch);
          return;
        }
        // The main session's tasks of one turn resume it once, when the turn
        // is over and all of them have ended; any other request on its own.
        if (batch.autoResumeMessageId) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "already-auto-resumed", batch);
          return;
        }
        let group = delegationTurnGroup(conversation, requestMessage, batch);
        const groupKey = batch.delegation?.turnId ? turnSegmentKey(conversationId, batch.delegation.turnId) : undefined;
        if (groupKey && (this.delegationGroupResumes.has(groupKey) || (group.length > 1 && group.some((entry) => entry.batch.status === "resuming_requester")))) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "already-auto-resuming", batch);
          return;
        }
        if (groupKey && this.chat.delegation.liveTurnSegments.has(groupKey)) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "delegating-turn-running", batch);
          return;
        }
        const unfinished = group.find((entry) => participantRequestHasUnfinishedItems(entry.batch));
        if (unfinished) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId,
            unfinished.message.id === requestMessageId ? "unfinished-items" : "waiting-for-tasks-of-the-same-turn", batch);
          return;
        }
        const items = group.flatMap((entry) => entry.batch.items);
        // A request made answering another goes on to that one's answer even
        // when the User denied all of it: the requester is told.
        if (items.length > 0 && items.every((item) => item.status === "denied") && !batch.servesRequestId) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "all-items-denied", batch);
          return;
        }
        // Every one of them withdrawn by the requester itself before its
        // member started on it (app_chat_change_request), or denied by the
        // User: it waits for nothing, so nothing wakes it. One that serves
        // another request still goes on to that one's answer.
        if (items.some(isWithdrawnItem) && items.every((item) => (isWithdrawnItem(item) || item.status === "denied") && !item.replyMessageId) &&
          !group.some((entry) => entry.batch.servesRequestId)) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "all-items-withdrawn", batch);
          return;
        }
        // The main session's tasks that only a restart ended
        // (markOrphanedParticipantRequestInterrupted) do not wake it. A request
        // made with app_chat_request_participants does, with the interruption:
        // its requester waits for that answer and has no other way back to it.
        // So do tasks it gave answering a request asked of it: it owes that
        // one an answer, and is told why its tasks will not give it one.
        if (batch.delegation && !group.some((entry) => entry.batch.servesRequestId) && items.length > 0 &&
          items.every((item) => item.status === "interrupted" && item.error === PARTICIPANT_REQUEST_INTERRUPTED_BEFORE_COMPLETION)) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "all-items-interrupted-before-completion", batch);
          return;
        }
        const requester = chatParticipants(conversation).find((participant) => participant.id === batch.requesterParticipantId);
        // One device resumes it: the one that wrote the request (as it ends
        // its items), wherever its requester runs now (moved to a cloud
        // machine after it asked, say), whose turn is then asked of that
        // device through the User's server (runParticipantTurnSerialized), as
        // every turn of it is. Without the server's word on who wrote it, the
        // device its requester runs on (requestRecovery takes the same rule).
        if (!requester || this.chat.host.writtenElsewhere(conversation, requestMessage)) {
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId,
            requester ? "requester-owned-elsewhere" : "requester-missing", batch);
          // Its requester left the chat: nobody is ever resumed with it. One
          // written on another device is that device's to resume or end.
          if (!requester) await this.endResumes(conversation, group, "not-made");
          return;
        }
        // The other requests of its requester the same reply answers come back with it.
        const shared = requestsOfTheSameReply(conversation, group,
          ({ message }) => !this.resuming.has(message.id) && !this.chat.host.writtenElsewhere(conversation, message),
          ({ batch: other }) => {
            const turn = other.delegation?.turnId ? turnSegmentKey(conversationId, other.delegation.turnId) : undefined;
            return turn && this.chat.delegation.liveTurnSegments.has(turn) ? turn : undefined;
          });
        if (shared.askedIn) {
          const again = () => void this.autoResumeParticipantRequest(conversationId, requestMessageId, resumeProgress, options).catch(() => undefined);
          this.waitingForTurn.set(shared.askedIn, new Map([...this.waitingForTurn.get(shared.askedIn) ?? [], [requestMessageId, again]]));
          void this.logParticipantRequestAutoResumeSkipped(conversationId, requestMessageId, "waiting-for-the-asking-turn", batch);
          return;
        }
        if (shared.ending && !waitedForEnding) {
          waitsForEnding = true;
          return undefined;
        }
        group = shared.group;
        // Not a task its member's background work still runs on (ChatTasks.backgroundWorkOn).
        const answeredTaskIds = group.flatMap((entry) => entry.batch.items.flatMap((item) =>
          item.taskId && (item.status === "answered" || item.status === "completed") && !this.chat.tasks.backgroundWorkOn(conversationId, item) ? [item.taskId] : []));
        if (answeredTaskIds.length && !stillInWork) {
          tasksToRead = { ids: answeredTaskIds, requesterId: requester.id };
          return undefined;
        }
        if (groupKey) {
          this.delegationGroupResumes.add(groupKey);
          claimedGroupKey = groupKey;
        }
        const now = new Date().toISOString();
        claimedRequestIds = group.map((entry) => entry.message.id);
        for (const entry of group) {
          this.resuming.add(entry.message.id);
          updateParticipantRequestBatch(conversation, entry.message.id, (current) => ({
            ...current,
            status: "resuming_requester",
            updatedAt: now
          }));
        }
        const first = group[0]!.message;
        const participantRequestRootId = participantRequestVisibleRootId(conversation.messages, first);
        // The line of a task's move is in this resume (taskMoveNote): no wake of its own.
        this.chat.tasks.resumeCarried(group.flatMap((entry) => entry.batch.items.flatMap((item) => item.taskId ? [item.taskId] : [])));
        const cut = cutNote(conversation, group);
        const trigger = createChatMessage(
          "system",
          // The main session's tasks always come back as a list of each task
          // and how it ended (stopped, failed, answered), one task too; so
          // does a board task given to a member already in the chat.
          [group.length > 1 || batch.delegation || batch.items.some((item) => item.taskId)
            ? delegationGroupResumeText(conversation, requester, group, stillInWork ?? new Map(), (item) => this.chat.tasks.backgroundWorkOn(conversationId, item))
            : [
                `Auto-resumed @${requester.handle} after member request.`,
                "Target replies/errors are in the transcript above. Continue from your request using the available answers and errors.",
                // A reply cut short (for a message delivered now, a Stop) may
                // hold no words at all: why it ended is said here.
                ...batch.items.filter((item) => (item.status === "interrupted" && item.error) || item.status === "denied")
                  .map((item) => `@${item.targetHandle}: ${item.error ?? "The User denied this request."}`)
              ].join("\n"), ...(cut ? [cut] : [])].join("\n"),
          undefined,
          {
            threadId: first.metadata?.threadId ?? first.id,
            parentMessageId: first.id,
            chatThreadRootId: participantRequestRootId,
            sourceMessageId: first.id,
            // Not one she declined: nobody answered there, and she is told what comes of it.
            fromMemberIds: [...new Set(group.flatMap((entry) => entry.batch.items.flatMap((item) => item.status === "denied" ? [] : [item.targetParticipantId])))]
          }
        );
        conversation.messages.push(trigger);
        const resumeRunId = randomUUID();
        await this.chat.activeRuns.beginChatRun(conversation, resumeRunId, [requester.id]);
        // The replies of the other tasks are not in the first one's thread:
        // the turn reads them as well, and what a member wrote before it went
        // on after a compaction of its own, and a reply in another request's
        // thread (it answered requests that went out together in one turn).
        const compacted = group.some((entry) => entry.batch.items.some((item) => item.earlierReplyMessageIds?.length));
        const answeredElsewhere = group.some((entry) => entry.batch.items.some((item) => item.answeredWith));
        const extraPromptContextMessageIds = group.length > 1 || compacted || answeredElsewhere
          ? group.flatMap((entry) => entry.batch.items.flatMap((item) => [...(item.earlierReplyMessageIds ?? []), ...(item.replyMessageId ? [item.replyMessageId] : [])]))
          : undefined;
        if (group.length > 1) {
          void this.deps.debugLogs.write("chat.participant-request.auto-resume.group", {
            conversationId,
            requestMessageIds: group.map((entry) => entry.message.id),
            turnId: batch.delegation?.turnId
          });
        }
        return {
          conversation,
          requestMessageIds: group.map((entry) => entry.message.id),
          batch: deepestRequest(group),
          requester,
          trigger,
          resumeRunId,
          extraPromptContextMessageIds
        };
      });
      let ingest = await look();
      for (const until = Date.now() + SHARED_REPLY_WAIT_MS; !ingest && waitsForEnding;) {
        if (this.chat.appQuit.quitting) {
          this.chat.appQuit.resumesSkippedWhileQuitting.set(requestMessageId, { conversationId, options });
          return;
        }
        waitedForEnding = Date.now() >= until;
        waitsForEnding = false;
        if (!waitedForEnding) await this.chat.store.nextChatSave(conversationId, 1_000, undefined);
        ingest = await look();
      }
      if (!ingest && tasksToRead) {
        stillInWork = await this.chat.tasks.stillInWork(conversationId, tasksToRead.requesterId, tasksToRead.ids);
        ingest = await look();
      }

      if (!ingest) {
        return;
      }
      backgroundStarted = true;
      void this.runParticipantRequestAutoResumeFlow(
        ingest.conversation,
        ingest.requestMessageIds,
        ingest.batch,
        ingest.requester,
        ingest.trigger,
        ingest.resumeRunId,
        resumeProgress,
        ingest.extraPromptContextMessageIds
      )
        .catch((error) => {
          void this.deps.debugLogs.write("chat.participant-request.auto-resume.error", {
            conversationId,
            requestMessageId,
            message: error instanceof Error ? error.message : String(error)
          });
        })
        .finally(() => {
          for (const id of claimedRequestIds) this.resuming.delete(id);
          if (ownsEntry) {
            this.participantRequestAutoResumes.delete(requestMessageId);
            this.autoResumeRechecks.delete(requestMessageId);
          }
          if (claimedGroupKey) this.delegationGroupResumes.delete(claimedGroupKey);
        });
    } finally {
      if (!backgroundStarted) {
        for (const id of claimedRequestIds) this.resuming.delete(id);
        if (ownsEntry) this.participantRequestAutoResumes.delete(requestMessageId);
        if (claimedGroupKey) this.delegationGroupResumes.delete(claimedGroupKey);
      }
      if (ownsEntry && this.autoResumeRechecks.delete(requestMessageId) && !backgroundStarted) {
        void this.autoResumeParticipantRequest(conversationId, requestMessageId, resumeProgress, options).catch(() => undefined);
      }
      for (const linked of answeredWith) {
        void this.autoResumeParticipantRequest(conversationId, linked, resumeProgress).catch(() => undefined);
      }
    }
  }

  /** Requests whose requester will never be resumed with their answers
   *  (the chat archived, the requester gone): written so on the ones this
   *  device wrote (requesterResumeEnded), so that what waits on them ends:
   *  the request one of them serves (settleWaitingItems), a member's
   *  "Waiting for …", a machine kept awake for it. The chat keeps its time. */
  private async endResumes(
    conversation: Conversation,
    entries: ReadonlyArray<{ message: ChatMessage }>,
    reason: "archived" | "not-made"
  ): Promise<void> {
    const ids = new Set(entries.map((entry) => entry.message.id));
    await this.chat.store.withChatMutation(conversation, async () => {
      const now = new Date().toISOString();
      let changed = false;
      for (const message of conversation.messages) {
        const batch = message.metadata?.participantRequest;
        if (!batch || !ids.has(message.id) || batch.requesterResumeEnded || batch.autoResumeMessageId || this.chat.host.writtenElsewhere(conversation, message)) continue;
        updateParticipantRequestBatch(conversation, message.id, (current) => ({ ...current, requesterResumeEnded: { reason, at: now }, updatedAt: now }));
        changed = true;
      }
      if (changed) this.chat.store.queueSnapshot(conversation);
    });
  }

  private async logParticipantRequestAutoResumeSkipped(
    conversationId: string,
    requestMessageId: string,
    reason: string,
    batch?: ChatParticipantRequestBatch
  ): Promise<void> {
    await this.deps.debugLogs.write("chat.participant-request.auto-resume.skipped", {
      conversationId,
      requestMessageId,
      batchId: batch?.id,
      reason
    });
  }

  private async runParticipantRequestAutoResumeFlow(
    conversation: Conversation,
    requestMessageIds: readonly string[],
    batch: ChatParticipantRequestBatch,
    requester: ChatParticipant,
    trigger: ChatMessage,
    resumeRunId: string,
    progress?: ProgressCallback,
    extraPromptContextMessageIds?: readonly string[]
  ): Promise<void> {
    try {
      const messages = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, requester, trigger, resumeRunId, undefined, progress, {
        continuation: true,
        warnings: [],
        participantRequestDepth: participantRequestBatchRequesterDepth(batch),
        participantRequestBatchId: batch.id,
        chainRootId: batch.chainRootId,
        ...(extraPromptContextMessageIds?.length ? { extraPromptContextMessageIds } : {})
      });
      const participantRequestsToRun = await this.chat.store.withChatMutation(conversation, async () => {
        const toRun = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, requester, messages);
        for (const requestMessageId of requestMessageIds) {
          updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({
            ...current,
            status: "completed",
            autoResumeMessageId: messages[0]?.id,
            updatedAt: new Date().toISOString()
          }));
        }
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        return toRun;
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, participantRequestsToRun);
      await this.chat.chatHistory.ensureHistoryFiles(conversation);
    } catch (error) {
      for (const requestMessageId of requestMessageIds) {
        markParticipantRequestAutoResumeFailed(conversation, requestMessageId, error);
      }
      emitChatRunFailure(resumeRunId, progress, error);
      throw error;
    } finally {
      await this.chat.activeRuns.endChatRun(conversation, resumeRunId);
    }
  }

  /** The main session's turn that gave tasks is over: once all of them have
   *  ended it is resumed now, with every answer (autoResumeParticipantRequest
   *  waits for the rest otherwise). So is a request that waited to come back
   *  with one asked in that turn. */
  resumeDelegationsOfEndedTurn(liveTurnKey: string): void {
    const waiting = this.waitingForTurn.get(liveTurnKey);
    this.waitingForTurn.delete(liveTurnKey);
    for (const lookAgain of waiting?.values() ?? []) lookAgain();
    const delegating = this.chat.delegation.delegatingTurns.get(liveTurnKey);
    if (!delegating) return;
    this.chat.delegation.delegatingTurns.delete(liveTurnKey);
    void this.autoResumeParticipantRequest(delegating.conversationId, delegating.requestMessageId, this.deps.onReviewProgress, { groupCheck: true }).catch((error) => {
      void this.deps.debugLogs.write("chat.participant-request.auto-resume.error", {
        conversationId: delegating.conversationId,
        requestMessageId: delegating.requestMessageId,
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }
}
