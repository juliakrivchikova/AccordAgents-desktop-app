import { createContext, useMemo } from "react";

import { chatWorkWaitsForUser } from "../../../shared/chatWaitsForUser";
import { sessionsMembersWaitingSince, type SessionsWaitingApproval } from "../../../shared/mainSessionView";
import type { Conversation } from "../../../shared/types";

/** The open chat's members whose turn waits for the User's answer on her
 *  card (useChatWorkHeld): a reply of theirs in progress shows its current
 *  step still. */
export const ChatMembersWaitingForUserContext = createContext<ReadonlySet<string>>(new Set());

/**
 * What of the open chat's work waits for the User's answer on a card that
 * holds its turn (her question, permission or plan approval; the User,
 * 2026-12-03: held by her card is waiting, not working). `all`: every member
 * at work waits for her (chatWorkWaitsForUser, as the chat list says), so the
 * composer's Send keeps its arrow and the classic view's running pill says
 * it waits for her. `members`: each member whose turn waits for her, the
 * sessions view's own (`sessionsHeld`) or, in the classic view, worked out
 * by the same rule. It keeps its identity while the same members wait, so
 * the rows reading it are not drawn again on every update of the chat.
 */
export function useChatWorkHeld(
  conversation: Pick<Conversation, "metadata" | "messages">,
  sessionsHeld: ReadonlySet<string> | undefined,
  runIds: readonly string[]
): { all: boolean; members: ReadonlySet<string> } {
  const { messages, metadata } = conversation;
  const all = useMemo(() => chatWorkWaitsForUser({ messages, metadata }), [messages, metadata]);
  const approvals = metadata.pendingAppToolApprovals;
  const runKey = runIds.join("\u0000");
  const classic = sessionsHeld === undefined;
  const classicHeld = useMemo(() => {
    if (!classic) return [];
    const cards = Array.isArray(approvals) ? approvals as SessionsWaitingApproval[] : undefined;
    return [...sessionsMembersWaitingSince(messages, cards, new Set(runKey ? runKey.split("\u0000") : [])).keys()];
  }, [approvals, classic, messages, runKey]);
  const key = [...(sessionsHeld ?? classicHeld)].sort().join("\u0000");
  const members = useMemo<ReadonlySet<string>>(() => new Set(key ? key.split("\u0000") : []), [key]);
  return useMemo(() => ({ all, members }), [all, members]);
}
