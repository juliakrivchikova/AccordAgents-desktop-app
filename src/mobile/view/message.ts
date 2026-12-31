import type { ChatMessage, ChatMessageMetadata } from "../../shared/types";
import type { Card } from "../protocol/cards";
import type { Row } from "./rows";

/** A chat's rows as the computer holds messages: what the shared rules read. `cards`: those that wait for her. */
export const messagesOf = (rows: readonly Row[], cards: readonly Card[]): ChatMessage[] => {
  const choices = new Set(cards.filter((card) => card.kind === "choice").map((card) => card.sourceMessageId));
  return rows.map((row) => messageOf(row, choices.has(row.id)));
};

/** The only part of a choice the shared rules ask a phone about: that it still waits. */
const WAITING_CHOICE = { status: "pending" } as ChatMessageMetadata["pendingChoice"];

/** Only a title the main session gave names a member: one the server made of a task's text would rename it with every follow-up. */
const requestOf = (batch: NonNullable<Row["participantRequest"]>): ChatMessageMetadata["participantRequest"] =>
  ({ ...batch, items: batch.items.map(({ titled, ...item }) => titled ? item : { ...item, title: undefined }) }) as ChatMessageMetadata["participantRequest"];

const messageOf = (row: Row, asks: boolean): ChatMessage => {
  const isMember = row.role === "participant" && !row.script;
  const isLine = row.role === "system";
  // The rules read more of a phone's message than the desktop's type names.
  const metadata: ChatMessageMetadata & { answersMessageId?: string; deliveryTargets?: string[] } = {
    threadId: row.threadId,
    chatThreadRootId: row.threadRootId,
    hiddenFromTimeline: row.hidden,
    terminalReason: row.stopped ? "user-stopped" : undefined,
    turnContinues: row.turnContinues,
    selfCompaction: row.goesOnCompacted ? { state: "waiting" } : undefined,
    requestAnswer: row.requestAnswer,
    deliveryTargets: row.addressees,
    participantRequest: row.participantRequest && requestOf(row.participantRequest),
    pendingChoice: isMember && asks ? WAITING_CHOICE : undefined,
    sourceMessageId: row.role === "you" ? undefined : row.sourceMessageId,
    combinedRequestMessageIds: row.combinedRequestMessageIds,
    answersMessageId: row.answersMessageId,
    turnFinishedNote: isLine ? row.finishedNote : undefined,
    appMessageSource: isLine && row.finishedNote ? "app_turn_finished_note" : undefined,
    compaction: isLine && row.compaction ? { triggeredBy: "user", instructionsProvided: false, outcome: "completed", ...row.compaction } : undefined,
    taskNotice: isLine ? row.taskNotice as ChatMessageMetadata["taskNotice"] : undefined,
    takenBack: row.takenBack,
    accordLaunchByMainSession: row.accordLaunchByMainSession,
    ...(isMember && row.urgentAlert ? { serverWriter: "server", urgentAlert: row.urgentAlert as ChatMessageMetadata["urgentAlert"] } : {}),
    workedMs: row.workedMs,
    turnQueued: row.status === "pending" ? row.queued : undefined,
    // The server names a message that no run wrote by its own id: read as a run, it would end the turn it was written in.
    runId: row.runId === row.id ? undefined : row.runId,
    turnStartedAt: row.startedAt,
    turnBeganAt: row.turnBeganAt,
    takenAt: row.placedAt
  };
  return {
    id: row.id,
    role: row.role === "you" ? "user" : row.script ? "script" : row.role,
    content: row.content,
    createdAt: row.createdAt,
    status: row.status,
    participantId: row.participantId,
    participantLabel: row.participantLabel,
    metadata
  };
};
