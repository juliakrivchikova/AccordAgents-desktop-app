import type { ChatAppToolApproval, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem, Conversation } from "../../../../shared/types";
import { newOpId } from "../../chatServerOps";
import { hasChatAppToolCapability } from "../../../../shared/appTools";
import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { chatAppToolApprovals, isParticipantRequestApprovalRequest, upsertAppToolApproval } from "../approvals/approvalRecords";
import { participantForMentionHandle } from "../choices/mentions";
import { PARTICIPANT_REQUEST_WITHDRAWN, PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW } from "../constants";
import { chatParticipants } from "../members/identity";
import { isWithdrawnItem, REQUEST_WITHDRAWN, REQUEST_WITHDRAWN_FOR_NOW } from "./requestAnswers";
import { isOpenParticipantRequestStatus, rollupParticipantRequestStatus, updateParticipantRequestBatch } from "./requestRecords";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How long a withdrawal waits for the request's waiting run to end (a
 *  member on another device: the server's word that its turn is stopped). */
const WITHDRAW_WAIT_MS = 20_000;
const POLL_MS = 100;

type RequestChange = "withdraw" | "deliver_now";

function refused(status: string, error: string): Record<string, unknown> {
  return { ok: false, status, error };
}

/**
 * A requester's change of its own request that a member has not started on
 * (app_chat_change_request): withdrawn, or (the chat's main session)
 * withdrawn and asked again with `deliver: "now"`, so a request queued behind
 * a member's work never has to be sent twice. Only a request nothing took yet
 * changes: one waiting for the User's approval, one waiting for its member's
 * turn here, or one its member's device has not taken from the User's server
 * (the server ends such a turn at once and nobody ever takes it). A member
 * that started on it is not taken back: that is a Stop, or a request
 * delivered now. The item ends interrupted, saying it was withdrawn, and the
 * requester is not woken for a request it withdrew whole
 * (RequesterResumes "all-items-withdrawn").
 */
