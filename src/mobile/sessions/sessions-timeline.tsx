import { useContext, useEffect, type Ref } from "react";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { MessageList, type MessageListHandle } from "../chat/message-list";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { mainItems, type SessionItem } from "../view/session-items";
import { sessionHolding } from "../view/sessions";
import { Item } from "./session-item";

const NONE: readonly SessionItem[] = [];

/** What a list of this chat needs to read on. */
export const useReading = (chatId: string) => {
  const { data } = usePhone();
  const opened = useStore(data.opened, (chats) => chats[chatId]);
  return {
    opened,
    list: {
      earlier: opened?.page?.before ? { load: opened.earlier, read: () => data.readEarlier(chatId) } : undefined,
      onRefresh: () => data.readNewest(chatId)
    }
  };
};

interface SessionsTimelineProps {
  chat: Chat;
  messageId?: string;
  list: Ref<MessageListHandle>;
}

/** A message she comes for in such a chat stands in the session of its member, and there are no threads: a notice may name one. */
const useLanding = (chatId: string, messageId: string | undefined): string | undefined => {
  const nav = useNav();
  const { sessions } = usePhone();
  const { top } = useContext(ScreenContext);
  const memberId = useStore(sessions, (state) => state && messageId ? sessionHolding(state, messageId) : undefined);
  const threaded = useStore(nav.where, ({ places }) => {
    const place = places.at(-1);
    return place?.kind === "thread" && place.chatId === chatId ? place.messageId ?? place.rootId : undefined;
  });
  useEffect(() => {
    if (threaded) nav.open([{ kind: "chat", chatId, messageId: threaded }]);
  }, [nav, chatId, threaded]);
  useEffect(() => {
    if (!memberId || !top) return;
    // Back from the session leads to the chat, which must not open it again.
    nav.replace({ kind: "chat", chatId });
    nav.go({ kind: "session", chatId, memberId, messageId });
  }, [nav, chatId, memberId, messageId, top]);
  return memberId ? undefined : messageId;
};

/** The body of a chat with a main session: her messages, the main session's replies with their steps, the tasks it gave. */
export const SessionsTimeline = ({ chat, messageId, list }: SessionsTimelineProps): JSX.Element => {
  const { sessions, cards } = usePhone();
  const held = useStore(cards);
  const items = useStore(sessions, (state) => state?.chat.id === chat.id ? mainItems(state, held) : NONE);
  const landOn = useLanding(chat.id, messageId);
  const reading = useReading(chat.id);
  return <MessageList items={items} keyOf={(item) => item.id} draw={(item) => <Item item={item} chat={chat} />} landOn={landOn} handle={list} {...reading.list} />;
};
