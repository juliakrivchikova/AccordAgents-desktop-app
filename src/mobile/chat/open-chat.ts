import { useContext, useEffect, useRef } from "react";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { IDLE, type Load } from "../data/load";
import type { ChatPage } from "../data/page";
import { useStore } from "../data/store";
import { useToast } from "../kit/toast";
import { readChat, type Chat } from "../protocol/chats";
import { startOf } from "../queue/entry";
import type { Row } from "../view/rows";

/** A message further up than so many pages is not looked for: the chat opens at its end. */
const SOUGHT_PAGES = 20;

export interface OpenChat {
  /** Absent until the phone knows anything of it. */
  chat?: Chat;
  rows: readonly Row[];
  page?: ChatPage;
  newest: Load;
  earlier?: { load: Load; read: () => void };
  refresh: () => void;
}

/**
 * The chat of a screen. One chat is open at a time (app/stack.tsx says which):
 * a screen that lies under another chat keeps what it showed. `sought`: a
 * message it was opened for; the pages up to it are read, so that there is no
 * hole between it and the end.
 */
export const useOpenChat = (chatId: string, sought?: string): OpenChat => {
  const phone = usePhone();
  const { data, queue } = phone;
  const isOpen = useStore(data.openId) === chatId;
  const opened = useStore(data.opened, (chats) => chats[chatId]);
  const now = { chat: useStore(phone.chat), rows: useStore(phone.rows) };
  const shown = useRef<Pick<OpenChat, "chat" | "rows">>({ rows: [] });
  if (isOpen) shown.current = now;

  const { page, newest = IDLE, earlier = IDLE } = opened ?? {};
  const isStarted = useStore(queue.state, ({ entries }) => startOf(entries, chatId) !== undefined);
  useGone(newest.state === "failed" && newest.failure.cause === "no-chat" && !isStarted ? newest.failure.reason : undefined);
  useSeek(page, sought, newest, earlier, () => data.readEarlier(chatId));
  return {
    // One the list does not name (it is long ago) is known by its messages alone.
    chat: shown.current.chat ?? (page && readChat({ id: chatId })),
    rows: shown.current.rows,
    page,
    newest,
    earlier: page?.before ? { load: earlier, read: () => data.readEarlier(chatId) } : undefined,
    refresh: () => data.readNewest(chatId)
  };
};

/** Only her server's word that it has no such chat closes it. The one chat of a one-chat phone says so in its place. */
const useGone = (reason: string | undefined): void => {
  const nav = useNav();
  const say = useToast();
  const { root } = useContext(ScreenContext);
  useEffect(() => {
    if (!reason || root) return;
    nav.open([]);
    say(reason);
  }, [reason, root, nav, say]);
};

const useSeek = (page: ChatPage | undefined, sought: string | undefined, newest: Load, earlier: Load, read: () => void): void => {
  const asked = useRef({ sought, pages: 0 });
  if (asked.current.sought !== sought) asked.current = { sought, pages: 0 };
  const isMissing = sought !== undefined && page?.before !== undefined && newest.state === "idle" && earlier.state === "idle" && !page.events.some(({ id }) => id === sought);
  useEffect(() => {
    if (!isMissing || asked.current.pages >= SOUGHT_PAGES) return;
    asked.current.pages += 1;
    read();
  // Every page that comes is one more look.
  }, [isMissing, page?.before]);
};
