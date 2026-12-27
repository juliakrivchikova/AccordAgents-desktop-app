import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { list, name } from "../protocol/read";
import { readMeta, writeMeta, type Database } from "../storage/database";
import type { LocalStore } from "../storage/local";
import { isRunning } from "./page";
import { createStore, keepSame, type ReadableStore } from "./store";

export interface Unread {
  /** The chats with something new. Their number is the one on the app's icon. */
  ids: ReadableStore<readonly string[]>;
  /** A new list came: marks what moved while she was not looking at it, and forgets a chat that is not in it (archived, deleted). */
  noteList(previous: readonly Chat[] | undefined, next: readonly Chat[]): void;
  /** Takes her mark off the chat she has in front of her: one opened behind a locked screen keeps it. */
  markRead(): void;
  /** Takes in what the push worker counted while the page was closed or in the background. */
  adoptWorkers(): Promise<void>;
}

interface UnreadDeps {
  database: Database;
  local: LocalStore;
  /** The chat she has in front of her right now. */
  reading(): string | undefined;
  startedHere(conversationId: string): boolean;
  badge(count: number): void;
}

export const createUnread = (deps: UnreadDeps): Unread => {
  const readIds = list(name);
  const ids = createStore<readonly string[]>(readIds(deps.local.read("unread")) ?? []);

  const keep = async (next: readonly string[]): Promise<void> => {
    ids.set(next);
    deps.local.write("unread", next);
    deps.badge(next.length);
    // The worker adds to this copy, and counts the icon's number from it, while the page is closed.
    await writeMeta(deps.database, "unreadConversations", { ids: [...next] });
  };
  const withAdded = (added: readonly string[]): readonly string[] => [...new Set([...ids.get(), ...added.filter((id) => id !== deps.reading())])];
  const keepSoon = (next: readonly string[]): void => {
    void keep(next).catch((error: unknown) => console.warn("The unread marks were not mirrored for the push worker.", error));
  };

  return {
    ids,
    noteList: (previous, next) => {
      const listed = new Set(next.map((chat) => chat.id));
      const marked = keepSame(ids.get(), withAdded(previous ? movedSince(previous, next, deps.startedHere) : []).filter((id) => listed.has(id)));
      if (marked !== ids.get()) keepSoon(marked);
    },
    markRead: () => {
      const read = ids.get().filter((id) => id !== deps.reading());
      if (read.length < ids.get().length) keepSoon(read);
    },
    adoptWorkers: async () => {
      try {
        const counted = await readMeta(deps.database, "unreadConversations");
        await keep(withAdded(readIds(counted?.ids) ?? []));
      } catch (error) {
        console.warn("What the push worker counted was not taken in.", error);
      }
    }
  };
};

/**
 * The chats with something new since the list before: a newer last message, or
 * the end of a turn whose answer stands where the turn began, above newer
 * messages. In a chat with a main session, only what that one tells her: its
 * other members' answers, and a turn that ended with nothing new, are none.
 * One she started here is no news to her until something not hers is in it.
 */
export const movedSince = (previous: readonly Chat[], next: readonly Chat[], startedHere: (conversationId: string) => boolean): string[] => {
  const before = new Map(previous.map((chat) => [chat.id, chat]));
  return next.filter((chat) => {
    const seen = before.get(chat.id);
    if (!seen || (lastNewsAt(chat) <= lastNewsAt(seen) && !hasTurnEnded(seen, chat))) return false;
    const onlyHers = !chat.running && !chat.waitingChoice && (!chat.who || chat.who === "you:");
    return !(onlyHers && startedHere(chat.id));
  }).map((chat) => chat.id);
};

const hasTurnEnded = (before: Chat, now: Chat): boolean => {
  const running = new Set(now.activity?.filter(isRunning).map((event) => event.id));
  const isHers = (event: TimelineEvent): boolean => !now.newsAt || (event.participantId === now.mainSessionParticipantId && !now.endedSilently?.includes(event.id));
  return now.updatedAt > before.updatedAt && (before.activity ?? []).some((event) => isRunning(event) && !event.queued && !running.has(event.id) && isHers(event));
};

/** A server from before 1.11.23 names no last message: its `updatedAt` moves with everything. */
export const lastMovedAt = (chat: Chat): string => chat.lastMessageAt ?? chat.updatedAt;

const lastNewsAt = (chat: Chat): string => chat.newsAt ?? lastMovedAt(chat);
