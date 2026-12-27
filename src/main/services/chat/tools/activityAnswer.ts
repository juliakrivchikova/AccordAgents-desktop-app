import type {
  ChatParticipantActivityEntry, ChatParticipantActivitySnapshot, ChatParticipantLastFinishedMessage
} from "../../../../shared/types";
import { shortenAtWord } from "../../../../shared/mainSessionView";

/** How much of a member's last message the activity answer gives. */
const LAST_MESSAGE_MAX_CHARS = 500;

/** A member in the activity answer: its last message by its start (contentChars:
 *  the whole one's length, when cut), its tools only when it was asked about. */
interface ActivityAnswerEntry extends Omit<ChatParticipantActivityEntry, "tools" | "lastFinishedMessage"> {
  lastFinishedMessage: (ChatParticipantLastFinishedMessage & { contentChars?: number }) | null;
  tools?: ChatParticipantActivityEntry["tools"];
}

export interface ChatParticipantActivityAnswer extends Omit<ChatParticipantActivitySnapshot, "participants"> {
  participants: ActivityAnswerEntry[];
}

/** What app_chat_get_participant_activity answers (the User, 2026-12-26: one
 *  answer for a big chat took 104,000 characters): only the members asked
 *  about (the main session looks at one before it gives it more work), the
 *  chat's counts still the whole chat's. */
export function activityAnswer(snapshot: ChatParticipantActivitySnapshot, rawRequest: unknown): ChatParticipantActivityAnswer {
  const named = activityHandles(rawRequest);
  const entries = named ? snapshot.participants.filter((entry) => named.has(entry.handle.toLowerCase())) : snapshot.participants;
  return {
    ...snapshot,
    participants: entries.map(({ tools, lastFinishedMessage, ...entry }) => ({
      ...entry,
      lastFinishedMessage: lastFinishedMessage && shortMessage(lastFinishedMessage),
      ...(named ? { tools } : {})
    }))
  };
}

function shortMessage(message: ChatParticipantLastFinishedMessage): ActivityAnswerEntry["lastFinishedMessage"] {
  const { content } = message;
  return content.length > LAST_MESSAGE_MAX_CHARS
    ? { ...message, content: shortenAtWord(content, LAST_MESSAGE_MAX_CHARS), contentChars: content.length }
    : message;
}

/** The handles an activity request names (`participants`), lowercased
 *  without @; undefined for every member. */
function activityHandles(value: unknown): Set<string> | undefined {
  const list = value && typeof value === "object" && !Array.isArray(value) ? (value as { participants?: unknown }).participants : undefined;
  if (!Array.isArray(list)) return undefined;
  const handles = list.filter((item): item is string => typeof item === "string").map((item) => item.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
  return handles.length > 0 ? new Set(handles) : undefined;
}
