import type { ChatMessage } from "../../../../shared/types";
import type { ChatMessageToolDetail } from "../store/historyText";

/** A message and where it sits in its chat. */
export interface SequencedMessage {
  message: ChatMessage;
  sequence: number;
}

interface PageRequest {
  threadId?: string;
  beforeSequence?: number;
  afterSequence?: number;
  limit: number;
}

/** What a read selected, and the messages its filters matched (the page's
 *  "more before / after" and counts are read from them). */
export interface ChatMessageWindow {
  selected: SequencedMessage[];
  matching: SequencedMessage[];
}

/** The messages around one, as many before and after as asked, in the order
 *  of the chat (`readable`: what the member may read, oldest first). The
 *  message itself when it is not readable: nothing. */
export function chatMessagesAround(readable: readonly SequencedMessage[], messageId: string, before: number, after: number): ChatMessageWindow {
  const at = readable.findIndex((item) => item.message.id === messageId);
  if (at < 0) return { selected: [], matching: [] };
  const selected = readable.slice(Math.max(0, at - before), at + after + 1);
  // With neighbours asked for, "more" is the rest of the chat; the one
  // message alone matches only itself.
  return { selected, matching: before > 0 || after > 0 ? [...readable] : [readable[at]!] };
}

/** One page of the chat: the newest `limit` of what the filters match, or,
 *  with `afterSequence`, the first `limit` after it. */
export function chatMessagesPage(readable: readonly SequencedMessage[], request: PageRequest): ChatMessageWindow {
  const matching = readable.filter(({ message, sequence }) => {
    if (request.threadId && message.metadata?.threadId !== request.threadId) return false;
    if (typeof request.beforeSequence === "number" && sequence >= request.beforeSequence) return false;
    if (typeof request.afterSequence === "number" && sequence <= request.afterSequence) return false;
    return true;
  });
  const selected = typeof request.afterSequence === "number"
    ? matching.slice(0, request.limit)
    : matching.slice(Math.max(0, matching.length - request.limit));
  return { selected, matching };
}

/** The filters a read answers with, as it was asked. */
export function readFilters(request: PageRequest & {
  conversationId?: string;
  messageId?: string;
  messagesBefore?: number;
  messagesAfter?: number;
  detail: ChatMessageToolDetail;
  before?: string;
}): Record<string, unknown> {
  return {
    ...(request.conversationId ? { conversationId: request.conversationId } : {}),
    messageId: request.messageId,
    ...(request.messagesBefore !== undefined ? { messagesBefore: request.messagesBefore } : {}),
    ...(request.messagesAfter !== undefined ? { messagesAfter: request.messagesAfter } : {}),
    threadId: request.threadId,
    beforeSequence: request.beforeSequence,
    afterSequence: request.afterSequence,
    limit: request.limit,
    detail: request.detail,
    ...(request.before ? { before: request.before } : {})
  };
}
