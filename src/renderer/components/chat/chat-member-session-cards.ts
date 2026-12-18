import { useMemo } from "react";

import { isReplyBeingWritten } from "../../../shared/timelineBottom";
import { usedApprovalInTimeline } from "../../../shared/usedCardView";
import type { ChatAppToolApproval, ChatMessage } from "../../../shared/types";
import { chatAwaitingItems, chatPinnedRowIds, type ChatAwaitingItem } from "./chat-awaiting-items";
import { useReplyCardPlacement } from "./chat-reply-cards";
import { useStableJsonValue } from "./chat-sessions-links";

/**
 * A member's cards in its own session, as on the main timeline (the User,
 * 2026-12-18: «Всё в обоих»: every card a member asks stands in both, waiting
 * and answered, as its urgent alert does; an answer in either place closes it
 * in both, since both draw the chat's one card):
 * - waiting ones pinned above its composer (`awaiting`), as the main
 *   timeline pins them above its own: its questions, permissions and plans
 *   (the chat's pendingAppToolApprovals it asked), its choices and its
 *   urgent alerts whose Got it is not pressed yet; an alert has no row in
 *   its timeline meanwhile (`pinnedIds`), a choice's reply keeps its words;
 * - answered ones inside the reply whose turn asked them (`byMessageId`, as
 *   chatReplyCardPlacement places them on the main timeline), the rest rows
 *   of their own by when they were asked (`unplaced`).
 */
export interface MemberSessionCards {
  awaiting: readonly ChatAwaitingItem[];
  pinnedIds: ReadonlySet<string>;
  byMessageId: ReadonlyMap<string, readonly ChatAppToolApproval[]>;
  unplaced: readonly ChatAppToolApproval[];
}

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

export function useMemberSessionCards(input: {
  memberId: string | undefined;
  /** Its session's messages, in the order drawn. */
  messages: readonly ChatMessage[];
  approvals: readonly ChatAppToolApproval[];
  hides: (approval: ChatAppToolApproval) => boolean;
}): MemberSessionCards {
  const { memberId, messages, approvals, hides } = input;
  const split = useMemo(() => memberSessionApprovals(approvals, memberId, hides), [approvals, hides, memberId]);
  // The same lists while their cards are the same: the chat's metadata is a
  // new object on every update.
  const pending = useStableJsonValue(split.pending, JSON.stringify(split.pending));
  const answered = useStableJsonValue(split.answered, JSON.stringify(split.answered));
  const awaiting = useMemo(
    () => chatAwaitingItems(messages.filter((message) => message.participantId === memberId), pending),
    [memberId, messages, pending]
  );
  const pinnedIds = useMemo(() => chatPinnedRowIds(awaiting, undefined), [awaiting]);
  const placed = useReplyCardPlacement(messages, answered);
  return useMemo(() => ({ awaiting, pinnedIds, byMessageId: placed.byMessageId, unplaced: placed.unplaced }), [awaiting, pinnedIds, placed]);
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
 * still being written (those stay last, shared/timelineBottom.ts), else at
 * the end.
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
