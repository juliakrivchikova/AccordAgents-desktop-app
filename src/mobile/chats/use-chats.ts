import { useState } from "react";
import { useNav, usePhone } from "../app/nav";
import type { Load } from "../data/load";
import { useStore } from "../data/store";
import type { Failure } from "../protocol/failures";
import { listChats, type ListedChat } from "../view/chats";

/** Every chat this phone knows, with what is going on in it. */
export const useListedChats = (): ListedChat[] => {
  const phone = usePhone();
  const entries = useStore(phone.queue.state, (state) => state.entries);
  return listChats(useStore(phone.chats), entries, useStore(phone.unread.ids), useStore(phone.sendLog.seenAt));
};

/** Opens a chat, and over it the first thing it asks her. */
export const useEnter = (): ((listed: ListedChat) => void) => {
  const nav = useNav();
  return ({ chat, requests: [first] }) => {
    nav.go({ kind: "chat", chatId: chat.id });
    if (first) nav.show({ name: "requests", id: first.id });
  };
};

/** Why the last read that ended failed: the next try must not blink it away. */
export const useLastFailure = (load: Load): Failure | undefined => {
  const [ended, setEnded] = useState(load);
  if (load.state !== "reading" && load !== ended) setEnded(load);
  return ended.state === "failed" ? ended.failure : undefined;
};