export class RequestChanges {
  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "host" | "participantRequests" | "serverLink" | "serverTurns" | "store" | "turnQueue">,
    private readonly deps: Pick<ChatDependencies, "debugLogs">
  ) {}

  /** WITHDRAW_WAIT_MS; tests shorten it. */
  withdrawWaitMs = WITHDRAW_WAIT_MS;
  /** Runs of requests whose member's device was asked to withdraw them
   *  (turn.withdraw), with why. */
  private readonly withdrawals = new Map<string, string>();
  /** Of them, those the server said ended withdrawn (outcome "withdrawn"):
   *  only these end withdrawn (ParticipantRequests.runParticipantRequest); a
   *  turn its device did not withdraw ends as it did. */
  private readonly confirmed = new Set<string>();
  /** Items being changed now: a second change of one waits for nothing and
   *  never asks it again twice. */
  private readonly changing = new Set<string>();

  /** Why a request's run that did not run ended, when the server said its
   *  requester's withdrawal ended it. */
  withdrawalOf(runId: string): string | undefined {
    return this.confirmed.has(runId) ? this.withdrawals.get(runId) ?? REQUEST_WITHDRAWN : undefined;
  }

  /** The server said this run's turn ended withdrawn (RemoteTurns). */
  confirmWithdrawn(runId: string): void {
    this.confirmed.add(runId);
  }

  /** The run ended. */
  forgetRun(runId: string): void {
    this.withdrawals.delete(runId);
    this.confirmed.delete(runId);
  }

  async changeRequestFromTool(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const members = chatParticipants(conversation);
    const requester = members.find((participant) => participant.id === actor.participantId);
    if (!requester) return refused("rejected", "The requesting member is no longer in this chat.");
    if (!hasChatAppToolCapability(actor.capabilities, "participants.request")) return refused("rejected", "This member is not allowed to request other members.");
    const record = rawRequest && typeof rawRequest === "object" && !Array.isArray(rawRequest) ? rawRequest as Record<string, unknown> : {};
    const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
    const change = record.change;
    const handle = typeof record.target === "string" ? record.target.trim().replace(/^@/, "") : "";
    if (!requestId) return refused("invalid_request", "requestId is required: the requestId app_chat_request_participants returned.");
    if (change !== "withdraw" && change !== "deliver_now") return refused("invalid_request", "change is \"withdraw\" or \"deliver_now\".");
    const requestMessage = conversation.messages.find((message) => message.metadata?.participantRequest &&
      (message.metadata.participantRequest.id === requestId || message.id === requestId));
    const batch = requestMessage?.metadata?.participantRequest;
    if (!requestMessage || !batch) return refused("not_found", `There is no request ${requestId} in this chat.`);
    if (batch.requesterParticipantId !== requester.id) return refused("rejected", "Only the member that made a request changes it.");
    if (change === "deliver_now" && requester.id !== mainSessionParticipantId(conversation.metadata)) {
      return refused("rejected", "Only the chat's main session delivers a request now. Withdraw it instead (change \"withdraw\").");
    }
    const item = this.itemOf(members, batch, handle);
    if (typeof item === "string") return refused(item.startsWith("Request") ? "invalid_request" : "not_found", item);
    const target = `@${item.targetHandle}`;
    if (change === "deliver_now" && item.status === "pending_approval") {
      return refused("rejected", `${target}'s part of this request waits for the User's approval: asked again, it would wait for her again. Withdraw it, or wait for her answer.`);
    }
    if (!isOpenParticipantRequestStatus(item.status) || item.status === "resuming_requester") {
      return refused("ended", `${target}'s part of this request has ended already (${item.status}): there is nothing to change. Its reply or error: app_chat_get_participant_request_status.`);
    }
    const key = `${requestMessage.id}\u0000${item.targetParticipantId}`;
    if (this.changing.has(key)) return refused("busy", `${target}'s part of this request is being changed already.`);
    this.changing.add(key);
    void this.deps.debugLogs.write("chat.request-change.requested", {
      conversationId: conversation.id, requestMessageId: requestMessage.id, participantId: requester.id, targetParticipantId: item.targetParticipantId, change
    });
    let withdrawn: Awaited<ReturnType<RequestChanges["withdrawUnapproved"]>>;
    try {
      withdrawn = item.status === "pending_approval"
        ? await this.withdrawUnapproved(conversation, requestMessage.id, item.targetParticipantId, change)
        : await this.withdrawWaiting(conversation, requestMessage.id, item, change, requester);
    } finally {
      this.changing.delete(key);
    }
    if (withdrawn.status !== "withdrawn") return withdrawn.result;
    void this.deps.debugLogs.write("chat.request-change.withdrawn", {
      conversationId: conversation.id, requestMessageId: requestMessage.id, targetParticipantId: item.targetParticipantId, change
    });
    if (change === "withdraw") {
      return {
        ok: true,
        status: "withdrawn",
        requestId: batch.id,
        target,
        note: batch.items.length > 1
          ? `${target} will not get this request. The other members of the request go on; you are woken with their answers, as before.`
          : `${target} will not get this request, and you are not woken for it.`
      };
    }
    // Asked again, delivered now: a new request with the same prompt.
    const asked = await this.chat.participantRequests.requestParticipantsFromTool(actor, {
      requests: [{ target: item.targetHandle, prompt: item.prompt, ...(item.reason ? { reason: item.reason } : {}), deliver: "now" }],
      resumeRequester: batch.resumeRequester
    });
    const running = asked.ok === true && asked.status === "running";
    return {
      ok: asked.ok === true,
      status: running ? "delivered_now" : "withdrawn",
      requestId: batch.id,
      target,
      newRequest: asked,
      note: running
        ? `The request waiting for ${target} was withdrawn and asked again, delivered now, as request ${String(asked.requestId)}: its reply comes back as that request's.`
        : asked.ok === true
          ? `The request waiting for ${target} was withdrawn and asked again as request ${String(asked.requestId)}, which is ${String(asked.status)}${asked.approvalRequired ? " (it waits for the User's approval)" : ""}: it is not delivered yet.`
          : `The request waiting for ${target} was withdrawn, but asking it again failed: ${String(asked.error ?? "unknown error")}. Ask again with app_chat_request_participants.`
    };
  }

  /** The item of the request the change names: its target, or its only one.
   *  A string says why there is none. */
  private itemOf(members: ChatParticipant[], batch: ChatParticipantRequestBatch, handle: string): ChatParticipantRequestItem | string {
    if (!handle) {
      return batch.items.length === 1 ? batch.items[0]! : `Request ${batch.id} asked ${batch.items.map((item) => `@${item.targetHandle}`).join(", ")}: name the target.`;
    }
    const member = participantForMentionHandle(members, handle);
    return batch.items.find((item) => item.targetParticipantId === member?.id)
      ?? batch.items.find((item) => item.targetHandle.toLowerCase() === handle.toLowerCase())
      ?? `Request ${batch.id} did not ask @${handle}.`;
  }

  /** An item still waiting for the User's approval: it ends withdrawn, and
   *  the card closes once nothing of the request waits for it. */
  private async withdrawUnapproved(
    conversation: Conversation, requestMessageId: string, targetParticipantId: string, change: RequestChange
  ): Promise<{ status: "withdrawn" } | { status: "refused"; result: Record<string, unknown> }> {
    const text = change === "withdraw" ? PARTICIPANT_REQUEST_WITHDRAWN : PARTICIPANT_REQUEST_WITHDRAWN_FOR_NOW;
    const outcome = await this.chat.store.withChatMutation(conversation, async () => {
      const batch = conversation.messages.find((message) => message.id === requestMessageId)?.metadata?.participantRequest;
      const item = batch?.items.find((candidate) => candidate.targetParticipantId === targetParticipantId);
      // Approved or denied meanwhile.
      if (!batch || item?.status !== "pending_approval") return item?.status ?? "gone";
      const now = new Date().toISOString();
      const items = batch.items.map((candidate) => candidate === item ? { ...candidate, status: "interrupted" as const, error: text, updatedAt: now } : candidate);
      updateParticipantRequestBatch(conversation, requestMessageId, (current) => ({ ...current, items, status: rollupParticipantRequestStatus(items), updatedAt: now }));
      if (!items.some((candidate) => candidate.status === "pending_approval")) {
        for (const approval of chatAppToolApprovals(conversation)) {
          if (approval.status === "pending" && isParticipantRequestApprovalRequest(approval.request) && approval.request.requestMessageId === requestMessageId) {
            upsertAppToolApproval(conversation, { ...approval, status: "denied", error: text, updatedAt: now } as ChatAppToolApproval);
          }
        }
      }
      conversation.updatedAt = now;
      await this.chat.store.saveConversation(conversation);
      return "withdrawn";
    });
    if (outcome !== "withdrawn") {
      return { status: "refused", result: refused("ended", `The User answered this request meanwhile (${outcome}): read it with app_chat_get_participant_request_status.`) };
    }
    // Nothing else of it runs: its requester is woken with the rest of it, or
    // not at all when it withdrew all of it (RequesterResumes).
    this.chat.participantRequests.queueParticipantRequestAutoResumes(conversation.id, [requestMessageId]);
    return { status: "withdrawn" };
  }

  /**
   * An item whose member was asked and has not started on it: its run is
   * stopped before it begins, as a Stop of a request still waiting ends it
   * (ParticipantRequests.runParticipantRequest), with the withdrawal as its
   * reason. Checked and stopped in one step, so its turn cannot begin in
   * between here; on the User's server a turn not taken yet is ended at once
   * and never taken (Turns.applyTurn).
   */
  private async withdrawWaiting(
    conversation: Conversation, requestMessageId: string, item: ChatParticipantRequestItem, change: RequestChange, requester: ChatParticipant
  ): Promise<{ status: "withdrawn" } | { status: "refused"; result: Record<string, unknown> }> {
    const target = `@${item.targetHandle}`;
    const member = chatParticipants(conversation).find((participant) => participant.id === item.targetParticipantId);
    const runId = this.chat.participantRequests.targetRunsOf(requestMessageId)
      .find((candidate) => this.chat.activeRuns.chatRunMeta.get(candidate)?.participantId === item.targetParticipantId);
    const started = (): Record<string, unknown> => refused("started", requester.id === mainSessionParticipantId(conversation.metadata)
      ? `${target} has started on this request already: what it does is not taken back. To change its course, ask it with deliver: "now" (it takes that at once), or stop it with app_chat_stop_participant.`
      : `${target} has started on this request already: what it does is not taken back. Send it what changes as a new request.`);
    if (item.replyMessageId || item.answeredWith) return { status: "refused", result: started() };
    if (!member || !runId) {
      return { status: "refused", result: refused("not_here", `${target}'s part of this request does not wait on this device (it may have just ended): read it with app_chat_get_participant_request_status.`) };
    }
    const reason = change === "withdraw" ? REQUEST_WITHDRAWN : REQUEST_WITHDRAWN_FOR_NOW;
    const ended = (): boolean => !this.chat.participantRequests.targetRunsOf(requestMessageId).includes(runId);
    const waitEnded = async (): Promise<boolean> => {
      const deadline = Date.now() + this.withdrawWaitMs;
      while (!ended() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      return ended();
    };
    // Still waiting for its turn on this device: stopped here before it
    // begins (checked and stopped in one step, so its turn cannot begin in
    // between).
    if (!this.chat.turnQueue.isJoinedRun(runId) && !this.chat.turnQueue.runningTurnRunIds(conversation.id, member.id).includes(runId)) {
      for (const controller of this.chat.activeRuns.chatRunControllers.get(runId) ?? []) controller.abort(reason);
      return await waitEnded() ? { status: "withdrawn" } : { status: "refused", result: refused("withdrawing", `${target}'s request is being withdrawn. Read it with app_chat_get_participant_request_status.`) };
    }
    if (this.chat.host.runsHere(member)) return { status: "refused", result: started() };
    // Its turn is asked of the member's own device, through the User's
    // server: that device withdraws it while it still waits for the member's
    // turn there, and a turn nobody took the server ends at once.
    const link = this.chat.serverLink.current;
    if (!link) return { status: "refused", result: refused("not_linked", `${target} runs on another device, which this one reaches only through your server; it is not linked to it now.`) };
    const serverRunId = this.chat.serverTurns.serverRunIdOfLocalRun(runId) ?? (runId.startsWith("turn-") ? runId : `turn-${runId}`);
    this.withdrawals.set(runId, reason);
    const opId = newOpId();
    let answer: Awaited<ReturnType<typeof link.opAnswered>>;
    try {
      await link.enqueue([{ opId, kind: "turn.withdraw", conversationId: conversation.id, runId: serverRunId, messageId: requestMessageId, participantId: member.id }]);
      answer = await link.opAnswered(opId);
    } catch (error) {
      this.withdrawals.delete(runId);
      return { status: "refused", result: refused("failed", `The withdrawal did not reach your server: ${error instanceof Error ? error.message : String(error)}.`) };
    }
    if (answer.status === "rejected") {
      this.withdrawals.delete(runId);
      return {
        status: "refused",
        result: refused("rejected", /Unknown operation kind/.test(answer.reason)
          ? `Your server cannot withdraw a request yet (it updates itself after this app does): ${target} gets it after the work it already has.`
          : `Your server did not withdraw it: ${answer.reason}.`)
      };
    }
    // Nobody had taken it: the server ended it, and nobody ever takes it (its
    // run here ends withdrawn as it hears so).
    if (answer.turn?.outcome === "withdrawn") {
      this.confirmWithdrawn(runId);
      return { status: "withdrawn" };
    }
    if (answer.turn && answer.turn.state !== "claimed") {
      // It ended meanwhile (answered, stopped): its run ends as it did.
      this.withdrawals.delete(runId);
      return { status: "refused", result: refused("ended", `${target}'s turn for this request has ended already: read it with app_chat_get_participant_request_status.`) };
    }
    // Its device took it: it withdraws it there if it still waits.
    if (await waitEnded()) {
      // As its run recorded it: withdrawn only when the server said so.
      await this.chat.store.waitForQueuedSave(conversation.id);
      const latest = await this.chat.store.requireChat(conversation.id);
      const now = latest.messages.find((message) => message.id === requestMessageId)?.metadata?.participantRequest?.items
        .find((candidate) => candidate.targetParticipantId === member.id);
      if (now && isWithdrawnItem(now)) return { status: "withdrawn" };
      // Its device had started on it: it went on and ended as it did.
      return { status: "refused", result: refused("ended", `${target} had started on it: its turn went on and ended. Read it with app_chat_get_participant_request_status.`) };
    }
    return {
      status: "refused",
      result: refused("not_confirmed", `${target}'s device has not withdrawn it: it had started on it, or that device is offline or runs an older program. If it runs, its reply comes back as usual; stop it with app_chat_stop_participant if it must not run.`)
    };
  }
}
