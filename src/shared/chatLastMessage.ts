import { memberReplyFinishedAt } from "./forkToNewChat";
import { mainSessionParticipantId } from "./mainSession";
import { isReplyNews } from "./nothingNew";
import type { ChatAppToolApproval, ChatMessage, ConversationMetadata } from "./types";

type ActivityMessage = Pick<ChatMessage, "role" | "status" | "createdAt" | "metadata">;

/**
 * When a message moves its chat up the computer's lists that rank chats by
 * activity (Recents, the chats New chat offers to continue): her message when
 * she sent it, a member's reply
 * when it finished, a member's post when it was posted. Nothing else a chat
 * records moves it: the run's heartbeat, a member's session, a new title, the
 * server's copy coming back, a run starting or ending, a card, a warning
 * (the User, 2026-12-03). A chat's own updatedAt moves on all of those, so a
 * few chats at work kept overtaking each other.
 *
 * Storage reads the same rule in SQL (`lastMessageAtSql`); the two must agree,
 * or a chat jumps when the list is read again.
 */
export function isChatActivityMessage(message: ActivityMessage): boolean {
  if (message.metadata?.hiddenFromTimeline === true || message.metadata?.nothingNew === true) return false;
  if (message.role === "user") return true;
  return message.role === "participant" && message.status !== "pending" && message.metadata?.serverPlaceholder !== true;
}

/** The moment such a message moves its chat. */
export function chatMessageActivityAt(message: ActivityMessage): number | undefined {
  if (!isChatActivityMessage(message)) return undefined;
  if (message.role === "user") return timeValue(message.createdAt);
  return timeValue(memberReplyFinishedAt(message) ?? message.createdAt);
}

/** How many of a chat's newest such messages give its last message: storage
 *  reads no more of them for the chat list. On the User's 578 chats the
 *  newest 20 gave the same moment as all of them for every chat (2026-12-03);
 *  only a reply that finished after 20 later messages is missed, the same
 *  way on every path. */
export const LAST_MESSAGE_WINDOW = 20;

/** The newest moment among the chat's newest such messages (oldest first). */
export function chatLastMessageAt(messages: ReadonlyArray<ActivityMessage>): string | undefined {
  return chatLastMessageAtOf(messages, (message) => message);
}

/** The same over rows that each hold a message (oldest first), without
 *  copying the messages out: a snapshot's rows are the whole chat. */
export function chatLastMessageAtOf<T>(
  items: ReadonlyArray<T>,
  messageOf: (item: T) => ActivityMessage,
  counts: (message: ActivityMessage) => boolean = () => true
): string | undefined {
  let newest: number | undefined;
  let counted = 0;
  for (let index = items.length - 1; index >= 0 && counted < LAST_MESSAGE_WINDOW; index -= 1) {
    const message = messageOf(items[index]!);
    if (!isChatActivityMessage(message) || !counts(message)) continue;
    counted += 1;
    const at = chatMessageActivityAt(message);
    if (at !== undefined && (newest === undefined || at > newest)) newest = at;
  }
  return newest === undefined ? undefined : new Date(newest).toISOString();
}

/** When a chat with a main session last had something for the User: a message
 *  that is news to her (isReplyNews) or a card that waits for her. Its other
 *  changes (a member's answer to the main session, a turn that ended with
 *  nothing new) leave it read. Undefined for any other chat. */
export function chatNewsAtOf<T>(metadata: ConversationMetadata, items: ReadonlyArray<T>, messageOf: (item: T) => ActivityMessage): string | undefined {
  if (!mainSessionParticipantId(metadata)) return undefined;
  const said = chatLastMessageAtOf(items, messageOf, (message) => isReplyNews(message, true));
  const approvals = metadata.pendingAppToolApprovals;
  const cards = (Array.isArray(approvals) ? approvals as ChatAppToolApproval[] : []).filter((card) => card.status === "pending").map((card) => card.createdAt);
  return [said ?? "", ...cards].sort().at(-1) || undefined;
}

/** What ranks a chat by activity: its last message, or its creation while it
 *  has none. */
export function chatActivityTime(chat: { lastMessageAt?: string; createdAt: string }): number {
  return timeValue(chat.lastMessageAt ?? "") ?? timeValue(chat.createdAt) ?? 0;
}

/** The moment a chat's row shows as its time (the User, 2026-12-13): its last
 *  message, else its creation while it has none (`chatActivityTime`), as an
 *  ISO string. Not `updatedAt`, which every save moves. */
export function chatActivityIso(chat: { lastMessageAt?: string; createdAt: string }): string {
  return timeValue(chat.lastMessageAt ?? "") !== undefined ? chat.lastMessageAt! : chat.createdAt;
}

function timeValue(value: string): number | undefined {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
