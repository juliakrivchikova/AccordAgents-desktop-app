import { useContext, useEffect, useRef } from "react";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { IDLE, type Load } from "../data/load";
import { isRunning, type ChatPage } from "../data/page";
import { useLast, useStore } from "../data/store";
import { useToast } from "../kit/toast";
import type { Chat } from "../protocol/chats";
import { startOf } from "../queue/entry";
import type { ChatDocuments } from "../view/documents";
import type { Row } from "../view/rows";

/** A message further up than so many pages is not looked for: the chat opens at its end. */
const SOUGHT_PAGES = 20;

export interface OpenChat {
  /** Absent until the phone knows anything of it. */
  chat?: Chat;
  rows: readonly Row[];
  /** Those of them that stand in no timeline. */
  apart: ChatDocuments["apart"];
  page?: ChatPage;
  /** Its messages were read, or it was started here: when there are none, it has none. */
  isKnown: boolean;
  newest: Load;
  earlier?: { load: Load; read: () => Promise<void> };
  /** Pages above are being read for a message she came for. */
  isSeeking: boolean;
  refresh: () => Promise<void>;
}

const NOTHING: Pick<OpenChat, "chat" | "rows" | "apart"> = { rows: [], apart: {} };

/**
 * The chat of a screen. One chat is open at a time (app/stack.tsx says which):
 * a screen that lies under another chat keeps what it showed. `sought`: the
 * messages it was opened for; the pages up to them are read, so that there is
 * no hole between them and the end. `memberId`: whose session it is.
 */
export const useOpenChat = (chatId: string, sought: ReadonlyArray<string | undefined>, memberId?: string): OpenChat => {
  const phone = usePhone();
  const { data, queue } = phone;
  const isOpen = useStore(data.openId) === chatId;
  const opened = useStore(data.opened, (chats) => chats[chatId]);
  const now = { chat: useStore(phone.chat), rows: useStore(phone.rows), apart: useStore(phone.documents, ({ apart }) => apart) };
  const { chat, rows, apart } = useLast(isOpen ? now : undefined) ?? NOTHING;

  const { page, newest = IDLE, earlier = IDLE } = opened ?? {};
  const isStarted = useStore(queue.state, ({ entries }) => startOf(entries, chatId) !== undefined);
  useGone(isOpen && newest.state === "failed" && newest.failure.cause === "no-chat" && !isStarted ? newest.failure.reason : undefined);
  const isSeeking = useSeek({ page: isOpen ? page : undefined, newest, earlier }, sought.join(" "), page !== undefined && chat !== undefined && isAbove(chat, page, memberId), () => void data.readEarlier(chatId));
  return {
    chat,
    rows,
    apart,
    page,
    isKnown: page !== undefined || isStarted || rows.length > 0,
    newest,
    earlier: page?.before ? { load: earlier, read: () => data.readEarlier(chatId) } : undefined,
    isSeeking,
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

/**
 * What a chat opens with may have gone above the newest page while she was
 * away: an answer that still runs, and with a main session every word of its
 * own, for the members' stand in their sessions.
 */
const isAbove = ({ mainSessionParticipantId: mainId, activity = [] }: Chat, { events }: ChatPage, memberId = mainId): boolean => {
  const from = events[0]?.createdAt ?? "";
  return (mainId !== undefined && memberId === mainId && !events.some(({ participantId }) => participantId === mainId)) ||
    activity.some((answer) => isRunning(answer) && (memberId ? answer.participantId === memberId : !answer.threadRootId) && answer.createdAt <= from && !events.some(({ id }) => id === answer.id));
};

/** `sought`: ids, a space between them. Reads page after page while one of them, or what the chat opens with, is missing; says whether it still does. A read of its own that failed ends it until she reads on herself. */
const useSeek = ({ page, newest, earlier }: { page?: ChatPage; newest: Load; earlier: Load }, sought: string, isCut: boolean, read: () => void): boolean => {
  const asked = useRef({ sought, pages: 0 });
  const isMissing = page?.before !== undefined && (isCut || sought.split(" ").some((id) => id !== "" && !page.events.some((event) => event.id === id)));
  if (asked.current.sought !== sought || !isMissing) asked.current = { sought, pages: 0 };
  const isNext = isMissing && asked.current.pages < SOUGHT_PAGES && newest.state === "idle" && (earlier.state === "idle" || (earlier.state === "failed" && asked.current.pages === 0));
  useEffect(() => {
    if (!isNext) return;
    asked.current.pages += 1;
    read();
  // Every page that comes is one more look.
  }, [isNext, page?.before]);
  return isNext || (isMissing && earlier.state === "reading");
};
