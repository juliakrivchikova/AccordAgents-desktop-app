import { useMemo } from "react";
import { sessionsViewNames, type SessionsViewNames } from "../../shared/sessionsViewText";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { namesIn } from "../view/names";

/** How a chat with a main session names its members: those of the open one also by the tasks its messages gave them. Undefined in a chat that uses handles. */
export const useNames = (chat: Chat | undefined): SessionsViewNames | undefined => {
  const { sessions } = usePhone();
  const open = useStore(sessions, (state) => state && state.chat.id === chat?.id
    ? { main: state.main.handle, titles: [...state.members.values()].map(({ handle, title }): [string, string] => [handle, title]) }
    : undefined);
  return useMemo(() => open ? sessionsViewNames(open.main, open.titles) : chat && namesIn(chat), [open, chat]);
};
