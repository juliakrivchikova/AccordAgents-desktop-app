/** Which messages waiting for a member go out in one turn with the message
 *  whose turn begins, and in what order (TurnQueue.takeTogether). */

import type { ChatMessage, ChatParticipantRequestItem, Conversation } from "../../../../shared/types";
import { isMemberCliApproval } from "../../../../shared/memberApprovalChoices";
import { MERGED_MESSAGE_MAX_CHARS } from "../../scripts/constants";
import { chatAppToolApprovals } from "../approvals/approvalRecords";
import type { HeldTurn } from "./heldTurn";

/** At most this many requests of other members go out in one turn. */
const COMBINED_REQUESTS_MAX = 8;

/** A member's turn by its run, while it waits or runs here (TurnQueue heldRuns). */
export interface HeldRun {
  held: HeldTurn;
  conversationId: string;
  participantId: string;
  /** The User's message or a scheduled task's post, which her composer's
   *  send-now sends. */
  sendable: boolean;
  /** One she can take back while it waits (isTakeableMessage, waitsForPlace). */
  takeable: boolean;
  /** A request that an urgent one of the same requester takes along. */
  goesAlong: boolean;
  trigger: ChatMessage;
}

/** The turns right behind a request whose turn begins that go out with it:
 *  up to the first that is not such a request (the User's message, a resume,
 *  an operation), at most COMBINED_REQUESTS_MAX, and only while all their
 *  text stays within `maxChars` (one request's limit). */
export function requestsBehind(lead: HeldTurn, waiting: Iterable<HeldTurn>, maxChars: number): HeldTurn[] {
  const taken: HeldTurn[] = [];
  let chars = lead.combinable?.chars ?? 0;
  for (const turn of waiting) {
    if (turn === lead) continue;
    if (!turn.combinable || turn.combinedInto || turn.running || turn.joinNow || taken.length + 1 >= COMBINED_REQUESTS_MAX) break;
    if (chars + turn.combinable.chars > maxChars) break;
    chars += turn.combinable.chars;
    taken.push(turn);
  }
  return taken;
}

/** The runs whose request goes along with an urgent one (`deliver: "now"`):
 *  what the same requester asked of the member before it and still waits, all
 *  of it and in any place of the queue, as her Send now takes every message
 *  of the User's that waits (the User, 2026-12-26). What anyone else sent
 *  keeps its place. */
export function earlierRequests(urgent: ChatMessage, participantId: string, runs: Iterable<readonly [string, HeldRun]>, conversationId: string): Array<[string, HeldRun]> {
  const requester = urgent.metadata?.participantRequest?.requesterParticipantId;
  if (!requester) return [];
  return [...runs].filter(([, run]) => run.goesAlong && run.conversationId === conversationId && run.participantId === participantId &&
    run.trigger.id !== urgent.id && run.trigger.metadata?.participantRequest?.requesterParticipantId === requester &&
    !run.held.running && !run.held.ended && !run.held.combinedInto && !run.held.joinNow && !run.held.priority &&
    sentAtMs(run.trigger) <= sentAtMs(urgent)).map(([runId, run]) => [runId, run]);
}

/** The runs whose scheduled task's post goes out with the one whose turn
 *  begins: every other that waits for the member, from any task and in any
 *  place of the queue, however many (the User, 2026-12-26: what piled up is
 *  always given all at once); only what would grow past what one turn can
 *  read (MERGED_MESSAGE_MAX_CHARS, oldest first) goes out with the next. */
export function otherPosts(post: ChatMessage, participantId: string, runs: Iterable<readonly [string, HeldRun]>, conversationId: string): Array<[string, HeldRun]> {
  if (post.role !== "script") return [];
  const waiting = [...runs].filter(([, run]) => run.trigger.role === "script" && run.trigger.id !== post.id && run.conversationId === conversationId &&
    run.participantId === participantId && !run.held.letGo && !run.held.ended && !run.held.combinedInto && !run.held.priority)
    .sort(([, left], [, right]) => sentAtMs(left.trigger) - sentAtMs(right.trigger));
  let chars = post.content.length;
  const tooLong = waiting.findIndex(([, run]) => (chars += run.trigger.content.length) > MERGED_MESSAGE_MAX_CHARS);
  return (tooLong < 0 ? waiting : waiting.slice(0, tooLong)).map(([runId, run]) => [runId, run]);
}

/** Whether a turn of the member that runs (`runIds`) waits on a card for the
 *  User: Codex, Antigravity and Grok take no message into such a turn, so
 *  what comes from outside waits in line (and goes out together) instead of
 *  being offered to them. */
export function turnWaitsOnCard(conversation: Conversation, participantId: string, runIds: readonly string[]): boolean {
  return chatAppToolApprovals(conversation).some((approval) => approval.status === "pending" && approval.requesterParticipantId === participantId &&
    runIds.includes(approval.resumeContext?.runId ?? "") && isMemberCliApproval(approval));
}

const sentAtMs = (message: ChatMessage): number => Date.parse(message.createdAt) || 0;

/** In the order they were sent (on one device's clock). */
export function inSendOrder(messages: readonly ChatMessage[]): ChatMessage[] {
  return [...messages].sort((left, right) => sentAtMs(left) - sentAtMs(right));
}

/** The messages of a turn as the member reads them: scheduled tasks' posts as
 *  they were sent; an urgent request after the earlier ones it took along, any
 *  other message before those that waited behind it. */
export function readingOrder(lead: ChatMessage, others: readonly ChatMessage[], participantId: string): ChatMessage[] {
  if (lead.role === "script") return inSendOrder([lead, ...others]);
  return isUrgent(lead, participantId) ? [...others, lead] : [lead, ...others];
}

/** A request asked with `deliver: "now"`. */
export function isUrgent(message: ChatMessage, participantId: string): boolean {
  return requestItemFor(message, participantId)?.deliver === "now";
}

/** What a request message asks of this member. */
export function requestItemFor(message: ChatMessage, participantId: string): ChatParticipantRequestItem | undefined {
  return message.metadata?.participantRequest?.items.find((item) => item.targetParticipantId === participantId);
}
