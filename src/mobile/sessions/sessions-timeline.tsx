import { useContext, useEffect, type Ref } from "react";
import { leadOn } from "../app/history";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { MessageList, type MessageListHandle } from "../chat/message-list";
import type { OpenChat } from "../chat/open-chat";
import { useLast, useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { mainItems, type SessionItem } from "../view/session-items";
import { sessionHolding } from "../view/sessions";
import { Item } from "./session-item";

const NONE: readonly SessionItem[] = [];

interface SessionsTimelineProps {
  open: OpenChat;
  chat: Chat;
  messageId?: string;
  list: Ref<MessageListHandle>;
}

/** A message she comes for in such a chat stands in the session of its member. */
const useLanding = (chatId: string, messageId: string | undefined): string | undefined => {
  const nav = useNav();
  const { sessions } = usePhone();
  const { top } = useContext(ScreenContext);
  const memberId = useStore(sessions, (state) => state && messageId ? sessionHolding(state, messageId) : undefined);
  useEffect(() => {
    if (!memberId || !top) return;
    // Back from the session leads to the chat, which must not open it again.
    leadOn(nav, () => {
      nav.replace({ kind: "chat", chatId });
      nav.go({ kind: "session", chatId, memberId, messageId });
    });
  }, [nav, chatId, memberId, messageId, top]);
  return memberId ? undefined : messageId;
};

/** The body of a chat with a main session: her messages, the main session's replies with their steps, the tasks it gave. */
export const SessionsTimeline = ({ open: { earlier, refresh }, chat, messageId, list }: SessionsTimelineProps): JSX.Element => {
  const { sessions, cards } = usePhone();
  const held = useStore(cards);
  const items = useLast(useStore(sessions, (state) => state?.chat.id === chat.id ? mainItems(state, held) : undefined)) ?? NONE;
  const landOn = useLanding(chat.id, messageId);
  return <MessageList items={items} keyOf={(item) => item.id} draw={(item) => <Item item={item} chat={chat} />} earlier={earlier} landOn={landOn} onRefresh={refresh} handle={list} />;
};
