import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import { mobileChatGroupLabel, mobileSnippet } from "../../shared/mobileChatRow";
import type { ChatParticipant } from "../../shared/types";
import { memberOf, type Chat } from "../protocol/chats";
import { isKind, startOf, type OfKind, type QueueEntry } from "../queue/entry";
import { notYetIn } from "./waiting";

/** Chats started here that this list cannot name yet, the newest first. */
export const startedChats = (list: ChatList, entries: readonly QueueEntry[], openedAt: string): Chat[] => {
  const known = new Set(list.chats?.map((chat) => chat.id));
  return waitingFor(list, entries, openedAt).filter((entry) => isKind(entry, "conversation.create")).filter((entry) => !known.has(entry.conversationId))
    .sort((left, right) => right.order - left.order).map((entry) => startedChat(entry, entries));
};

/** The chats as she left them: the server's, with the ones she has just started and the pins her server has not answered about. */
export const chatsOnScreen = (list: ChatList, entries: readonly QueueEntry[], openedAt: string): Chat[] => {
  const pins = new Map(waitingFor(list, entries, openedAt).filter((entry) => isKind(entry, "conversation.pin")).sort((left, right) => left.order - right.order)
    .map((entry) => [entry.conversationId, entry.payload]));
  return [...startedChats(list, entries, openedAt), ...list.chats ?? []].map((chat) => {
    const pin = pins.get(chat.id);
    if (!pin) return chat;
    const { pinned: _pinned, pinnedAt: _pinnedAt, ...rest } = chat;
    return pin.pinned ? { ...rest, pinned: true, pinnedAt: pin.pinnedAt } : rest;
  });
};

/** A chat she has open: its row; the last one it had, once no list names it (archived, or old); or as she started it, when her server refused to make it. */
export const openChatOf = (conversationId: string, chats: readonly Chat[], page: ChatPage | undefined, entries: readonly QueueEntry[]): Chat | undefined => {
  const start = startOf(entries, conversationId);
  return chats.find((chat) => chat.id === conversationId) ?? page?.chat ?? (start && startedChat(start, entries));
};

const waitingFor = (list: ChatList, entries: readonly QueueEntry[], openedAt: string): QueueEntry[] =>
  entries.filter((entry) => notYetIn(entry, list.askedAt ?? openedAt));

const startedChat = (create: OfKind<QueueEntry, "conversation.create">, entries: readonly QueueEntry[]): Chat => {
  const { title, repoPath, createdAt, metadata } = create.payload.conversation;
  const participants = metadata.participants as ChatParticipant[];
  const first = entries.filter((entry) => isKind(entry, "message.created")).filter((entry) => entry.conversationId === create.conversationId)
    .sort((left, right) => left.order - right.order)[0];
  return {
    id: create.conversationId,
    title,
    group: mobileChatGroupLabel(repoPath),
    snippet: mobileSnippet(first?.payload.content ?? ""),
    ...(first ? { who: "you:" } : {}),
    updatedAt: createdAt,
    running: false,
    participants: participants.slice(0, 4).map((participant) => `@${participant.handle}`),
    members: participants.map(memberOf),
    ...(metadata.mainSessionParticipantId ? { mainSessionParticipantId: metadata.mainSessionParticipantId as string } : {}),
    ...(metadata.chatView ? { chatView: metadata.chatView as Chat["chatView"] } : {})
  };
};
