import type { ChatPage } from "../data/page";
import type { ChatList } from "../data/server";
import { markdownInlinePlainText } from "../../shared/markdownInline";
import { mobileChatGroupLabel, mobileSnippet } from "../../shared/mobileChatRow";
import { sessionsMentionText, sessionsViewReplyText, sessionsViewText } from "../../shared/sessionsViewText";
import type { ChatParticipant } from "../../shared/types";
import type { Signal } from "../kit/marks";
import type { Card } from "../protocol/cards";
import { memberOf, type Chat } from "../protocol/chats";
import { isKind, startOf, type OfKind, type QueueEntry } from "../queue/entry";
import { openAlerts, type AlertEvent } from "./alerts";
import { openCards } from "./cards";
import { namesIn } from "./names";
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

/** A chat of the list with what is going on in it. */
export interface ListedChat {
  chat: Chat;
  /** Its urgent alerts that are not over. They come before what it asks. */
  alerts: readonly AlertEvent[];
  /** What it asks her, the first one first. */
  requests: readonly Card[];
  /** Something in it waits for her, whether or not somebody works on meanwhile. */
  waits: boolean;
  /** Somebody works in it, and is not held up by her. */
  runs: boolean;
  unread: boolean;
  /** That her server did not take her last pin or unpin, and why, until she has seen it in the send log. */
  pinRefused?: string;
}

export const listChats = (chats: readonly Chat[], entries: readonly QueueEntry[], unread: readonly string[], logSeenAt: string, now: number): ListedChat[] => {
  const pins = new Map(entries.filter((entry) => isKind(entry, "conversation.pin")).sort((left, right) => left.order - right.order).map((entry) => [entry.conversationId, entry]));
  return chats.map((chat) => {
    const asked = chat.pendingCards?.filter((card) => card.status === "pending") ?? [];
    const requests = openCards(asked, entries, now);
    // A request this app cannot draw has no card, only the chat's word that it waits.
    const waits = asked.length > 0 ? requests.length > 0 : Boolean(chat.waitingChoice || chat.waitsForUser);
    const pin = pins.get(chat.id);
    return {
      chat,
      alerts: openAlerts(chat.activity ?? []),
      requests,
      waits,
      runs: chat.running && !(chat.waitsForUser && waits),
      unread: unread.includes(chat.id),
      ...(pin?.status === "refused" && pin.updatedAt > logSeenAt ? { pinRefused: `Your server did not ${pin.payload.pinned ? "pin" : "unpin"} this chat. ${pin.lastError ?? ""}` } : {})
    };
  });
};

/** The one thing its row says. */
export const signalOf = ({ alerts, runs, waits, unread }: ListedChat): Signal | undefined =>
  alerts.length > 0 ? "urgent" : runs ? "running" : waits ? "waiting" : unread ? "unread" : undefined;

export type ChatFilter = "all" | "waiting" | "running" | "unread";

const PASSES: Record<ChatFilter, (listed: ListedChat) => boolean> = {
  all: () => true,
  waiting: ({ alerts, waits }) => alerts.length > 0 || waits,
  running: ({ runs }) => runs,
  unread: ({ unread }) => unread
};

const askedAt = ({ alerts, requests, chat }: ListedChat): string => (alerts[0] ?? requests[0])?.createdAt ?? chat.updatedAt;

const byLatest = (left: ListedChat, right: ListedChat): number =>
  right.chat.updatedAt.localeCompare(left.chat.updatedAt) || left.chat.title.localeCompare(right.chat.title) || left.chat.id.localeCompare(right.chat.id);

/** The latest first; of those that wait, urgent alerts and then the latest request. */
export const filterChats = (listed: readonly ListedChat[], filter: ChatFilter): ListedChat[] => {
  const passed = listed.filter(PASSES[filter]).sort(byLatest);
  return filter !== "waiting" ? passed : passed.sort((left, right) => Number(right.alerts.length > 0) - Number(left.alerts.length > 0) || askedAt(right).localeCompare(askedAt(left)));
};

