import { ACCORD_CLOSED_SOURCE } from "../../shared/accordProgress";
import { ARTIFACT_NOTE_MESSAGE_SOURCE } from "../../shared/artifacts";
import type { ChatMessage, ChatParticipantRequestBatch } from "../../shared/types";
import type { Card } from "../protocol/cards";
import type { Row } from "./rows";

/** A chat's rows as the computer holds messages: what the shared rules read. `cards`: those that wait for her. */
export const messagesOf = (rows: readonly Row[], cards: readonly Card[]): ChatMessage[] => {
  const choices = new Map(cards.filter((card) => card.kind === "choice").map((card) => [card.sourceMessageId, card]));
  return rows.map((row) => messageOf(row, choices.get(idOf(row))));
};

export const idOf = (row: Row): string => row.messageId ?? row.id;

const messageOf = (row: Row, choice: Card | undefined): ChatMessage => ({
  id: idOf(row),
  role: row.role === "you" ? "user" : row.script ? "script" : row.role,
  content: row.content,
  createdAt: row.createdAt,
  status: row.status,
  ...(row.participantId ? { participantId: row.participantId } : {}),
  ...(row.participantLabel ? { participantLabel: row.participantLabel } : {}),
  metadata: {
    ...(row.hidden ? { hiddenFromTimeline: true } : {}),
    ...(row.stopped ? { terminalReason: "user-stopped" } : {}),
    ...(row.turnContinues ? { turnContinues: true } : {}),
    ...(row.requestAnswer ? { requestAnswer: row.requestAnswer } : {}),
    // Of a request the server sends what the rules read.
    ...(row.participantRequest ? { participantRequest: row.participantRequest as Partial<ChatParticipantRequestBatch> as ChatParticipantRequestBatch } : {}),
    ...(choice ? { pendingChoice: { id: choice.id, title: choice.title, question: choice.summary, options: choice.options, status: "pending" } } : {}),
    ...(row.role !== "you" && row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    ...(row.accordLaunchMessageId ? { appMessageSource: ARTIFACT_NOTE_MESSAGE_SOURCE, accordLaunchMessageId: row.accordLaunchMessageId, accordLaunch: row.accordLaunch } : {}),
    ...(row.accordClosed ? { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: row.accordClosed } : {}),
    ...(row.accordLaunchByMainSession ? { accordLaunchByMainSession: true } : {}),
    ...(row.workedMs !== undefined ? { workedMs: row.workedMs } : {}),
    ...(row.queued ? { turnQueued: true } : {}),
    ...(row.runId ? { runId: row.runId } : {}),
    ...(row.startedAt ? { turnStartedAt: row.startedAt } : {})
  }
});
