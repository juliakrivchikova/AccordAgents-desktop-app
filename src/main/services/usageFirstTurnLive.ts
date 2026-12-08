import { isWaitingChoice } from "../../shared/chatActiveRuns";
import { approvalHoldsTurn, isWaitingMentionApproval } from "../../shared/mainSessionView";
import type { ChatAppToolApproval, ChatMessage, ReviewProgress } from "../../shared/types";
import { USAGE_FIRST_TURN_WAITING_MARK_MS, type UsageFirstTurnWaitingMark, type UsageWaitingFor } from "../../shared/usageTurns";

// What a first turn still running is doing, as first_turn_waiting tells it:
// whether a card holds it until the User answers, and whether its member has
// shown anything yet. Read from the chat as the app shows it; only the kind
// of card leaves the computer, never what it says.

/** The turn a card may hold: its member, when it started, its run. */
export interface UsageLiveTurnRef {
  participantId: string;
  startedAt: string;
  runId?: string;
}

/** Whether a card is a question its member asked (its CLI's question tool,
 *  app_chat_ask_user, agy's ask_question) rather than one asking leave. */
function isQuestionCard(approval: Partial<ChatAppToolApproval>): boolean {
  const request = approval.request as { kind?: unknown; userQuestion?: unknown; action?: unknown } | undefined;
  if (!request || typeof request !== "object") return false;
  return request.kind === "userQuestion" || request.userQuestion !== undefined || request.action === "question";
}

/**
 * What a member's turn waits for the User on, as the members panel reads a
 * member "Waiting for you" (mainSessionView.ts sessionsMembersWaitingSince):
 * a pending card of its member that stops its turn, raised in this turn (or
 * naming its run), or a choice or mention question of its member posted in
 * it. A question its member asked is `choice`; any other card (a tool's
 * permission, its plan, a sign-in, bringing in members) is `permission`.
 */
export function usageTurnWaitingFor(
  turn: UsageLiveTurnRef,
  approvals: unknown,
  messages: ReadonlyArray<ChatMessage> | undefined
): UsageWaitingFor {
  let waiting: UsageWaitingFor = "none";
  for (const approval of Array.isArray(approvals) ? approvals as Array<Partial<ChatAppToolApproval> | null> : []) {
    if (!approval || approval.status !== "pending" || approval.requesterParticipantId !== turn.participantId || !approvalHoldsTurn(approval)) continue;
    const runId = approval.resumeContext?.runId;
    const ofThisTurn = (typeof runId === "string" && runId === turn.runId) ||
      (typeof approval.createdAt === "string" && approval.createdAt >= turn.startedAt);
    if (!ofThisTurn) continue;
    if (isQuestionCard(approval)) return "choice";
    waiting = "permission";
  }
  for (const message of messages ?? []) {
    if (message.role !== "participant" || message.participantId !== turn.participantId || message.createdAt < turn.startedAt) continue;
    if (isWaitingChoice(message)) return "choice";
    if (isWaitingMentionApproval(message)) waiting = "permission";
  }
  return waiting;
}

/** Whether a turn's live progress shows something of its member's: text,
 *  or a step of its work. The app's own notes ("Waiting for …") and a card
 *  being raised are not its output. */
export function usageProgressShowsOutput(progress: Pick<ReviewProgress, "agentProgress">): boolean {
  const live = progress.agentProgress;
  if (!live) return false;
  if (typeof live.partialContent === "string" && live.partialContent.trim()) return true;
  return Array.isArray(live.activityEvents) && live.activityEvents.some((event) => event.kind !== "status" && event.kind !== "approval");
}

/** Shortens the 2 and 10 minutes of first_turn_waiting for QA, by a
 *  fraction ("0.1": 12 s and 1 min). Only a build that is not a release
 *  (a test copy run from the source) reads it. */
export const QA_FIRST_TURN_WAITING_SCALE_ENV = "ACCORDAGENTS_QA_FIRST_TURN_WAITING_SCALE";

export function firstTurnWaitingMarksMs(isPackaged: boolean, scale: string | undefined): Readonly<Record<UsageFirstTurnWaitingMark, number>> | undefined {
  const factor = Number(scale);
  if (isPackaged || !scale || !Number.isFinite(factor) || factor <= 0 || factor >= 1) return undefined;
  return {
    "2m": Math.round(USAGE_FIRST_TURN_WAITING_MARK_MS["2m"] * factor),
    "10m": Math.round(USAGE_FIRST_TURN_WAITING_MARK_MS["10m"] * factor)
  };
}
