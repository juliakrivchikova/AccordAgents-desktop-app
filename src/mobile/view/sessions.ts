import { sessionsViewNamesOf, type SessionsViewNames } from "../../shared/sessionsViewText";
import type { ChatParticipant } from "../../shared/types";
import type { Chat } from "../protocol/chats";

/** What a chat with a main session calls its members: their tasks, never a handle. Undefined for a chat without one. */
export const sessionsNamesOf = (chat: Chat): SessionsViewNames | undefined =>
  sessionsViewNamesOf({ metadata: { mainSessionParticipantId: chat.mainSessionParticipantId, participants: chat.members as Partial<ChatParticipant>[] | undefined } });
