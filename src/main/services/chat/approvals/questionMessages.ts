import { randomUUID } from "node:crypto";
import type {
  ArtifactSummary, ChatAppToolApproval, ChatMessage, ChatParticipant, ChatUserQuestionAnswers, ChatUserQuestionRequest, ChatUserQuestionSet, Conversation,
  RespondToChatAppToolApprovalRequest
} from "../../../../shared/types";
import { APP_CHAT_ASK_USER_TOOL, APP_TOOL_PERMISSION_TOOL } from "../../../../shared/appMcpToolContracts";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import {
  answersAttached, appUserQuestionFromToolInput, chatUserQuestionSet, keepsWorking, keptUserQuestionAnswers, normalizeUserQuestionAnswers, questionAnsweredAsMessage,
  userQuestionAnswersSummary, userQuestionAnswerText, userQuestionSummary
} from "../../../../shared/userQuestions";
import { asRecord } from "../../../../shared/stableJson";
import { proposalFromInput, taskBlockOf } from "../../../../shared/taskCards";
import { CODEX_APPROVAL_TOOL_NAME } from "../../codexApprovals";
import { QUESTION_CLOSED_ON_ARCHIVE, chatAppToolApprovals, newAppToolApproval, upsertAppToolApproval } from "./approvalRecords";
import { signedPaperAnswered, signedPaperQuestion, SIGNED_PAPER_ASKED, SIGNED_PAPER_ASKS_ALREADY } from "./signedPaperQuestion";
import { asksWithPictures } from "../attachments/optionPictures";
import { chatParticipants } from "../members/identity";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor, ChatApprovalExecutionGuard, ProgressCallback } from "../types";
import type { ParticipantRunResult } from "../../providers";
import { ANSWER_DID_NOT_REACH, toolPermissionDecisionForApproval } from "./toolPermissionRules";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How long her message waits for the User's server to take the decline of a
 *  question its member's turn waits on: past it her message goes on, and the
 *  decline stays asked there (as a request delivered now does). */
const DECLINE_SERVER_WAIT_MS = 10_000;

/**
 * Question cards whose answer goes to the member as its next message: the
 * app's own question tool (app_chat_ask_user), for a member whose CLI has
 * none in this run, and Antigravity's ask_question, after which agy ends
 * its turn (the User, 2026-12-01). The card is the same question card the
 * CLIs' own tools raise; only how the answer reaches the member differs.
 *
 * Also the User's message to a member whose question waits (any CLI): the
 * question is declined, as the CLI's Esc declines it, and her message goes
 * to the member (the User, 2026-12-01).
 */
export class QuestionMessages {
  constructor(
    private readonly chat: Pick<
      ChatModules,
      | "accord" | "activeRuns" | "approvalDecisions" | "choiceAnswers" | "codexApprovals" | "deletion" | "host" | "members" | "optionPictures" | "paperFiles"
      | "promptSuggestions" | "serverCards" | "serverLink" | "store" | "toolPermissions"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress" | "storage">
  ) {}

  /** Answers recorded for calls by this run of the app: their calls may
   *  still take them. One recorded before this start (questionUndeliveredAt
   *  on a card not named here) can no longer be: its call ended with the app.
   *  Kept by id, not by time, so a clock set back never takes one for the
   *  other. */
  private readonly answersRecordedHere = new Set<string>();

  /** Her answer is being recorded for the call waiting on this card. */
  noteAnswerRecorded(approvalId: string): void {
    this.answersRecordedHere.add(approvalId);
  }

  /** The call ended without taking her answer, and its close sent it on
   *  (or failed to: then the next read of the chat sends it). */
  noteCallEnded(approvalId: string): void {
    this.answersRecordedHere.delete(approvalId);
  }

