import {
  chatInferredParticipantRequestBatchesByTrigger as sharedInferredParticipantRequestBatchesByTrigger,
  chatMessageHiddenFromTimeline,
  chatMessageVisualThreadRootId,
  chatParticipantRequestReplyRootMap
} from "../../../shared/chatParticipantRequestThreads";
import { accordFoldedMessageIds, isRepeatedAccordClosedLine } from "../../../shared/accordProgress";
import { sessionsCompactionLineOf } from "../../../shared/mainSession";
import { turnFinishedNoteOf } from "../../../shared/turnFinishedNoteSource";
import { isEmptyFinishedReply } from "../../../shared/turnContinues";
import type { ChatMessage, ChatParticipantRequestBatch, Conversation } from "../../../shared/types";

const SHOW_CHAT_SYSTEM_MESSAGES = import.meta.env.VITE_ACCORD_AGENTS_SHOW_SYSTEM_MESSAGES === "1";

// Renderer-only indexes keyed by React's immutable message array, avoiding
// O(N^2) scans across the timeline, sessions view and thread summaries without
// risking stale entries on main-process in-place mutations.
const threadRootIdsWithRepliesByMessages = new WeakMap<readonly ChatMessage[], Set<string>>();
const rendererMessagesByIdCache = new WeakMap<readonly ChatMessage[], Map<string, ChatMessage>>();
const rendererReplyRootMapCache = new WeakMap<readonly ChatMessage[], Map<string, string>>();

function rendererMessagesById(messages: readonly ChatMessage[]): ReadonlyMap<string, ChatMessage> {
  const cached = rendererMessagesByIdCache.get(messages);
  if (cached) {
    return cached;
  }
  const byId = new Map<string, ChatMessage>();
  for (const message of messages) {
    if (!byId.has(message.id)) {
      byId.set(message.id, message);
    }
  }
  rendererMessagesByIdCache.set(messages, byId);
  return byId;
}

function rendererReplyRootMap(conversation: Pick<Conversation, "messages">): Map<string, string> {
  const cached = rendererReplyRootMapCache.get(conversation.messages);
  if (cached) {
    return cached;
  }
  const roots = chatParticipantRequestReplyRootMap(conversation, rendererMessagesById(conversation.messages));
  rendererReplyRootMapCache.set(conversation.messages, roots);
  return roots;
}

function threadRootIdsWithReplies(messages: readonly ChatMessage[]): ReadonlySet<string> {
  const cached = threadRootIdsWithRepliesByMessages.get(messages);
  if (cached) {
    return cached;
  }
  const ids = new Set<string>();
  for (const reply of messages) {
    const rootId = reply.metadata?.chatThreadRootId;
    if (rootId && reply.id !== rootId) {
      ids.add(rootId);
    }
  }
  threadRootIdsWithRepliesByMessages.set(messages, ids);
  return ids;
}

/** A message the chat draws no row for, on the timeline or in a thread. A
 *  note of an Accord's document is one: its steps are on the Accord's card or
 *  in the document (accordProgress.ts). So is a finished reply with nothing
 *  in it (shared/turnContinues.ts). */
export function isChatMessageHiddenInChat(conversation: Pick<Conversation, "messages">, message: Conversation["messages"][number]): boolean {
  return chatMessageHiddenFromTimeline(conversation, message, {
    showSystemMessages: SHOW_CHAT_SYSTEM_MESSAGES,
    messagesById: rendererMessagesById(conversation.messages)
  }) ||
    (message.role === "system" && accordFoldedMessageIds(conversation.messages).has(message.id)) ||
    // An Accord closed on two devices at once: its first line is the one.
    (message.role === "system" && isRepeatedAccordClosedLine(conversation.messages, message)) ||
    // Kept when a thread starts at it: nothing else opens that thread.
    (isEmptyFinishedReply(message) && !threadRootIdsWithReplies(conversation.messages).has(message.id));
}

