import { randomUUID } from "node:crypto";
import type { ChatAppToolApproval, ChatApprovalAnsweredBy, ChatMessage, ChatParticipant, ChatParticipantRequestBatch, Conversation } from "../../../../shared/types";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { isMainSessionParticipant, mainSessionParticipantId } from "../../../../shared/mainSession";
import {
  isMemberCliApproval, memberApprovalAnswer, memberApprovalChoices, memberApprovalDeclineChoice, type MemberApprovalChoice
} from "../../../../shared/memberApprovalChoices";
import { chatUserQuestionSet, normalizeUserQuestionAnswers } from "../../../../shared/userQuestions";
import type { ChatUserQuestionAnswers, ChatUserQuestionSet } from "../../../../shared/types";
import { chatAppToolApprovals } from "./approvalRecords";
import { chatParticipants } from "../members/identity";
import { createChatMessage } from "../store/messages";
import { emitChatRunFailure } from "../turns/replyMessages";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How far up a chain of requests a card is traced to the main session's task. */
const MAX_CHAIN_STEPS = 8;
/** How long a request delivered now waits for the User's server to take its
 *  "No" to the card: past it the request goes its own way, and the "No"
 *  stays asked there, applied if nobody answered first. */
const DECLINE_SERVER_WAIT_MS = 10_000;

/**
 * The chat's main session and its members' approval cards (the User,
 * 2026-11-30: «я вообще с этими сессиями не собираюсь взаимодействовать»,
 * «она должна иметь возможность их решать»):
 * - it answers a card a member's CLI raised with the card's own choices
 *   (app_chat_answer_approval), through the User's server as her answer goes,
 *   so whoever answers first wins and the card says who answered;
 * - it is woken when a member doing its task (directly or through another
 *   member) waits on such a card, on the device it runs on;
 * - a request of its delivered now to a member whose turn waits on such a
 *   card answers it "No, and tell it what to do differently" first.
 * When and what it approves is between the User and it: the app adds no rule.
 */
