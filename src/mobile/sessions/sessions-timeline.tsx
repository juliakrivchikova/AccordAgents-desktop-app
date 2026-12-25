import type { Ref } from "react";
import type { MessageListHandle } from "../chat/message-list";
import type { Chat } from "../protocol/chats";

interface SessionsTimelineProps {
  chat: Chat;
  messageId?: string;
  list: Ref<MessageListHandle>;
}

/** The body of a chat with a main session: her messages, the main session's replies with their steps, the tasks it gave. */
export const SessionsTimeline = (_props: SessionsTimelineProps): JSX.Element | null => null;
