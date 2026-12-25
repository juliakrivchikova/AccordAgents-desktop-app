import { hubTurnRunId } from "../../shared/hubOps";
import { chatViewFor } from "../../shared/mainSession";
import { sessionsMembersWaitingOnOwnRequests } from "../../shared/mainSessionView";
import type { ChatMessage } from "../../shared/types";
import { isRunning } from "../data/page";
import type { Chat } from "../protocol/chats";
import { isKind, type QueueEntry, type TurnName } from "../queue/entry";
import { turnOf } from "../queue/operations";
import type { Row } from "./rows";

/** The chat's main session while it is a member: such a chat speaks of sessions, any other of members. */
export const mainSessionOf = (chat: Chat): string | undefined => {
  const participants = (chat.members ?? []).map(({ id }) => ({ id }));
  return chatViewFor({ mainSessionParticipantId: chat.mainSessionParticipantId, participants }) === "sessions" ? chat.mainSessionParticipantId : undefined;
};

/** What a Stop of a member stops: its turns, also those not begun, and its waiting for answers to its own requests. */
export interface MemberStop {
  turns: Array<TurnName & { rowRunId?: string }>;
  requests: string[];
  /** She has stopped all of it, and it has not ended yet. */
  sent: boolean;
}

/** A turn her message asked for is waited for so long: its member's device may never come back. */
const ASKED_KEPT_MS = 30 * 60_000;

/** The turns a message of hers asked of the member and its device has not taken, by the server's word or, while it is still on its way there, by whom it goes to. */
const askedBy = (row: Row, memberId: string): TurnName[] => {
  const messageId = row.messageId ?? row.id;
  const isAsked = row.turns?.some((turn) => turn.participantId === memberId && turn.state === "requested")
    ?? (row.sending !== undefined && row.sending.status !== "refused" && row.addressees?.includes(memberId));
  return isAsked ? [{ runId: hubTurnRunId(messageId, memberId), messageId, participantId: memberId }] : [];
};

/** Undefined: it does nothing that could be stopped. */
export const stopOf = ({ chat, rows, entries }: { chat: Chat; rows: readonly Row[]; entries: readonly QueueEntry[] }, memberId: string, now: number): MemberStop | undefined => {
  const its = rows.filter((row) => row.participantId === memberId);
  const begun = its.flatMap((row) => turnOf(row, chat.members ?? []) ?? []);
  const running = its.filter(isRunning).flatMap((row) => turnOf(row, chat.members ?? []) ?? []);
  const asked = rows.filter((row) => row.role === "you" && now - Date.parse(row.createdAt) < ASKED_KEPT_MS).flatMap((row) => askedBy(row, memberId))
    .filter((turn) => !begun.some(({ runId }) => runId === turn.runId));
  // The rule reads no more of a message than this.
  const messages = rows.map(({ messageId, id, participantRequest, requestAnswer }) => ({ id: messageId ?? id, metadata: { participantRequest, requestAnswer } })) as ChatMessage[];
  const requests = sessionsMembersWaitingOnOwnRequests(messages).get(memberId)?.requestMessageIds ?? [];
  if (running.length + asked.length + requests.length === 0) return undefined;

  const stops = entries.filter((entry) => entry.conversationId === chat.id && entry.status !== "refused");
  const stoppedRuns = new Set(stops.flatMap((entry) => isKind(entry, "turn.stop") && !entry.payload.sendNow ? entry.payload.runId : []));
  const stoppedRequests = new Set(stops.flatMap((entry) => isKind(entry, "request.stop") && entry.payload.participantId === memberId ? entry.payload.requestMessageId : []));
  const left = { turns: [...running, ...asked].filter(({ runId }) => !stoppedRuns.has(runId)), requests: requests.filter((id) => !stoppedRequests.has(id)) };
  return { ...left, sent: left.turns.length + left.requests.length === 0 };
};
