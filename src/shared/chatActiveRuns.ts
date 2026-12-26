import { readActiveRunOwnerIds, readActiveRunParticipants, readParticipantCompactions } from "./chatRunState";
import type { ChatMessage, Conversation } from "./types";

export interface ActiveChatRunSummary {
  runIds: string[];
  participantIdsByRunId: Map<string, string>;
  runIdsByParticipantId: Map<string, string[]>;
  participantIds: string[];
  unresolvedRunIds: string[];
}

type ConversationRunState = Pick<Conversation, "metadata" | "messages">;

/** A member's reply that has not ended yet, wherever its turn runs: here, or
 *  on a machine for a turn asked from the phone, where this device holds no
 *  run of its own and the reply is the only sign of the work. The chat list
 *  (`ConversationSummary.replyPending`, `StorageService.listConversations`)
 *  states the same rule in SQL. */
export function isPendingReply(message: Pick<ChatMessage, "role" | "status">): boolean {
  return message.role === "participant" && message.status === "pending";
}

/** A member's choice card that still waits for the User's answer: not one
 *  she answered on her server that the member's machine has not applied yet. */
export function isWaitingChoice(message: Pick<ChatMessage, "role" | "metadata">): boolean {
  return message.role === "participant" && message.metadata?.pendingChoice?.status === "pending" &&
    message.metadata?.serverCard?.state !== "answered";
}

/** Whether a card in the chat waits for the User: a choice card, or one of
 *  the cards above the composer. A question that blocks a task and a
 *  proposal wait after their turn is over, when nobody works in the chat
 *  (`chatWorkWaitsForUser` is about work a card holds). The chat list
 *  (`ConversationSummary.waitingChoice`, `StorageService.listConversations`)
 *  states the same rule in SQL. */
export function chatCardWaits(conversation: ConversationRunState): boolean {
  const approvals = conversation.metadata?.pendingAppToolApprovals;
  return (Array.isArray(approvals) && approvals.some((approval) => approval?.status === "pending")) || conversation.messages.some(isWaitingChoice);
}

export function activeRunIdsForConversation(conversation: ConversationRunState): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const addRunId = (value: unknown): void => {
    const id = typeof value === "string" ? value.trim() : "";
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  // A stored run id with no owner record, no participant attribution, no live
  // remote handle, and no pending message is a leftover from an interrupted
  // cleanup: nothing can stop or attribute it, so counting it makes the
  // composer pill claim more active runs than members are actually running.
  const pendingRunIds = new Set<string>();
  for (const message of conversation.messages) {
    if (isPendingReply(message)) {
      const id = typeof message.metadata?.runId === "string" ? message.metadata.runId.trim() : "";
      if (id) {
        pendingRunIds.add(id);
      }
    }
  }
  const ownerRunIds = readActiveRunOwnerIds(conversation.metadata);
  const attributedRunIds = readActiveRunParticipants(conversation.metadata);
  const backed = (value: unknown): boolean => {
    const id = typeof value === "string" ? value.trim() : "";
    return Boolean(id) && (
      ownerRunIds.has(id) ||
      attributedRunIds.has(id) ||
      pendingRunIds.has(id) ||
      hasNonTerminalRemoteRunHandle(conversation.metadata, id)
    );
  };

  const active = conversation.metadata.activeRunIds;
  if (Array.isArray(active)) {
    for (const id of active) {
      if (backed(id)) {
        addRunId(id);
      }
    }
  }

  if (backed(conversation.metadata.runId)) {
    addRunId(conversation.metadata.runId);
  }

  // Pending participant messages are intentionally included so the composer pill
  // remains visible while a legacy or partially-hydrated run is still streaming.
  for (const id of pendingRunIds) {
    addRunId(id);
  }

  return ids;
}

function hasNonTerminalRemoteRunHandle(metadata: Record<string, unknown>, runId: string): boolean {
  const handles = metadata.remoteRunHandles;
  if (!handles || typeof handles !== "object" || Array.isArray(handles)) {
    return false;
  }
  const raw = (handles as Record<string, unknown>)[runId];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const status = (raw as Record<string, unknown>).status;
  return status !== "completed" && status !== "failed" && status !== "cancelled";
}

export function activeRunSummaryForConversation(conversation: ConversationRunState): ActiveChatRunSummary {
  const runIds = activeRunIdsForConversation(conversation);
  const liveRunIds = new Set(runIds);
  const participantIds = chatParticipantIds(conversation);
  const participantIdsByRunId = new Map<string, string>();

  const setParticipant = (runId: string, participantId: string): void => {
    if (!liveRunIds.has(runId) || participantIdsByRunId.has(runId) || !participantIds.has(participantId)) {
      return;
    }
    participantIdsByRunId.set(runId, participantId);
  };

  for (const [runId, participantId] of readActiveRunParticipants(conversation.metadata)) {
    setParticipant(runId, participantId);
  }

  for (const [runId, participantId] of activeRemoteRunParticipants(conversation.metadata, liveRunIds)) {
    setParticipant(runId, participantId);
  }

  // A member's compaction is its run: its Stop reaches it.
  for (const [participantId, state] of Object.entries(readParticipantCompactions(conversation.metadata))) {
    setParticipant(state.runId, participantId);
  }

  for (const message of conversation.messages) {
    if (!isPendingReply(message) || !message.participantId) {
      continue;
    }
    const runId = typeof message.metadata?.runId === "string" ? message.metadata.runId.trim() : "";
    if (runId) {
      setParticipant(runId, message.participantId);
    }
  }

  const seenParticipantIds = new Set<string>();
  const activeParticipantIds: string[] = [];
  const runIdsByParticipantId = new Map<string, string[]>();
  const unresolvedRunIds: string[] = [];
  for (const runId of runIds) {
    const participantId = participantIdsByRunId.get(runId);
    if (!participantId) {
      unresolvedRunIds.push(runId);
      continue;
    }
    runIdsByParticipantId.set(participantId, [
      ...(runIdsByParticipantId.get(participantId) ?? []),
      runId
    ]);
    if (!seenParticipantIds.has(participantId)) {
      seenParticipantIds.add(participantId);
      activeParticipantIds.push(participantId);
    }
  }

  return {
    runIds,
    participantIdsByRunId,
    runIdsByParticipantId,
    participantIds: activeParticipantIds,
    unresolvedRunIds
  };
}

/** The ids of the chat's members. */
export function chatParticipantIds(conversation: Pick<Conversation, "metadata">): Set<string> {
  const participants = conversation.metadata.participants;
  const ids = new Set<string>();
  if (!Array.isArray(participants)) {
    return ids;
  }
  for (const item of participants) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const id = (item as { id?: unknown }).id;
    if (typeof id === "string" && id.trim()) {
      ids.add(id);
    }
  }
  return ids;
}

function activeRemoteRunParticipants(metadata: Record<string, unknown>, liveRunIds: Set<string>): Map<string, string> {
  const handles = metadata.remoteRunHandles;
  const participants = new Map<string, string>();
  if (!handles || typeof handles !== "object" || Array.isArray(handles)) {
    return participants;
  }
  for (const [runId, raw] of Object.entries(handles as Record<string, unknown>)) {
    if (!liveRunIds.has(runId) || !raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const record = raw as Record<string, unknown>;
    if (record.status === "completed" || record.status === "failed" || record.status === "cancelled") {
      continue;
    }
    const participantId = typeof record.participantId === "string" ? record.participantId.trim() : "";
    if (participantId) {
      participants.set(runId, participantId);
    }
  }
  return participants;
}