  /** app_chat_ask_user: raises the card and returns at once. */
  async askUserFromTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    const request = asRecord(rawRequest) ?? {};
    try {
      return await this.chat.optionPictures.taken(actor, request.questions, (questions) => this.ask(actor, questions === undefined ? rawRequest : { ...request, questions }));
    } catch (error) {
      return { ok: false, status: "invalid_request", error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async ask(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    const proposes = asRecord(rawRequest)?.proposal !== undefined;
    // A CLI's own question holds its turn: this one its member works on without, whatever its CLI.
    const aboutSignedPaper = !proposes && asRecord(rawRequest)?.signedPaperChanges === true;
    // Nor does a CLI's own tool take a picture (the User signed the card with pictures on 2027-01-01).
    const byPictures = !proposes && asksWithPictures(asRecord(rawRequest)?.questions);
    if (!proposes && !aboutSignedPaper && !byPictures && !hasChatAppToolCapability(actor.capabilities, "questions.ask")) {
      return { ok: false, status: "rejected", error: "Your CLI asks User with its own question tool here; use it instead. This tool takes from you a question whose options she has to see to choose, each with its picture (picture of an option), a proposal with buttons (proposal), and the one question about changes of a paper she signed (signedPaperChanges)." };
    }
    let set: ChatUserQuestionSet;
    try {
      set = asRecord(rawRequest)?.signedPaperChanges === true ? await this.signedPaperSet(actor, rawRequest) : askedSet(rawRequest);
    } catch (error) {
      return { ok: false, status: "invalid_request", error: error instanceof Error ? error.message : String(error) };
    }
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    if (aboutSignedPaper && chatAppToolApprovals(conversation).some((one) => one.status === "pending" && one.requesterParticipantId === actor.participantId && keepsWorking(one))) {
      return { ok: false, status: "rejected", error: SIGNED_PAPER_ASKS_ALREADY };
    }
    const approval = await this.raise(conversation, actor.participantId, set, "app", {
      runId: actor.runId, triggerMessageId: actor.triggerMessageId, participantRequestBatchId: actor.participantRequestBatchId
    });
    if (!approval) return { ok: false, status: "rejected", error: "You are no longer in this chat." };
    return {
      ok: true,
      status: "asked",
      approvalId: approval.id,
      next: proposes
        ? "User has your proposal on a card. End your turn now: her answer comes as your next message, and if she writes to you instead, the card closes: do not propose the same again."
        : aboutSignedPaper
          ? SIGNED_PAPER_ASKED
          : "User has your questions on a card. End your turn now: her answers come as your next message."
    };
  }

  /** The question about a signed paper, which it names: this device's copy of the chat's papers says which ones she signed. */
  private async signedPaperSet(actor: ChatAppMcpActor, rawRequest: unknown): Promise<ChatUserQuestionSet> {
    const { conversationId } = actor;
    const member = await this.chat.accord.artifactActorMember(actor);
    const { papers } = this.chat.paperFiles;
    const inChat = async (): Promise<ArtifactSummary[]> => {
      const listed = await papers?.list(member, conversationId);
      return listed?.ok ? listed.value : [];
    };
    const held = await inChat();
    const given = asRecord(rawRequest)?.artifactId;
    // Signed a moment ago on another device: its member is told at once, and this copy may not have the signature yet.
    const unsigned = held.find(({ id, paper }) => id === given && !paper?.signedByUser);
    if (!unsigned) return signedPaperQuestion(rawRequest, held, member);
    await papers?.refresh(conversationId, unsigned.id).catch(() => undefined);
    return signedPaperQuestion(rawRequest, await inChat(), member);
  }

  /** A turn that ended on Antigravity's ask_question, left pending when agy
   *  ended its turn: the same card, answered with agy's next prompt (the
   *  User, 2026-12-01). */
  afterTurn(conversation: Conversation, participantId: string, result: Pick<ParticipantRunResult, "askedUserQuestion">, runId: string, triggerMessageId: string): void {
    const asked = result.askedUserQuestion;
    if (!asked) return;
    void this.raise(conversation, participantId, asked.userQuestion, "antigravity", { runId, triggerMessageId }, asked.toolCallId).catch((error) => {
      void this.deps.debugLogs.write("chat.question-message.raise-error", {
        conversationId: conversation.id, participantId, runId, message: error instanceof Error ? error.message : String(error)
      });
    });
  }

  private async raise(
    conversation: Conversation,
    participantId: string,
    set: ChatUserQuestionSet,
    via: ChatUserQuestionRequest["via"],
    context: { runId?: string; triggerMessageId?: string; participantRequestBatchId?: string },
    toolCallId?: string
  ): Promise<ChatAppToolApproval | undefined> {
    return this.chat.store.withChatMutation(conversation, async () => {
      const requester = chatParticipants(conversation).find((participant) => participant.id === participantId);
      if (!requester) return undefined;
      const request: ChatUserQuestionRequest = { kind: "userQuestion", userQuestion: set, via, ...(toolCallId ? { toolCallId } : {}) };
      const summary = userQuestionSummary(set);
      const approval = newAppToolApproval(conversation, requester, APP_CHAT_ASK_USER_TOOL, "questions.ask", request, summary, "pending");
      if (context.runId && context.triggerMessageId) {
        approval.resumeContext = {
          runId: context.runId,
          triggerMessageId: context.triggerMessageId,
          ...(context.participantRequestBatchId ? { participantRequestBatchId: context.participantRequestBatchId } : {})
        };
      }
      upsertAppToolApproval(conversation, approval);
      conversation.messages.push(createChatMessage("system", `@${requester.handle} asks: ${summary}`, undefined, { threadId: "system" }));
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      void this.deps.debugLogs.write("chat.question-message.asked", {
        conversationId: conversation.id, participantId, approvalId: approval.id, via, questions: set.questions.length
      });
      return approval;
    });
  }

  /** Her answer (or Cancel) to such a card: the answer goes to the member as
   *  its next message, which runs its turn; a Cancel sends nothing, as a
   *  choice's Cancel. */
  async respond(
    request: RespondToChatAppToolApprovalRequest,
    progress?: ProgressCallback,
    execution?: ChatApprovalExecutionGuard,
    /** False when a call's own path sent it here: it is not sent back. */
    handOver = true
  ): Promise<Conversation | undefined> {
    const conversation = await this.deps.storage.getConversation(request.conversationId);
    if (!conversation || conversation.kind !== "chat") return conversation;
    const runId = randomUUID();
    let toCall = false;
    let settledCard: ChatAppToolApproval | undefined;
    const started = await this.chat.activeRuns.withChatRunLock(conversation.id, () => this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === request.approvalId);
      const set = approval ? chatUserQuestionSet(approval.request) : undefined;
      // The app's tool's and Antigravity's cards, and a CLI's question its
      // turn no longer waits on (the caller routes only those here).
      if (!approval || !set) throw new Error("App tool approval request was not found.");
      if (approval.status !== "pending") throw new Error("App tool approval request has already been answered.");
      // Its call asked it again after her answer was routed here: the
      // answer goes into that call (the router sends it there now).
      if (handOver && !approval.questionDetachedAt && this.callWaits(approval)) {
        toCall = true;
        return undefined;
      }
      const requester = chatParticipants(conversation).find((participant) => participant.id === approval.requesterParticipantId);
      if (request.approve && !request.questionAnswers) throw new Error("Update the phone app to answer this question.");
      const answers = request.approve ? normalizeUserQuestionAnswers(set, request.questionAnswers) : undefined;
      if (answers && !requester) throw new Error(`@${approval.requesterHandle} is no longer in this chat: its question can only be cancelled.`);
      if (answers && conversation.metadata.archived === true) throw new Error("Unarchive the chat before starting a member.");
      await execution?.beforeApply(approval);
      const now = new Date().toISOString();
      const by = request.answeredBy;
      const byPrefix = by ? `@${by.handle} (the chat's main session): ` : "";
      const { error: _earlier, ...open } = approval;
      const decided: ChatAppToolApproval = {
        ...open,
        // A CLI's question settled here was settled with no call waiting on
        // it: its call asking again is told so (toolPermissionDecisionForApproval).
        ...(approval.toolName !== APP_CHAT_ASK_USER_TOOL ? { questionDetachedAt: approval.questionDetachedAt ?? now } : {}),
        status: answers ? "approved" : "denied",
        ...(answers ? { approvalScope: "once" as const, questionAnswers: keptUserQuestionAnswers(set, answers) } : {}),
        ...(request.declinedByMessageId ? { declinedByMessageId: request.declinedByMessageId } : {}),
        ...(by ? { answeredBy: by } : {}),
        updatedAt: now
      };
      upsertAppToolApproval(conversation, decided);
      settledCard = decided;
      conversation.messages.push(createChatMessage("system", answers
        ? `${byPrefix}Answered @${approval.requesterHandle}: ${userQuestionAnswersSummary(set, decided.questionAnswers)}.`
        : request.declinedByMessageId ? `Declined @${approval.requesterHandle}'s question: User wrote to it instead.` : `${byPrefix}Declined @${approval.requesterHandle}'s question.`,
      undefined, { threadId: "system" }));
      const answer = answers && requester ? this.answerMessage(conversation, decided, set, requester, runId) : undefined;
      conversation.updatedAt = now;
      try {
        await this.chat.store.saveConversation(conversation);
      } catch (error) {
        if (answer) this.chat.activeRuns.forgetActiveChatRun(conversation.id, runId);
        throw error;
      }
      return answer && requester ? { requester, answer } : undefined;
    }));
    if (toCall) return this.chat.approvalDecisions.respondToAppToolApproval(request, progress, execution);
    // A call that asked it again after it was settled here hears so (her
    // answer comes as its next message), and never waits on it.
    if (settledCard?.toolName === APP_TOOL_PERMISSION_TOOL) {
      const told = toolPermissionDecisionForApproval(settledCard);
      if (told) this.chat.toolPermissions.resolveToolPermissionApproval(settledCard.id, told);
    }
    if (started) this.runAnswerTurn(conversation, started.requester, started.answer, runId, progress);
    return conversation;
  }

  /**
   * Her answer recorded for a call that ended before it got it (its turn
   * stopped, its time ran out, its CLI dropped it, or Codex could not
   * receive it at that moment): it goes to the member as a message, as to a
   * question no call waits on. Run inside the caller's chat mutation, under
   * the chat's run lock (it starts a turn), so finding it, marking the card
   * (a call asking it again then hears it comes as a message) and writing
   * the message are one save.
   * Where it cannot go (the chat archived, the member gone) the chat says so.
   * Returns the turn to run once saved (runAnswerTurn).
   */
  private sendOnMissedAnswer(conversation: Conversation, approval: ChatAppToolApproval, set: ChatUserQuestionSet, runId: string, now: string): AnswerTurn | undefined {
    const approvalId = approval.id;
    const requester = chatParticipants(conversation).find((participant) => participant.id === approval.requesterParticipantId);
    const archived = conversation.metadata.archived === true;
    if (!requester || archived) {
      const undelivered = `${ANSWER_DID_NOT_REACH} @${approval.requesterHandle}: ${archived ? "the chat was archived" : "it is no longer in this chat"}.`;
      const { questionUndeliveredAt: _untaken, ...kept } = approval;
      upsertAppToolApproval(conversation, { ...kept, questionDetachedAt: now, error: undelivered, updatedAt: now });
      conversation.messages.push(createChatMessage("system", undelivered, undefined, { threadId: "system" }));
      void this.deps.debugLogs.write("chat.question-message.forwarded", { conversationId: conversation.id, approvalId, sent: false });
      return undefined;
    }
    const { error: _earlier, questionUndeliveredAt: _untaken, ...open } = approval;
    // A secret answer is never kept, so a message cannot carry it: the card says so.
    const secret = Object.values(approval.questionAnswers ?? {}).some((answer) => answer.hidden);
    const sent = { ...open, questionDetachedAt: now, updatedAt: now,
      ...(secret ? { error: `Your secret answer did not reach @${approval.requesterHandle}: a message never carries a secret.` } : {}) };
    upsertAppToolApproval(conversation, sent);
    void this.deps.debugLogs.write("chat.question-message.forwarded", { conversationId: conversation.id, approvalId, sent: true });
    return { requester, answer: this.answerMessage(conversation, sent, set, requester, runId), runId };
  }

  /** sendOnMissedAnswer and its save, inside the caller's chat mutation: a
   *  turn it claimed is let go when the save fails, as a choice's is. */
  async saveMissedAnswer(conversation: Conversation, approvalId: string, now: string): Promise<AnswerTurn | undefined> {
    const card = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
    const set = card ? chatUserQuestionSet(card.request) : undefined;
    if (!card || !set || !answerTheCallMissed(card)) return undefined;
    const turn = this.sendOnMissedAnswer(conversation, card, set, randomUUID(), now);
    conversation.updatedAt = now;
    try {
      await this.chat.store.saveConversation(conversation);
    } catch (error) {
      if (turn) this.chat.activeRuns.forgetActiveChatRun(conversation.id, turn.runId);
      throw error;
    }
    return turn;
  }

  /** saveMissedAnswer in a save of its own (Codex's answer it could not
   *  receive), then the member's turn. */
  async forwardAnswer(conversationId: string, approvalId: string, progress?: ProgressCallback): Promise<void> {
    let conversation: Conversation | undefined;
    let turn: AnswerTurn | undefined;
    try {
      // Never into a chat she deleted.
      if (this.chat.deletion.deletedConversationIds.has(conversationId) || await this.deps.storage.conversationTombstones?.().isDeleted(conversationId)) return;
      conversation = await this.deps.storage.getConversation(conversationId);
      if (!conversation || conversation.kind !== "chat") return;
      const read = conversation;
      turn = await this.chat.activeRuns.withChatRunLock(conversationId, () => this.chat.store.withChatMutation(read,
        () => this.saveMissedAnswer(read, approvalId, new Date().toISOString())));
    } catch (error) {
      void this.deps.debugLogs.write("chat.question-message.forward-error", {
        conversationId, approvalId, message: error instanceof Error ? error.message : String(error)
      });
      return;
    }
    if (turn) this.runAnswerTurn(conversation, turn.requester, turn.answer, turn.runId, progress);
  }

  /** Her answer was taken by the call that waited on it: the card no longer
   *  marks it as not taken (questionUndeliveredAt). Run after the call got
   *  it, so a quit in between sends it again as a message rather than
   *  losing it. */
  async noteAnswerTaken(conversationId: string, approvalId: string): Promise<void> {
    try {
      const conversation = await this.deps.storage.getConversation(conversationId);
      if (!conversation || conversation.kind !== "chat") return;
      await this.chat.store.withChatMutation(conversation, async () => {
        const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
        if (!approval?.questionUndeliveredAt) return;
        const { questionUndeliveredAt: _taken, ...taken } = approval;
        // Later than the copy a turn may hold, so that copy never puts it back.
        upsertAppToolApproval(conversation, { ...taken, updatedAt: laterThan(approval.updatedAt) });
        await this.chat.store.saveConversation(conversation);
      });
      this.answersRecordedHere.delete(approvalId);
    } catch (error) {
      // Left marked: at the next start her answer goes again as a message,
      // which the member may get twice, rather than never.
      void this.deps.debugLogs.write("chat.question.taken-mark-failed", {
        conversationId, approvalId, message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  /**
   * At a start of this device (its first read of a chat): her answers
   * recorded for its members' calls that ended with the app before taking
   * them (questionUndeliveredAt from before this start) go to the members as
   * messages, once each (forwardAnswer marks the card in the same save).
   */
  resendUndeliveredAnswers(conversation: Conversation): void {
    for (const approval of chatAppToolApprovals(conversation)) {
      if (!approval.questionUndeliveredAt || this.answersRecordedHere.has(approval.id) || !answerTheCallMissed(approval) ||
        !this.ownsAnswer(conversation, approval)) continue;
      void this.forwardAnswer(conversation.id, approval.id);
    }
  }

  /** resendUndeliveredAnswers over every chat holding such an answer, once
   *  at a start of the computer, linked to the User's server or not. */
  async resendUndeliveredAnswersAtStart(): Promise<void> {
    try {
      for (const conversationId of await this.deps.storage.conversationIdsWithUndeliveredAnswers()) {
        const conversation = await this.deps.storage.getConversation(conversationId);
        if (conversation?.kind === "chat") this.resendUndeliveredAnswers(conversation);
      }
    } catch (error) {
      void this.deps.debugLogs.write("chat.question-message.resend-error", { message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** This device's member's question; one whose member was removed is the
   *  device's it was raised on (the computer when no machine is named). */
  private ownsAnswer(conversation: Conversation, approval: ChatAppToolApproval): boolean {
    if (approval.homeMachineId) return approval.homeMachineId === this.chat.host.hostMachineId;
    const requester = chatParticipants(conversation).find((participant) => participant.id === approval.requesterParticipantId);
    return requester ? this.chat.host.ownsParticipant(requester) : !this.chat.host.machineRuntime;
  }

  /** Her answers as the member's next message, in the thread it asked in,
   *  as a choice's answer is: hidden there, the card shows what she
   *  answered. Its turn is claimed here; runAnswerTurn runs it. */
  private answerMessage(conversation: Conversation, approval: ChatAppToolApproval, set: ChatUserQuestionSet, requester: ChatParticipant, runId: string): ChatMessage {
    const trigger = conversation.messages.find((message) => message.id === approval.resumeContext?.triggerMessageId);
    const answer = createChatMessage("user", userQuestionAnswerMessage(set, approval.questionAnswers ?? {}, approval.answeredBy?.handle), undefined, {
      threadId: trigger?.metadata?.threadId ?? trigger?.id ?? "main",
      ...(trigger ? { parentMessageId: trigger.id, sourceMessageId: trigger.id } : {}),
      ...(trigger?.metadata?.chatThreadRootId ? { chatThreadRootId: trigger.metadata.chatThreadRootId } : {}),
      ...answersAttached(approval.questionAnswers),
      hiddenFromTimeline: true
    });
    conversation.messages.push(answer);
    this.chat.promptSuggestions.suggestions.userMessageSent(conversation.id);
    this.chat.activeRuns.rememberActiveChatRun(conversation.id, runId);
    this.chat.members.claimMembersForRun(conversation.id, runId, [requester.id]);
    conversation.metadata = this.chat.activeRuns.metadataWithLiveRunState(conversation.id, { ...conversation.metadata, runId }, undefined, runId);
    return answer;
  }

  runAnswerTurn(conversation: Conversation, requester: ChatParticipant, answer: ChatMessage, runId: string, progress?: ProgressCallback): void {
    const warnings: string[] = [];
    void this.chat.choiceAnswers.runChoiceResponseFlow(conversation, requester, answer, runId, undefined, progress ?? this.deps.onReviewProgress, warnings)
      .catch((error) => {
        void this.deps.debugLogs.write("chat.question-message.turn-error", {
          conversationId: conversation.id, runId, message: error instanceof Error ? error.message : String(error)
        });
      })
      .finally(async () => {
        if (warnings.length > 0) await this.chat.store.appendConversationWarnings(conversation, warnings);
      });
  }

  /** Whether a CLI's call waits on this question card now. */
  private callWaits(approval: ChatAppToolApproval): boolean {
    if (approval.toolName === APP_TOOL_PERMISSION_TOOL) return this.chat.toolPermissions.callWaitsOn(approval.id);
    return approval.toolName === CODEX_APPROVAL_TOOL_NAME && this.chat.codexApprovals.callWaitsOn(approval);
  }

  /** The chat was archived: its questions answered as a message close, as
   *  its members' other waiting cards do (a question a turn waits on closes
   *  with the turn's Stop). */
  async closeOnArchive(conversationId: string): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation) return;
    await this.chat.store.saveChatChange(conversation, () => {
      const now = new Date().toISOString();
      for (const approval of chatAppToolApprovals(conversation)) {
        // One that blocks a task the server closes itself (hub/taskChats).
        if (approval.status !== "pending" || !questionAnsweredAsMessage(approval) || taskBlockOf(approval) ||
          (approval.homeMachineId && approval.homeMachineId !== this.chat.host.hostMachineId)) continue;
        upsertAppToolApproval(conversation, { ...approval, status: "cancelled", error: QUESTION_CLOSED_ON_ARCHIVE, updatedAt: now });
      }
    }).catch((error) => {
      void this.deps.debugLogs.write("chat.question-message.archive-close-error", {
        conversationId, message: error instanceof Error ? error.message : String(error)
      });
    });
  }

  /**
   * The User wrote to a member whose question waits (`messageId`, the turn
   * `runId` it starts): each such question of that member is declined, as
   * the CLI's Esc declines it, and her message goes to it. A question the
   * member's turn waits on is declined through the User's server, where the
   * first answer counts (hers on the phone, say); a question answered as the
   * next message is closed, her message being that message. One that blocks
   * a task, or that its member works on without, stays until it is answered
   * (the User, 2026-12-26): it folds.
   */
  async declineForMessage(conversationId: string, participant: ChatParticipant, messageId: string, runId: string): Promise<number> {
    if (!this.chat.host.runsHere(participant)) return 0;
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation) return 0;
    const cards = chatAppToolApprovals(conversation).filter((approval) => approval.status === "pending" && !approval.machineDecisionPending &&
      approval.requesterParticipantId === participant.id && approval.resumeContext?.runId !== runId && chatUserQuestionSet(approval.request) !== undefined && !keepsWorking(approval) && !taskBlockOf(approval) &&
      (approval.toolName === APP_TOOL_PERMISSION_TOOL || approval.toolName === CODEX_APPROVAL_TOOL_NAME || approval.toolName === APP_CHAT_ASK_USER_TOOL) &&
      (!approval.homeMachineId || approval.homeMachineId === this.chat.host.hostMachineId));
    let declined = 0;
    for (const approval of cards) {
      const decline = { conversationId, approvalId: approval.id, approve: false, declinedByMessageId: messageId };
      const onServer = Boolean(this.chat.serverLink.current) && this.chat.serverCards.book.known(approval.id) !== undefined;
      let timer: NodeJS.Timeout | undefined;
      try {
        if (!onServer) {
          await this.chat.approvalDecisions.respondToAppToolApproval(decline);
        } else {
          const answered = this.chat.approvalDecisions.answerAppToolApprovalCard(decline).then(() => true);
          const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), DECLINE_SERVER_WAIT_MS); timer.unref?.(); });
          if (!await Promise.race([answered, late])) {
            answered.catch(() => undefined);
            void this.deps.debugLogs.write("chat.question.decline-late", { conversationId, participantId: participant.id, approvalId: approval.id });
            continue;
          }
        }
        declined += 1;
      } catch (error) {
        // Answered meanwhile (by her first, or its call ended): it stands.
        void this.deps.debugLogs.write("chat.question.decline-failed", {
          conversationId, participantId: participant.id, approvalId: approval.id, onServer, message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (cards.length > 0) {
      void this.deps.debugLogs.write("chat.question.declined-for-message", { conversationId, participantId: participant.id, messageId, cards: cards.length, declined });
    }
    return declined;
  }
}

/** What an app_chat_ask_user call asks, but for the question about a signed
 *  paper (signedPaperSet): a proposal with buttons, or one to four questions.
 *  Throws with what is wrong with it. */
function askedSet(raw: unknown): ChatUserQuestionSet {
  const proposal = asRecord(raw)?.proposal;
  if (proposal !== undefined) return proposalFromInput(asRecord(proposal) ?? {}, "The proposal", false);
  const set = appUserQuestionFromToolInput(raw);
  if (set.questions.length > 4) throw new Error("Ask at most four questions at once.");
  return set;
}

/** Now, or just after `stamp` when the clock is behind it. */
function laterThan(stamp: string): string {
  const before = Date.parse(stamp);
  return new Date(Number.isFinite(before) ? Math.max(Date.now(), before + 1) : Date.now()).toISOString();
}

/** A member's turn its answer message starts, once saved. */
export interface AnswerTurn {
  requester: ChatParticipant;
  answer: ChatMessage;
  runId: string;
}

/** Her answer to a CLI's question, recorded for its call, which ended
 *  without taking it (questionUndeliveredAt; not yet sent on as a message:
 *  questionDetachedAt). */
export function answerTheCallMissed(approval: ChatAppToolApproval): boolean {
  return approval.status === "approved" && Boolean(approval.questionUndeliveredAt) && !approval.questionDetachedAt && Boolean(approval.questionAnswers) &&
    approval.toolName !== APP_CHAT_ASK_USER_TOOL && chatUserQuestionSet(approval.request) !== undefined;
}

/** Her answers, as the member reads them in its next message. */
export function userQuestionAnswerMessage(set: ChatUserQuestionSet, answers: ChatUserQuestionAnswers, mainSessionHandle?: string): string {
  const who = mainSessionHandle ? `@${mainSessionHandle} (the chat's main session) answered` : "User answered";
  const lines = set.questions
    .filter((question) => answers[question.id])
    .map((question) => `- ${question.question}\n  ${userQuestionAnswerText(answers[question.id])}`);
  const unanswered = set.questions.filter((question) => !answers[question.id]).map((question) => `- ${question.question}`);
  // A secret answer is never kept in the chat, so it is not passed on.
  const hidden = Object.values(answers).some((answer) => answer.hidden);
  return [
    `${who} your ${set.proposal ? "proposal" : "questions"}:`,
    ...lines,
    ...(unanswered.length > 0 ? ["Not answered:", ...unanswered] : []),
    ...(set.keepsWorking ? [signedPaperAnswered(answers)] : []),
    ...(hidden ? ["A secret answer was given but is not passed on in a message: if you need it, ask User for it again with your own question tool."] : [])
  ].join("\n");
}
