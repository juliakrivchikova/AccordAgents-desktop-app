import { isReplyBeingWritten } from "./timelineBottom";
import { usedApprovalInTimeline } from "./usedCardView";
import type { ChatAppToolApproval, ChatMessage } from "./types";

/*
 * Where a member's cards stand in the sessions view (the User, 2026-12-18:
 * «Всё в обоих»: every card a member asks stands in its session and on the
 * main timeline, waiting and answered; an answer in either place closes it in
 * both, since both draw the chat's one card).
 */

/** The cards this member asked of the chat's (`approvals`), less those the
 *  sessions view never shows (`hides`), split into waiting and answered. */
export function memberSessionApprovals(
  approvals: readonly ChatAppToolApproval[],
  memberId: string | undefined,
  hides: (approval: ChatAppToolApproval) => boolean
): { pending: ChatAppToolApproval[]; answered: ChatAppToolApproval[] } {
  const own = memberId ? approvals.filter((approval) => approval.requesterParticipantId === memberId && !hides(approval)) : [];
  return {
    pending: own.filter((approval) => approval.status === "pending"),
    answered: own.filter(usedApprovalInTimeline)
  };
}

/** The replies of the main timeline an answered card may stand inside: in
 *  the sessions view only the main session's are drawn whole there, so a
 *  member's card is a row of its own on it (its turn is there at most as its
 *  card or its changed files) and inside its reply in the member's session. */
export function mainTimelineCardHolders(messages: readonly ChatMessage[], mainSessionId: string | undefined): readonly ChatMessage[] {
  return mainSessionId ? messages.filter((message) => message.role !== "participant" || message.participantId === mainSessionId) : messages;
}

/** A row of a member's session: a message, or an answered card of it no
 *  reply there holds. */
export type MemberSessionEntry =
  | { kind: "message"; id: string; message: ChatMessage }
  | { kind: "card"; id: string; approval: ChatAppToolApproval };

/**
 * Its messages in the order drawn with each unplaced card among them where it
 * was asked: before the first message made after it, never below a reply
 * still being written (those stay last, timelineBottom.ts), else at the end.
 */
export function memberSessionEntries(messages: readonly ChatMessage[], cards: readonly ChatAppToolApproval[]): MemberSessionEntry[] {
  const entries: MemberSessionEntry[] = [];
  const queue = [...cards].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  let next = 0;
  for (const message of messages) {
    const bottom = isReplyBeingWritten(message);
    while (next < queue.length && (bottom || queue[next]!.createdAt < message.createdAt)) {
      const card = queue[next++]!;
      entries.push({ kind: "card", id: `card:${card.id}`, approval: card });
    }
    entries.push({ kind: "message", id: message.id, message });
  }
  for (; next < queue.length; next += 1) {
    const card = queue[next]!;
    entries.push({ kind: "card", id: `card:${card.id}`, approval: card });
  }
  return entries;
}
