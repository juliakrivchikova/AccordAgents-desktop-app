import { useMemo } from "react";

import { chatAwaitingItems, chatPinnedRowIds, type ChatAwaitingItem } from "../../../shared/awaitingItems";
import { memberSessionApprovals } from "../../../shared/memberSessionCards";
import type { ChatAppToolApproval, ChatMessage } from "../../../shared/types";
import { useReplyCardPlacement } from "./chat-reply-cards";
import { useStableJsonValue } from "./chat-sessions-links";

/**
 * A member's cards in its own session, as on the main timeline
 * (shared/memberSessionCards.ts): waiting ones pinned above its composer
 * (`awaiting`): its questions, permissions, plans, choices and urgent alerts
 * not yet Got it; an alert has no row meanwhile (`pinnedIds`). Answered ones
 * inside the reply whose turn asked them (`byMessageId`), the rest rows of
 * their own where they were asked (`unplaced`).
 */
export interface MemberSessionCards {
  awaiting: readonly ChatAwaitingItem[];
  pinnedIds: ReadonlySet<string>;
  byMessageId: ReadonlyMap<string, readonly ChatAppToolApproval[]>;
  unplaced: readonly ChatAppToolApproval[];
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
