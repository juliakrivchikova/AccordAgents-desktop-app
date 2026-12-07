import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import type { ChatMessage, ChatParticipantRequestBatch, Conversation } from "./types";

function buildFirstMessageById(messages: readonly ChatMessage[]): Map<string, ChatMessage> {
  const byId = new Map<string, ChatMessage>();
  for (const message of messages) {
    if (!byId.has(message.id)) {
      byId.set(message.id, message);
    }
  }
  return byId;
}

export function isInferredParticipantRequestCarrier(message: Pick<ChatMessage, "metadata">): boolean {
  return message.metadata?.participantRequest?.source === "inferred";
}

export function inferredParticipantRequestSourceRootId(
  messages: readonly ChatMessage[],
  requestMessage: Pick<ChatMessage, "id" | "metadata">,
  messagesById?: ReadonlyMap<string, ChatMessage>
): string | undefined {
  const batch = requestMessage.metadata?.participantRequest;
  if (batch?.source !== "inferred") {
    return undefined;
  }
  const sourceId = batch.triggerMessageId
    ?? requestMessage.metadata?.sourceMessageId
    ?? requestMessage.metadata?.parentMessageId;
  const sourceMessage = sourceId
    ? (messagesById ? messagesById.get(sourceId) : messages.find((message) => message.id === sourceId))
    : undefined;
  if (!sourceMessage) {
    return undefined;
  }
  return sourceMessage.metadata?.chatThreadRootId ?? sourceMessage.id;
}

export function participantRequestVisibleRootId(
  messages: readonly ChatMessage[],
  requestMessage: ChatMessage,
  messagesById?: ReadonlyMap<string, ChatMessage>
): string {
  return inferredParticipantRequestSourceRootId(messages, requestMessage, messagesById) ?? requestMessage.id;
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

export function chatParticipantRequestReplyRootMap(
  conversation: Pick<Conversation, "messages">,
  messagesById?: ReadonlyMap<string, ChatMessage>
): Map<string, string> {
  const roots = new Map<string, string>();
  let localById = messagesById;
  for (const message of conversation.messages) {
    const batch = message.metadata?.participantRequest;
    if (!batch) {
      continue;
    }
    if (batch.source === "inferred" && !localById) {
      localById = buildFirstMessageById(conversation.messages);
    }
    const rootId = participantRequestVisibleRootId(conversation.messages, message, localById);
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
  return roots;
}

export function chatMessageHiddenFromTimeline(
  conversation: Pick<Conversation, "messages">,
  message: ChatMessage,
  options: { showSystemMessages?: boolean; messagesById?: ReadonlyMap<string, ChatMessage> } = {}
): boolean {
  if (isInferredParticipantRequestCarrier(message)) {
    return Boolean(inferredParticipantRequestSourceRootId(conversation.messages, message, options.messagesById));
  }
  return isChatMessageHiddenFromTimeline(message, options);
}

export function chatMessageVisualThreadRootId(
  conversation: Pick<Conversation, "messages">,
  message: ChatMessage,
  participantRequestReplyRoots = chatParticipantRequestReplyRootMap(conversation),
  messagesById?: ReadonlyMap<string, ChatMessage>
): string | undefined {
  const participantRequestRootId = participantRequestReplyRoots.get(message.id);
  if (participantRequestRootId) {
    return participantRequestRootId;
  }
  if (isInferredParticipantRequestCarrier(message)) {
    return inferredParticipantRequestSourceRootId(conversation.messages, message, messagesById);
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
  // First-match index matches messages.find in inferredParticipantRequestSourceRootId;
  // last-match index matches new Map(messages.map(m => [m.id, m])) for autoResume/reply.
  const firstById = new Map<string, ChatMessage>();
  const lastById = new Map<string, ChatMessage>();
  const messagesByThreadRootId = new Map<string, ChatMessage[]>();
  const addToThreadBucket = (rootId: string, message: ChatMessage): void => {
    const bucket = messagesByThreadRootId.get(rootId);
    if (bucket) {
      bucket.push(message);
    } else {
      messagesByThreadRootId.set(rootId, [message]);
    }
  };
  for (const message of conversation.messages) {
    if (!firstById.has(message.id)) {
      firstById.set(message.id, message);
    }
    lastById.set(message.id, message);
    const rootId = message.metadata?.chatThreadRootId;
    if (rootId) {
      addToThreadBucket(rootId, message);
    }
  }
  let changed = false;

  for (const requestMessage of conversation.messages) {
    if (!isInferredParticipantRequestCarrier(requestMessage)) {
      continue;
    }
    const sourceRootId = inferredParticipantRequestSourceRootId(conversation.messages, requestMessage, firstById);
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
      addToThreadBucket(sourceRootId, requestMessage);
      changed = true;
    }

    const rootedAtCarrier = messagesByThreadRootId.get(requestMessage.id);
    if (rootedAtCarrier && rootedAtCarrier.length > 0) {
      messagesByThreadRootId.delete(requestMessage.id);
      for (const message of rootedAtCarrier) {
        if (message.id === requestMessage.id || message.metadata?.chatThreadRootId !== requestMessage.id) {
          continue;
        }
        message.metadata = {
          ...message.metadata,
          chatThreadRootId: sourceRootId
        };
        addToThreadBucket(sourceRootId, message);
        changed = true;
      }
    }

    const batch = requestMessage.metadata?.participantRequest;
    const autoResumeMessage = batch?.autoResumeMessageId ? lastById.get(batch.autoResumeMessageId) : undefined;
    if (autoResumeMessage && autoResumeMessage.metadata?.chatThreadRootId !== sourceRootId) {
      autoResumeMessage.metadata = {
        ...autoResumeMessage.metadata,
        chatThreadRootId: sourceRootId
      };
      addToThreadBucket(sourceRootId, autoResumeMessage);
      changed = true;
    }

    for (const item of batch?.items ?? []) {
      const reply = item.replyMessageId ? lastById.get(item.replyMessageId) : undefined;
      if (!reply || reply.metadata?.chatThreadRootId === sourceRootId) {
        continue;
      }
      reply.metadata = {
        ...reply.metadata,
        chatThreadRootId: sourceRootId
      };
      addToThreadBucket(sourceRootId, reply);
      changed = true;
    }
  }

  return changed;
}