/** A message the sessions view draws no row for: what the chat hides, except
 *  the line a finished compaction left, which stays in that member's session
 *  there (sessionsCompactionLineOf). */
export function isChatMessageHiddenInSessions(conversation: Pick<Conversation, "messages">, message: Conversation["messages"][number]): boolean {
  if (sessionsCompactionLineOf(message) && message.metadata?.hiddenFromTimeline !== true) return false;
  return isChatMessageHiddenInChat(conversation, message);
}

/** A message drawn as a row of the chat's main timeline: shown, and not a thread reply. */
export function isChatTopLevelMessage(
  conversation: Pick<Conversation, "messages">,
  message: Conversation["messages"][number],
  participantRequestReplyRoots = rendererReplyRootMap(conversation)
): boolean {
  return !isChatMessageHiddenInChat(conversation, message) &&
    !chatMessageVisualThreadRootId(conversation, message, participantRequestReplyRoots, rendererMessagesById(conversation.messages));
}

export function chatTopLevelMessages(conversation: Conversation): Conversation["messages"] {
  const participantRequestReplyRoots = rendererReplyRootMap(conversation);
  return conversation.messages.filter((message) => isChatTopLevelMessage(conversation, message, participantRequestReplyRoots));
}

/** A thread under a message: every row the thread shows (`replies`), and
 *  the replies its count, avatars and time name (`countedReplies`,
 *  `latestReplyAt`) — a turn-finished note in the thread points back at a
 *  reply there and is no reply itself. */
export interface ChatThreadSummary {
  replies: Conversation["messages"];
  countedReplies: Conversation["messages"];
  latestReplyAt?: string;
}

export function chatThreadSummaryMap(conversation: Conversation): Map<string, ChatThreadSummary> {
  const summaries = new Map<string, ChatThreadSummary>();
  const latestReplyMs = new Map<string, number>();
  const createdAtMs = new Map<string, number>();
  const messagesById = rendererMessagesById(conversation.messages);
  const participantRequestReplyRoots = rendererReplyRootMap(conversation);
  for (const message of conversation.messages) {
    if (isChatMessageHiddenInChat(conversation, message)) {
      continue;
    }
    const rootId = chatMessageVisualThreadRootId(conversation, message, participantRequestReplyRoots, messagesById);
    if (!rootId) {
      continue;
    }
    const summary = summaries.get(rootId) ?? { replies: [], countedReplies: [] };
    const timestamp = Date.parse(message.createdAt);
    createdAtMs.set(message.id, timestamp);
    summary.replies.push(message);
    if (!turnFinishedNoteOf(message)) {
      summary.countedReplies.push(message);
      const currentLatest = latestReplyMs.get(rootId);
      if (currentLatest === undefined || timestamp > currentLatest) {
        latestReplyMs.set(rootId, timestamp);
        summary.latestReplyAt = message.createdAt;
      }
    }
    summaries.set(rootId, summary);
  }
  const byTime = (left: Conversation["messages"][number], right: Conversation["messages"][number]) =>
    (createdAtMs.get(left.id) ?? 0) - (createdAtMs.get(right.id) ?? 0);
  for (const summary of summaries.values()) {
    summary.replies.sort(byTime);
    summary.countedReplies.sort(byTime);
  }
  return summaries;
}

export function chatInferredParticipantRequestBatchesByTrigger(conversation: Conversation): Map<string, ChatParticipantRequestBatch[]> {
  return sharedInferredParticipantRequestBatchesByTrigger(conversation);
}

export function chatContinuedMentionRequestIds(conversation: Conversation): Set<string> {
  return new Set(
    conversation.messages
      .filter((message) => message.metadata?.approvedContinuation && message.metadata.sourceMessageId)
      .map((message) => message.metadata?.sourceMessageId as string)
  );
}

export function formatChatReplyDate(value: string): string {
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatChatChoiceReceiptTime(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true }).toUpperCase();
}
