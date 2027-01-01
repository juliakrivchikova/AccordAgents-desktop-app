import { useState } from "react";
import { useNav, usePhone } from "../app/nav";
import type { FailedRead } from "../app/screen";
import { openAsked } from "../cards/open-asked";
import type { Load } from "../data/load";
import type { ChatList } from "../data/server";
import { useStore } from "../data/store";
import { useNow } from "../kit/now";
import { isUnreached, worthAnotherTry, type Failure } from "../protocol/failures";
import { placeOfAlert } from "../view/alerts";
import { listChats, type ListedChat } from "../view/chats";

interface Chats {
  list: ChatList;
  /** Every chat this phone knows, with what is going on in it. */
  listed: ListedChat[];
  /** For the ages beside them. */
  now: number;
  /** Why the last read that ended failed: the next try must not blink it away. */
  failure?: Failure;
  /**
   * That failure for the head of the screen, over the chats of an earlier read.
   * Of a server that is not reached the head says so itself, but not at once:
   * until then she is told what became of her own pull.
   */
  problem?: FailedRead;
  /** She has asked for the list, and it is on its way. */
  isRefreshing: boolean;
  refresh: () => void;
}

interface Ended {
  load: Load;
  isAsked: boolean;
  /** She has asked, and has got nothing since. */
  isOwed: boolean;
}

/** The list of chats as this phone has it, and what she is told of its reading. */
export const useChats = (): Chats => {
  const phone = usePhone();
  const list = useStore(phone.data.list);
  const isConnected = useStore(phone.connected);
  const entries = useStore(phone.queue.state, (state) => state.entries);
  const now = useNow(15_000);
  const listed = listChats(useStore(phone.chats), entries, useStore(phone.unread.ids), useStore(phone.sendLog.seenAt), now);
  const [ended, setEnded] = useState<Ended>({ load: list.load, isAsked: false, isOwed: false });
  const { load } = list;
  if (load.state !== "reading" && (load !== ended.load || ended.isAsked)) setEnded({ load, isAsked: false, isOwed: load.state === "failed" && (ended.isAsked || ended.isOwed) });
  const failure = ended.load.state === "failed" ? ended.load.failure : undefined;
  const refresh = (): void => {
    phone.data.readList();
    setEnded({ ...ended, isAsked: true });
  };
  const isTold = list.chats !== undefined && failure !== undefined && (!isUnreached(failure) || (ended.isOwed && isConnected));
  return {
    list,
    listed,
    now,
    failure,
    problem: isTold ? problemOf(failure, refresh) : undefined,
    isRefreshing: ended.isAsked,
    refresh
  };
};

/** Beside the title there is room for two words and Try again. Where trying does not help, the reason says what does. */
const problemOf = (failure: Failure, onRetry: () => void): FailedRead =>
  worthAnotherTry(failure) ? { text: isUnreached(failure) ? "Not connected" : "Not refreshed", onRetry } : { text: failure.reason };

/** Opens a chat, and there the first thing that waits for her. */
export const useEnter = (): ((listed: ListedChat) => void) => {
  const nav = useNav();
  return ({ chat, alerts: [alert], requests: [first] }) => {
    // An alert is answered in the chat itself: nothing opens over it.
    nav.go(alert ? placeOfAlert(chat.id, alert) : { kind: "chat", chatId: chat.id });
    if (first && !alert) openAsked(nav, first);
  };
};