/** The request that stands above the list. */
export const nextRequest = (listed: readonly ListedChat[]): ListedChat | undefined => filterChats(listed, "waiting").find(({ alerts, requests }) => alerts.length === 0 && requests.length > 0);

export interface ChatSection {
  /** The name its fold is kept under. */
  key: string;
  kind: "pinned" | "recents" | "project";
  name: string;
  chats: readonly ListedChat[];
}

const RECENT_CHATS = 10;

/** In the order of the server's list, which is by the latest change. */
const projectsOf = (listed: readonly ListedChat[]): ChatSection[] =>
  [...new Set(listed.map(({ chat }) => chat.group))].map((name) => ({ key: name, kind: "project", name, chats: listed.filter(({ chat }) => chat.group === name) }));

/** A pin of a server that does not say when it was made comes after the others. */
const pinnedAt = ({ chat }: ListedChat): number => Date.parse(chat.pinnedAt ?? "") || Infinity;

const byPin = (left: ListedChat, right: ListedChat): number =>
  pinnedAt(left) === pinnedAt(right) ? left.chat.title.localeCompare(right.chat.title) || left.chat.id.localeCompare(right.chat.id) : pinnedAt(left) - pinnedAt(right);

/** What went wrong with a chat is said once: where it first stands in a section she has open. */
const toldOnce = (sections: readonly ChatSection[], folded: readonly string[]): ChatSection[] => {
  const told = new Set<string>();
  return sections.map((section) => folded.includes(section.key) ? section : { ...section, chats: section.chats.map((one) => {
    if (told.has(one.chat.id)) return { ...one, pinRefused: undefined };
    told.add(one.chat.id);
    return one;
  }) });
};

/** Pins in the order they were made, then of the ten latest chats those that do not stand above already, then every project whole. */
export const sectionsOf = (listed: readonly ListedChat[], folded: readonly string[]): ChatSection[] => {
  const next = nextRequest(listed);
  const pinned = listed.filter(({ chat }) => chat.pinned).sort(byPin);
  const recent = filterChats(listed, "all").slice(0, RECENT_CHATS).filter((one) => !one.chat.pinned && one.alerts.length === 0 && one !== next);
  // No project is called so: these are the names today's app keeps their folds under.
  const above: ChatSection[] = [{ key: "\u0000pinned", kind: "pinned", name: "Pinned", chats: pinned }, { key: "\u0000recents", kind: "recents", name: "Recents", chats: recent }];
  return toldOnce([...above.filter(({ chats }) => chats.length > 0), ...projectsOf(listed)], folded);
};

/** Each chat that matches once, under its project. By its last words as they were written too, and by who wrote them, also where its row names nobody. */
export const searchChats = (listed: readonly ListedChat[], query: string): ChatSection[] => {
  const words = query.trim().toLowerCase();
  return projectsOf(listed.filter(({ chat }) =>
    [chat.title, chat.group, chat.who ?? "", chat.snippet, previewOf(chat).text].some((field) => field.toLowerCase().includes(words))));
};

/** The last words of a chat, and whose they are where that is worth saying. */
export const previewOf = (chat: Chat): { who?: string; text: string } => {
  const who = chat.who?.replace(/:$/, "");
  const names = namesIn(chat);
  if (who === "you") return { who: "You", text: chat.snippet };
  if (who === "system") {
    // The desktop parts the facts of such a line with middle dots, the phone with commas. The server's cut can end inside the link to a document.
    const line = chat.snippet.replaceAll(" · ", ", ").replace(/\[([^\]]*)(?:$|\]\([^)]*(?:\)|$))/g, "$1");
    return { text: sessionsViewText(line, names) };
  }
  // The server's cut has the lines of a question on one line with the words before it.
  const text = markdownInlinePlainText(chat.snippet.replace(/\s*user choice\s*:.*$/i, "").trim()) || "Asked you a question";
  return names ? { text: sessionsMentionText(sessionsViewReplyText(text, who, names), names) } : { ...(who ? { who } : {}), text };
};
