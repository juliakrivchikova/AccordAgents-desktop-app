import { compactCommandText } from "../../shared/compactCommand";
import type { ChatMessage, ChatSkillMention, Conversation, RepoFileMention } from "../../shared/types";

/** Slash-compact commands create a compaction card rather than a user bubble,
 *  and image-only sends wait for backend attachment IDs so no blank bubble flashes. */
export function isOptimisticSendContent(
  content: string,
  hasImages: boolean,
  hasSkills: boolean,
  hasFiles: boolean
): boolean {
  const trimmed = content.trim();
  if (!trimmed && !hasSkills) {
    return false;
  }
  if (hasImages || hasSkills || hasFiles) {
    return true;
  }
  return !compactCommandText(trimmed);
}

export function buildOptimisticUserMessage(input: {
  id: string;
  content: string;
  threadId?: string;
  parentMessageId?: string;
  chatThreadRootId?: string;
  skillMentions?: ChatSkillMention[];
  repoFileMentions?: RepoFileMention[];
  targetParticipantIds?: string[];
}): ChatMessage {
  const trimmed = input.content.trim();
  const displayContent = trimmed || (input.skillMentions?.length ? "Use the selected skill(s)." : "");
  const threadId = input.threadId?.trim() || input.id;
  return {
    id: input.id,
    role: "user",
    content: displayContent,
    createdAt: new Date().toISOString(),
    status: "done",
    metadata: {
      threadId,
      ...(input.parentMessageId ? { parentMessageId: input.parentMessageId } : {}),
      ...(input.chatThreadRootId ? { chatThreadRootId: input.chatThreadRootId } : {}),
      ...(input.skillMentions?.length ? { skillMentions: input.skillMentions } : {}),
      ...(input.repoFileMentions?.length ? { repoFileMentions: input.repoFileMentions } : {}),
      ...(input.targetParticipantIds?.length ? { askedParticipantIds: input.targetParticipantIds } : {})
    }
  };
}

export function recordOptimisticMessage(
  store: Map<string, ChatMessage[]> | undefined,
  conversationId: string,
  message: ChatMessage
): void {
  if (!store) return;
  const current = store.get(conversationId) ?? [];
  if (current.some((item) => item.id === message.id)) return;
  store.set(conversationId, [...current, message]);
}

export function clearOptimisticMessage(
  store: Map<string, ChatMessage[]> | undefined,
  conversationId: string,
  messageId: string
): void {
  if (!store) return;
  const current = store.get(conversationId);
  if (!current) return;
  const next = current.filter((item) => item.id !== messageId);
  if (next.length === 0) store.delete(conversationId);
  else store.set(conversationId, next);
}

/** Removes optimistic entries that are now present in a backend payload (`update.messages`),
 *  returning any still-uncommitted optimistic messages for this chat. */
export function pruneCommittedOptimisticMessages(
  store: Map<string, ChatMessage[]> | undefined,
  conversationId: string,
  backendMessages: readonly ChatMessage[]
): ChatMessage[] | undefined {
  if (!store) return undefined;
  const current = store.get(conversationId);
  if (!current || current.length === 0) return undefined;
  const committedIds = new Set(backendMessages.map((item) => item.id));
  const remaining = current.filter((item) => !committedIds.has(item.id));
  if (remaining.length === 0) {
    store.delete(conversationId);
    return undefined;
  }
  if (remaining.length !== current.length) {
    store.set(conversationId, remaining);
  }
  return remaining;
}

/** Strips uncommitted optimistic messages from `current` before passing it to
 *  `applyConversationUpdate`, so delta merges never treat them as older persisted rows. */
export function withoutOptimisticMessages(
  conversation: Conversation | undefined,
  optimistic: readonly ChatMessage[] | undefined
): Conversation | undefined {
  if (!conversation || !optimistic || optimistic.length === 0) return conversation;
  const pendingIds = new Set(optimistic.map((item) => item.id));
  if (!conversation.messages.some((item) => pendingIds.has(item.id))) return conversation;
  return { ...conversation, messages: conversation.messages.filter((item) => !pendingIds.has(item.id)) };
}

export function withOptimisticMessages(
  conversation: Conversation,
  optimistic: readonly ChatMessage[] | undefined
): Conversation {
  if (!optimistic || optimistic.length === 0) return conversation;
  const existingIds = new Set(conversation.messages.map((item) => item.id));
  const pending = optimistic.filter((item) => !existingIds.has(item.id));
  if (pending.length === 0) return conversation;
  return { ...conversation, messages: [...conversation.messages, ...pending] };
}

export function withoutOptimisticMessage(conversation: Conversation, messageId: string): Conversation {
  if (!conversation.messages.some((item) => item.id === messageId)) return conversation;
  return { ...conversation, messages: conversation.messages.filter((item) => item.id !== messageId) };
}
