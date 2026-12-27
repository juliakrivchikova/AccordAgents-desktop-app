import { chatMessageHiddenFromTimeline, chatMessageVisualThreadRootId, chatParticipantRequestReplyRootMap } from "../../../../shared/chatParticipantRequestThreads";
import { chatInterimPostsOf } from "../../../../shared/interimPosts";
import { buildSessionsViewIndex, mainSessionParticipantId, memberSessionMessages, sessionsViewLane } from "../../../../shared/mainSession";
import { pairElementPictures, splitPickedElements } from "../../../../shared/pickedElements";
import { orderTimelineBottom, withoutRemovedMessages } from "../../../../shared/timelineBottom";
import type { ChatFeedPicture, ChatImageAttachment, ChatMessage, ChatPictureFeed, Conversation } from "../../../../shared/types";
import { imageAttachments } from "./imageRecords";

type FeedChat = Pick<Conversation, "messages" | "metadata">;

/** The messages a feed draws, by the rules its timeline draws them by. */
function feedMessages(chat: FeedChat, feed: ChatPictureFeed): ChatMessage[] {
  if (feed.kind === "chat") return chat.messages;
  const messagesById = new Map(chat.messages.map((message) => [message.id, message]));
  const shown = (message: ChatMessage): boolean => !chatMessageHiddenFromTimeline(chat, message, { messagesById });
  const mainId = mainSessionParticipantId(chat.metadata);
  if (mainId && feed.kind !== "thread") {
    const index = buildSessionsViewIndex(chat.messages, mainId);
    const messages = feed.kind === "member"
      ? memberSessionMessages(chat.messages, feed.participantId, index)
      : chat.messages.filter((message) => sessionsViewLane(message, index).kind === "main");
    return messages.filter(shown);
  }
  const replyRoots = chatParticipantRequestReplyRootMap(chat);
  const rootId = feed.kind === "thread" ? feed.rootMessageId : undefined;
  return chat.messages.filter((message) =>
    shown(message) && (message.id === rootId || chatMessageVisualThreadRootId(chat, message, replyRoots, messagesById) === rootId));
}

/** A message's pictures in the order it shows them: its posts', then those of
 *  the page elements picked for it, then the rest. */
function picturesInOrder(message: ChatMessage): ChatImageAttachment[] {
  const all = imageAttachments(message);
  if (all.length === 0) return all;
  const posted = chatInterimPostsOf(message).flatMap((post) => all.filter((picture) => post.attachmentIds?.includes(picture.id)));
  const own = all.filter((picture) => !posted.includes(picture));
  const { pairs, others } = pairElementPictures(message.role === "user" ? splitPickedElements(message.content).elements : [], own);
  return [...posted, ...pairs.flatMap(({ picture }) => picture ?? []), ...others];
}

/** Every picture of a feed, from its first message to its last, in the order
 *  its timeline shows them (timelineBottom.ts). */
export function chatFeedPictures(chat: FeedChat, feed: ChatPictureFeed): ChatFeedPicture[] {
  const self = (message: ChatMessage): ChatMessage => message;
  const rows = feedMessages(chat, feed);
  const ordered = withoutRemovedMessages(orderTimelineBottom(rows, self, (message) => message.createdAt, chat.messages,
    feed.kind === "member" ? feed.participantId : undefined), self, chat.messages);
  const seen = new Set<string>();
  return ordered.flatMap((message) => picturesInOrder(message).flatMap((picture) => {
    if (seen.has(picture.id)) return [];
    seen.add(picture.id);
    return [{
      id: picture.id,
      filename: picture.filename,
      role: message.role,
      participantId: message.participantId,
      participantLabel: message.participantLabel,
      createdAt: message.createdAt
    }];
  }));
}
