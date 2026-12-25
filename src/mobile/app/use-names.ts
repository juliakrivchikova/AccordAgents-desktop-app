import { useMemo } from "react";
import { sessionsViewNames, type SessionsViewNames } from "../../shared/sessionsViewText";
import { useStore } from "../data/store";
import type { Chat } from "../protocol/chats";
import { namesIn } from "../view/names";
import { usePhone } from "./nav";

/** How a chat names its members, those that have left it too: by their tasks. Undefined in a chat that uses handles. Without `chat`, the open one; of another chat only its list entry is known. */
export const useNames = (chat?: Chat): SessionsViewNames | undefined => {
  const known = useStore(usePhone().sessions, (sessions) => sessions && (!chat || sessions.chat.id === chat.id) ? {
    main: sessions.main.handle,
    titles: [...sessions.members.values()].map(({ handle, title }): [string, string] => [handle, title])
  } : undefined);
  return useMemo(() => known ? sessionsViewNames(known.main, known.titles) : chat && namesIn(chat), [known, chat]);
};
