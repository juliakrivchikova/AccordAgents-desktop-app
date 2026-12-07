import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import type { ChatMessage, ChatParticipantRequestBatch, Conversation } from "./types";

// Indexed once per message array (replaced on update, never shrunk in place;
// length check guards tests that push in place).
const messagesByIdCache = new WeakMap<readonly ChatMessage[], { length: number; byId: Map<string, ChatMessage> }>();
const replyRootMapCache = new WeakMap<readonly ChatMessage[], { length: number; roots: Map<string, string> }>();

function messagesByIdIndex(messages: readonly ChatMessage[]): Map<string, ChatMessage> {
  const cached = messagesByIdCache.get(messages);
  if (cached && cached.length === messages.length) {
    return cached.byId;
  }
  const byId = new Map<string, ChatMessage>();
  for (const message of messages) {
    if (!byId.has(message.id)) {
      byId.set(message.id, message);
    }
  }
  messagesByIdCache.set(messages, { length: messages.length, byId });
  return byId;
}

export function isInferredParticipantRequestCarrier(message: Pick<ChatMessage, "metadata">): boolean {
  return message.metadata?.participantRequest?.source === "inferred";
}

export function inferredParticipantRequestSourceRootId(
  messages: readonly ChatMessage[],
  requestMessage: Pick<ChatMessage, "id" | "metadata">
): string | undefined {
  const batch = requestMessage.metadata?.participantRequest;
  if (batch?.source !== "inferred") {
    return undefined;
  }
  const sourceId = batch.triggerMessageId
    ?? requestMessage.metadata?.sourceMessageId
    ?? requestMessage.metadata?.parentMessageId;
  const sourceMessage = sourceId ? messagesByIdIndex(messages).get(sourceId) : undefined;
  if (!sourceMessage) {
    return undefined;
  }
  return sourceMessage.metadata?.chatThreadRootId ?? sourceMessage.id;
}

export function participantRequestVisibleRootId(
  messages: readonly ChatMessage[],
  requestMessage: ChatMessage
): string {
  return inferredParticipantRequestSourceRootId(messages, requestMessage) ?? requestMessage.id;
}

export function chatInferredParticipantRequestBatchesByTrigger(conversation: Pick<Conversation, "messages">): Map<string, ChatParticipantRequestBatch[]> {
  const batches = new Map<string, ChatParticipantRequestBatch[]>();
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (batch?.source !== "inferred" || !batch.triggerMessageId) {
      continue;
    }
    const current = batches.get(batch.triggerMessageId) ?? [];
    current.push(batch);
    batches.set(batch.triggerMessageId, current);
  }
  return batches;
}

export function chatParticipantRequestReplyRootMap(conversation: Pick<Conversation, "messages">): Map<string, string> {
  const cached = replyRootMapCache.get(conversation.messages);
  if (cached && cached.length === conversation.messages.length) {
    return cached.roots;
  }
  const roots = new Map<string, string>();
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch) {
      continue;
    }
    const rootId = participantRequestVisibleRootId(conversation.messages, message);
    // The main session's tasks of one turn share one resume: it stays in the
    // first task's thread, where its trigger is.
    if (batch.autoResumeMessageId && !roots.has(batch.autoResumeMessageId)) {
      roots.set(batch.autoResumeMessageId, rootId);
    }
    for (const item of batch.items) {
      if (item.replyMessageId) {
        roots.set(item.replyMessageId, rootId);
      }
    }
  }
  replyRootMapCache.set(conversation.messages, { length: conversation.messages.length, roots });
  return roots;
}

export function chatMessageHiddenFromTimeline(
  conversation: Pick<Conversation, "messages">,
  message: ChatMessage,
  options: { showSystemMessages?: boolean } = {}
): boolean {
  if (isInferredParticipantRequestCarrier(message)) {
    return Boolean(inferredParticipantRequestSourceRootId(conversation.messages, message));
  }
  return isChatMessageHiddenFromTimeline(message, options);
}

export function chatMessageVisualThreadRootId(
  conversation: Pick<Conversation, "messages">,
  message: ChatMessage,
  participantRequestReplyRoots = chatParticipantRequestReplyRootMap(conversation)
): string | undefined {
  const participantRequestRootId = participantRequestReplyRoots.get(message.id);
  if (participantRequestRootId) {
    return participantRequestRootId;
  }
  if (isInferredParticipantRequestCarrier(message)) {
    return inferredParticipantRequestSourceRootId(conversation.messages, message);
  }
  if (message.metadata?.chatThreadRootId) {
    return message.metadata.chatThreadRootId;
  }
  if (message.role === "user" && message.metadata?.parentMessageId) {
    return message.metadata.threadId ?? message.metadata.parentMessageId;
  }
  return undefined;
}

export function normalizeInferredParticipantRequestThreads(conversation: Conversation): boolean {
  const messagesById = messagesByIdIndex(conversation.messages);
  const messagesByThreadRootId = new Map<string, ChatMessage[]>();
  for (const message of conversation.messages) {
    const rootId = message.metadata?.chatThreadRootId;
    if (!rootId) continue;
    const bucket = messagesByThreadRootId.get(rootId);
    if (bucket) {
      bucket.push(message);
    } else {
      messagesByThreadRootId.set(rootId, [message]);
    }
  }
  let changed = false;

  for (const requestMessage of conversation.messages) {
    if (!isInferredParticipantRequestCarrier(requestMessage)) {
      continue;
    }
    const sourceRootId = inferredParticipantRequestSourceRootId(conversation.messages, requestMessage);
    if (!sourceRootId) {
      continue;
    }

    const metadata = requestMessage.metadata ?? {};
    const nextMetadata = {
      ...metadata,
      hiddenFromTimeline: true,
      chatThreadRootId: sourceRootId
    };
    if (metadata.hiddenFromTimeline !== true || metadata.chatThreadRootId !== sourceRootId) {
      requestMessage.metadata = nextMetadata;
      changed = true;
    }

    const rootedAtCarrier = messagesByThreadRootId.get(requestMessage.id);
    if (rootedAtCarrier && rootedAtCarrier.length > 0) {
      messagesByThreadRootId.delete(requestMessage.id);
      let targetBucket = messagesByThreadRootId.get(sourceRootId);
      for (const message of rootedAtCarrier) {
        if (message.id === requestMessage.id || message.metadata?.chatThreadRootId !== requestMessage.id) {
          continue;
        }
        message.metadata = {
          ...message.metadata,
          chatThreadRootId: sourceRootId
        };
        if (!targetBucket) {
          targetBucket = [];
          messagesByThreadRootId.set(sourceRootId, targetBucket);
        }
        targetBucket.push(message);
        changed = true;
      }
    }

    const batch = requestMessage.metadata?.participantRequest;
    const autoResumeMessage = batch?.autoResumeMessageId ? messagesById.get(batch.autoResumeMessageId) : undefined;
    if (autoResumeMessage && autoResumeMessage.metadata?.chatThreadRootId !== sourceRootId) {
      autoResumeMessage.metadata = {
        ...autoResumeMessage.metadata,
        chatThreadRootId: sourceRootId
      };
      changed = true;
    }

    for (const item of batch?.items ?? []) {
      const reply = item.replyMessageId ? messagesById.get(item.replyMessageId) : undefined;
      if (!reply || reply.metadata?.chatThreadRootId === sourceRootId) {
        continue;
      }
      reply.metadata = {
        ...reply.metadata,
        chatThreadRootId: sourceRootId
      };
      changed = true;
    }
  }

  if (changed) {
    replyRootMapCache.delete(conversation.messages);
  }
  return changed;
}