export class MainApprovals {
  /** Cards the main session was woken for by this run of the app (a line in
   *  the chat says so across restarts), with their chat. */
  private readonly woken = new Map<string, string>();
  /** Cards found not to come from a task of the main session, with their
   *  chat and how many messages it had then: looked at again only when one
   *  is added (a streaming save changes none), so a long-waiting card of a
   *  member the User asked herself costs no scan of the chat on every save.
   *  Both forget a card once it no longer waits. */
  private readonly notForMain = new Map<string, { conversationId: string; messages: number }>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      "activeRuns" | "appQuit" | "approvalDecisions" | "host" | "participantRequests" | "pendingReplies" | "serverCards" | "serverLink" | "store" | "turnQueue"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress">
  ) {}

  async answerMemberApprovalFromTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const caller = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!caller) return refused("rejected", "The requesting member is no longer in this chat.");
    if (!hasChatAppToolCapability(actor.capabilities, "participants.control") || !isMainSessionParticipant(conversation.metadata, caller.id)) {
      return refused("rejected", "Only the chat's main session answers members' approval cards.");
    }
    const record = rawRequest && typeof rawRequest === "object" && !Array.isArray(rawRequest) ? rawRequest as Record<string, unknown> : {};
    const approvalId = typeof record.approvalId === "string" ? record.approvalId.trim() : "";
    const choiceId = typeof record.choice === "string" ? record.choice.trim() : "";
    const feedback = typeof record.feedback === "string" ? record.feedback : undefined;
    if (!approvalId || !choiceId) return refused("invalid_request", "approvalId and choice are required.");
    const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
    if (!approval) return refused("not_found", "There is no such card in this chat.");
    if (!isMemberCliApproval(approval)) {
      return refused("rejected", "This card is the app's own (rights, members, a scheduled task, a sign-in), not one a member's CLI raised: User answers it.");
    }
    if (approval.requesterParticipantId === caller.id) return refused("rejected", "Your own cards are User's to answer.");
    if (approval.status !== "pending" || approval.machineDecisionPending) {
      const state = approval.status === "pending" ? "answered already and being applied" : `${approval.status} already`;
      return refused("already_answered", `This card is ${state}${approval.answeredBy ? ` (by @${approval.answeredBy.handle})` : ""}.`);
    }
    const choices = memberApprovalChoices(approval) ?? [];
    const choice = choices.find((item) => item.id === choiceId);
    if (!choice) return refused("invalid_request", `This card offers no choice "${choiceId}". Its choices: ${choicesText(choices)}.`);
    if (feedback?.trim() && !choice.takesFeedback) {
      return refused("invalid_request", `"${choice.label}" takes no words; send what to do instead as a request with deliver: "now".`);
    }
    // A question card's answer takes answers to its questions, checked here
    // so a wrong one is said at once (the member's device checks them again).
    let answers: ChatUserQuestionAnswers | undefined;
    if (choice.takesAnswers) {
      const question = chatUserQuestionSet(approval.request);
      if (!question) return refused("invalid_request", "This card asks no questions.");
      try {
        answers = normalizeUserQuestionAnswers(question, record.answers);
      } catch (error) {
        return refused("invalid_request", `${error instanceof Error ? error.message : String(error)} Its questions: ${questionsText(question)}.`);
      }
    } else if (record.answers !== undefined) {
      return refused("invalid_request", `"${choice.label}" takes no answers.`);
    }
    const answeredBy: ChatApprovalAnsweredBy = { participantId: caller.id, handle: caller.handle };
    try {
      await this.chat.approvalDecisions.answerAppToolApprovalCard({
        conversationId: conversation.id, approvalId, ...memberApprovalAnswer(choice, feedback, answers), answeredBy
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void this.deps.debugLogs.write("chat.main-approval.answer-failed", { conversationId: conversation.id, approvalId, choice: choice.id, message });
      return refused(/already been answered|already answered/i.test(message) ? "already_answered" : "failed", message);
    }
    void this.deps.debugLogs.write("chat.main-approval.answered", {
      conversationId: conversation.id, approvalId, choice: choice.id, approve: choice.approve, requesterParticipantId: approval.requesterParticipantId
    });
    return {
      ok: true,
      status: "answered",
      approvalId,
      answered: choice.label,
      member: `@${approval.requesterHandle}`,
      next: `Your answer is on User's server; @${approval.requesterHandle} goes on with it. The card shows that you answered it.`
    };
  }

  /**
   * A request of the main session delivered now (`deliver: "now"`) to a
   * member whose running turn waits on its CLI's approval card: the card is
   * answered "No, and tell it what to do differently" for that request,
   * by the device the member runs on and the card was raised on, so the
   * member takes the request at once (the User, 2026-11-30). The "No" goes
   * through the User's server, where the first answer counts: hers, given
   * first (on her phone, say, and not applied here yet), stands. A card not
   * on her server (yet, or no server) nobody can have answered: it is
   * answered here. Returns how many it declined.
   */
  async declineCardsForDeliverNow(conversationId: string, participantId: string, waitingRunId: string, requestMessageId: string | undefined): Promise<number> {
    // The request was stopped (or ended) meanwhile: a card is never answered
    // for a request that will not come.
    if (![...(this.chat.activeRuns.chatRunControllers.get(waitingRunId) ?? [])].some((controller) => !controller.signal.aborted)) return 0;
    const conversation = await this.chat.store.requireChat(conversationId).catch(() => undefined);
    if (!conversation) return 0;
    const mainId = mainSessionParticipantId(conversation.metadata);
    const main = mainId ? chatParticipants(conversation).find((participant) => participant.id === mainId) : undefined;
    if (!main) return 0;
    const cards = chatAppToolApprovals(conversation).filter((approval) => approval.status === "pending" && !approval.machineDecisionPending &&
      approval.requesterParticipantId === participantId && approval.resumeContext?.runId !== waitingRunId && isMemberCliApproval(approval) &&
      (!approval.homeMachineId || approval.homeMachineId === this.chat.host.hostMachineId));
    let declined = 0;
    for (const approval of cards) {
      const choice = memberApprovalDeclineChoice(approval);
      if (!choice) continue;
      const answer = {
        conversationId, approvalId: approval.id, ...memberApprovalAnswer(choice),
        answeredBy: { participantId: main.id, handle: main.handle, ...(requestMessageId ? { forRequestMessageId: requestMessageId } : {}) }
      };
      const onServer = Boolean(this.chat.serverLink.current) && this.chat.serverCards.book.known(approval.id) !== undefined;
      let timer: NodeJS.Timeout | undefined;
      try {
        if (!onServer) {
          await this.chat.approvalDecisions.respondToAppToolApproval(answer);
        } else {
          const answered = this.chat.approvalDecisions.answerAppToolApprovalCard(answer).then(() => true);
          const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), DECLINE_SERVER_WAIT_MS); timer.unref?.(); });
          // Not taken in time (the server is out of reach): the request goes
          // its own way; the "No" stays asked on her server.
          if (!await Promise.race([answered, late])) {
            answered.catch(() => undefined);
            void this.deps.debugLogs.write("chat.deliver-now.decline-late", { conversationId, participantId, approvalId: approval.id });
            continue;
          }
        }
        declined += 1;
      } catch (error) {
        // Answered meanwhile (by the User first, or its call ended): it stands.
        void this.deps.debugLogs.write("chat.deliver-now.decline-failed", {
          conversationId, participantId, approvalId: approval.id, onServer, message: error instanceof Error ? error.message : String(error)
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (cards.length > 0) {
      void this.deps.debugLogs.write("chat.deliver-now.declined-cards", { conversationId, participantId, runId: waitingRunId, cards: cards.length, declined });
    }
    return declined;
  }

  /**
   * A save of a chat here: a card a member's CLI raised while it does a task
   * of the main session (asked by it, or by a member doing one of its
   * tasks) wakes the main session, once, on the device it runs on, with the
   * card and its choices. Cheap when no such card waits.
   */
  chatSaved(conversation: Conversation): void {
    if (this.chat.appQuit.quitting || conversation.kind !== "chat" || conversation.metadata.archived === true) return;
    const raw = conversation.metadata.pendingAppToolApprovals;
    const pending = Array.isArray(raw) ? (raw as ChatAppToolApproval[]).filter((approval) => approval?.status === "pending") : [];
    this.forgetAnswered(conversation.id, pending);
    if (pending.length === 0) return;
    const waiting = pending.filter((approval) => !this.woken.has(approval.id) &&
      this.notForMain.get(approval.id)?.messages !== conversation.messages.length &&
      Boolean(approval.resumeContext?.participantRequestBatchId || approval.resumeContext?.triggerMessageId) && isMemberCliApproval(approval));
    if (waiting.length === 0) return;
    const mainId = mainSessionParticipantId(conversation.metadata);
    const main = mainId ? chatParticipants(conversation).find((participant) => participant.id === mainId) : undefined;
    if (!main || !this.chat.host.runsHere(main)) return;
    for (const approval of waiting) {
      if (approval.requesterParticipantId === main.id) continue;
      const request = this.requestOfMain(conversation, approval, main.id);
      if (!request) {
        this.notForMain.set(approval.id, { conversationId: conversation.id, messages: conversation.messages.length });
        continue;
      }
      this.notForMain.delete(approval.id);
      this.woken.set(approval.id, conversation.id);
      if (conversation.messages.some((message) => message.metadata?.approvalWake?.approvalId === approval.id)) continue;
      void this.wakeMain(conversation.id, approval.id, request.id).catch((error) => {
        void this.deps.debugLogs.write("chat.main-approval.wake-error", {
          conversationId: conversation.id, approvalId: approval.id, message: error instanceof Error ? error.message : String(error)
        });
      });
    }
  }

  /** The main session's own request a card's task comes from: the request the
   *  card's turn answers (by its batch, which Claude Code's cards name, or by
   *  the turn's trigger, which every CLI's card names), or one up its chain
   *  (a member doing a task of the main session asked this one). */
  private requestOfMain(conversation: Conversation, approval: ChatAppToolApproval, mainId: string): ChatMessage | undefined {
    const batchId = approval.resumeContext?.participantRequestBatchId;
    const triggerId = approval.resumeContext?.triggerMessageId;
    let request = batchId
      ? conversation.messages.find((message) => message.metadata?.participantRequest?.id === batchId)
      : conversation.messages.find((message) => message.id === triggerId && message.metadata?.participantRequest?.items
        .some((item) => item.targetParticipantId === approval.requesterParticipantId));
    for (let step = 0; request && step < MAX_CHAIN_STEPS; step += 1) {
      const batch: ChatParticipantRequestBatch | undefined = request.metadata?.participantRequest;
      if (!batch) return undefined;
      if (batch.requesterParticipantId === mainId) return request;
      const served = batch.servesRequestId;
      request = served ? conversation.messages.find((message) => message.id === served) : undefined;
    }
    return undefined;
  }

  /** The line the main session wakes with, in its request's thread, and its turn. */
  /** Forgets this chat's cards that no longer wait. */
  private forgetAnswered(conversationId: string, pending: ChatAppToolApproval[]): void {
    if (this.woken.size === 0 && this.notForMain.size === 0) return;
    const waiting = new Set(pending.map((approval) => approval.id));
    for (const [id, chatId] of this.woken) if (chatId === conversationId && !waiting.has(id)) this.woken.delete(id);
    for (const [id, seen] of this.notForMain) if (seen.conversationId === conversationId && !waiting.has(id)) this.notForMain.delete(id);
  }

  private async wakeMain(conversationId: string, approvalId: string, requestMessageId: string): Promise<void> {
    const conversation = await this.chat.store.requireChat(conversationId);
    const mainId = mainSessionParticipantId(conversation.metadata);
    const main = mainId ? chatParticipants(conversation).find((participant) => participant.id === mainId) : undefined;
    const request = conversation.messages.find((message) => message.id === requestMessageId);
    if (!main || !request || !this.chat.host.runsHere(main)) return;
    const trigger = await this.chat.store.withChatMutation(conversation, async () => {
      const approval = chatAppToolApprovals(conversation).find((item) => item.id === approvalId);
      if (!approval || approval.status !== "pending") return undefined;
      if (conversation.messages.some((message) => message.metadata?.approvalWake?.approvalId === approvalId)) return undefined;
      const line = createChatMessage("system", approvalWakeText(approval, memberApprovalChoices(approval) ?? []), undefined, {
        threadId: request.metadata?.threadId ?? request.id,
        parentMessageId: request.id,
        chatThreadRootId: participantRequestVisibleRootId(conversation.messages, request),
        sourceMessageId: request.id,
        approvalWake: { approvalId, participantId: approval.requesterParticipantId }
      });
      conversation.messages.push(line);
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
      return line;
    });
    if (!trigger) return;
    void this.deps.debugLogs.write("chat.main-approval.wake", { conversationId, approvalId, participantId: main.id });
    await this.runMainTurn(conversation, main, trigger);
  }

  private async runMainTurn(conversation: Conversation, main: ChatParticipant, trigger: ChatMessage): Promise<void> {
    const runId = randomUUID();
    const controller = new AbortController();
    this.chat.activeRuns.registerTargetRun(runId, controller, { conversationId: conversation.id, participantId: main.id, participantHandle: main.handle });
    let begun = false;
    try {
      await this.chat.activeRuns.beginChatRun(conversation, runId, [main.id]);
      begun = true;
      const replies = await this.chat.turnQueue.runParticipantTurnSerialized(conversation, main, trigger, runId, controller.signal, this.deps.onReviewProgress, {
        continuation: true,
        warnings: []
      });
      if (replies.length === 0) return;
      const toRun = await this.chat.store.withChatMutation(conversation, async () => {
        const deferred = await this.chat.pendingReplies.appendParticipantTurnMessages(conversation, main, replies);
        conversation.updatedAt = new Date().toISOString();
        this.chat.store.queueSnapshot(conversation);
        return deferred;
      });
      this.chat.participantRequests.startDeferredParticipantRequestRunners(conversation.id, toRun);
    } catch (error) {
      if (!controller.signal.aborted && !this.chat.appQuit.quitting) emitChatRunFailure(runId, this.deps.onReviewProgress, error);
      throw error;
    } finally {
      if (begun) await this.chat.activeRuns.endChatRun(conversation, runId);
      this.chat.activeRuns.unregisterTargetRun(runId, controller);
    }
  }
}

/** What the main session reads when a member waits on a card. */
export function approvalWakeText(approval: ChatAppToolApproval, choices: MemberApprovalChoice[]): string {
  const question = chatUserQuestionSet(approval.request);
  return [
    question
      ? `@${approval.requesterHandle} is waiting on a question card while it works on your task.`
      : `@${approval.requesterHandle} is waiting on an approval card while it works on your task: ${approval.summary.replace(/[.\s]+$/, "")}.`,
    ...(question ? [`Questions: ${questionsText(question)}.`] : []),
    `Choices (approvalId ${approval.id}): ${choicesText(choices)}.`,
    "Answer it with app_chat_answer_approval as User has agreed with you, or leave it to User; she sees the card too, and the first answer counts."
  ].join("\n");
}

function choicesText(choices: MemberApprovalChoice[]): string {
  return choices.map((choice) => `${choice.id} = "${choice.label}"${choice.takesFeedback ? " (takes feedback)" : ""}${choice.takesAnswers ? " (takes answers)" : ""}`).join("; ");
}

/** A question card's questions for the main session: each by its id, with
 *  its options and what it takes. */
function questionsText(set: ChatUserQuestionSet): string {
  return set.questions.map((question) => {
    const options = question.options.map((option) => `"${option.label}"`).join(", ");
    const takes = [question.multiSelect ? "several options" : "one answer", ...(question.allowsOther ? ["own words"] : [])].join(", ");
    return `${question.id} = "${question.question}"${options ? ` options ${options}` : ""} (${takes})`;
  }).join("; ");
}

function refused(status: string, error: string): Record<string, unknown> {
  return { ok: false, status, error };
}
