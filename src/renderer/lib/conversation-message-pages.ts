import type {
  ChatMessage,
  Conversation,
  ConversationMessagePage,
  ConversationMessagePageInfo
} from "../../shared/types";
import { CONVERSATION_UPDATE_TAIL_SIZE, fullListMessagePageInfo } from "../../shared/conversationUpdates";

export const CONVERSATION_MESSAGE_PAGE_SIZE = CONVERSATION_UPDATE_TAIL_SIZE;

export function fullConversationMessagePageInfo(conversation: Conversation): ConversationMessagePageInfo {
  return fullListMessagePageInfo(conversation.messages.length);
}

export function prependMissingMessages(currentMessages: ChatMessage[], olderMessages: ChatMessage[]): ChatMessage[] {
  const currentIds = new Set(currentMessages.map((message) => message.id));
  const missingOlderMessages = olderMessages.filter((message) => !currentIds.has(message.id));
  return [...missingOlderMessages, ...currentMessages];
}

export function mergeMissingMessagesByCreatedAt(currentMessages: ChatMessage[], incomingMessages: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of currentMessages) {
    byId.set(message.id, message);
  }
  for (const message of incomingMessages) {
    byId.set(message.id, message);
  }
  return [...byId.values()].sort((left, right) => {
    const timeDelta = Date.parse(left.createdAt) - Date.parse(right.createdAt);
    return timeDelta || left.id.localeCompare(right.id);
  });
}

/** A chat's older messages, from `beforeSequence` down to this one: whole
 *  pages, since a page capped by bytes would only take more requests. None
 *  when it is not among them, or nobody waits for it any more. */
export async function readMessagesDownTo(
  conversationId: string, beforeSequence: number, messageId: string, isCurrent: () => boolean
): Promise<{ messages: ChatMessage[]; lastPage: ConversationMessagePage; acknowledge: () => void } | undefined> {
  const target = await window.consensus.listConversationMessages({ conversationId, aroundMessageId: messageId, limit: 1 });
  const targetSequence = target.newestSequence;
  if (targetSequence === undefined) return undefined;
  const messages: ChatMessage[] = [];
  let nextMessageId: string | null = null;
  let before: number | undefined = beforeSequence;
  while (before !== undefined && before > targetSequence && isCurrent()) {
    const page: ConversationMessagePage = await window.consensus.listConversationMessages({
      conversationId, beforeSequence: before, limit: CONVERSATION_MESSAGE_PAGE_SIZE, fullPage: true
    });
    if (page.messages.length === 0) return undefined;
    if (!messages.length) nextMessageId = page.nextMessageId ?? null;
    messages.unshift(...page.messages);
    if (page.messages.some((message) => message.id === messageId)) {
      return {
        messages, lastPage: page,
        acknowledge: () => window.consensus.acknowledgeConversationPage?.(conversationId, messages.map((message) => message.id), nextMessageId)
      };
    }
    before = page.hasMoreBefore ? page.oldestSequence : undefined;
  }
  return undefined;
}

export function mergeLoadedMessagePage(
  current: ConversationMessagePageInfo | undefined,
  page: ConversationMessagePage
): ConversationMessagePageInfo {
  return {
    oldestSequence: page.oldestSequence ?? current?.oldestSequence,
    newestSequence: current?.newestSequence ?? page.newestSequence,
    hasMoreBefore: page.hasMoreBefore,
    totalMessages: page.totalMessages
  };
}
