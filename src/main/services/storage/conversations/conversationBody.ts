import type {
  ChatMessage, ChatParticipant, Conversation, ConversationMessagePage, ConversationMessagePageInfo
} from "../../../../shared/types";
import type { SavedMessageRow } from "../types";

const DEFAULT_MESSAGE_PAGE_LIMIT = 80;
const MAX_MESSAGE_PAGE_LIMIT = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

export function clearLegacyAccordState(metadata: Conversation["metadata"]): Conversation["metadata"] {
  const policies = Array.isArray(metadata.appToolApprovalPolicies)
    ? metadata.appToolApprovalPolicies.filter((policy) =>
        isRecord(policy) &&
        policy.capability !== "participants.request" &&
        policy.accordLaunchId === undefined &&
        policy.expiresAt === undefined
      )
    : undefined;
  const next = { ...metadata };
  delete next.accordLaunch;
  delete next.accordRun;
  if (policies) next.appToolApprovalPolicies = policies;
  return next;
}

export function nonTerminalRemoteRunIds(value: unknown): string[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([runId, raw]) => {
    if (!runId || !isRecord(raw)) return [];
    const host = isRecord(raw.worker) ? raw.worker.host : undefined;
    if (typeof host !== "string" || !host.trim()) return [];
    return raw.status === "completed" || raw.status === "failed" || raw.status === "cancelled" ? [] : [runId];
  });
}

export function withRemoteRunMetadata(metadata: Record<string, unknown>, runIds: string[]): Record<string, unknown> {
  if (runIds.length === 0) return metadata;
  const preferred = typeof metadata.runId === "string" && runIds.includes(metadata.runId) ? metadata.runId : runIds[0];
  return { ...metadata, running: true, runId: preferred, activeRunIds: runIds };
}

export function normalizeMessagePageLimit(limit: number | undefined): number {
  return Number.isFinite(limit) ? Math.max(1, Math.min(MAX_MESSAGE_PAGE_LIMIT, Math.floor(limit as number))) : DEFAULT_MESSAGE_PAGE_LIMIT;
}

export function isStoredChatParticipant(value: unknown): value is ChatParticipant {
  return isRecord(value) && typeof value.id === "string" && typeof value.handle === "string";
}

export function normalizePositiveInteger(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

export function conversationBody(conversation: Conversation): Conversation {
  return { ...conversation, messages: [] };
}

export function rowsMatchMessages(rows: SavedMessageRow[] | undefined, messages: ChatMessage[]): rows is SavedMessageRow[] {
  return Boolean(rows && rows.length === messages.length && rows.every((row, index) => row.index === index && row.id === messages[index].id));
}

export function messagePageInfo({ oldestSequence, newestSequence, hasMoreBefore, totalMessages }: ConversationMessagePage): ConversationMessagePageInfo {
  return { oldestSequence, newestSequence, hasMoreBefore, totalMessages };
}
