/** Which messages waiting for a member go out in one turn with the message
 *  whose turn begins, and in what order (TurnQueue.takeTogether). */

import type { ChatMessage, ChatParticipantRequestItem } from "../../../../shared/types";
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

const sentAtMs = (message: ChatMessage): number => Date.parse(message.createdAt) || 0;

/** In the order they were sent (all by one member, on one clock). */
export function inSendOrder(messages: readonly ChatMessage[]): ChatMessage[] {
  return [...messages].sort((left, right) => sentAtMs(left) - sentAtMs(right));
}

/** The messages of a turn as the member reads them: an urgent request comes
 *  after the earlier ones it took along, any other message before those that
 *  waited behind it. */
export function readingOrder(lead: ChatMessage, others: readonly ChatMessage[], participantId: string): ChatMessage[] {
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
